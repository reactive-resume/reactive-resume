import type { CareerSource } from "@reactive-resume/schema/career";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as tables from "@reactive-resume/db/schema";
import { copyCoverLetterStyle } from "@reactive-resume/resume/cover-letter";
import {
	reviewedAnswerEvidence,
	reviewedAnswerInputSchema,
	selectAnswerEvidence,
} from "@reactive-resume/schema/application-answers";
import {
	careerDebriefInputSchema,
	careerOfferInputSchema,
	careerProfileDataSchema,
	careerWorkspaceDataSchema,
	offerTermsSchema,
	savedItemDataSchema,
} from "@reactive-resume/schema/career";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { truncateCascade } from "../../test-database";
import { reviewedAnswers } from "./answers";

const fixture = vi.hoisted(() => {
	process.env.ENCRYPTION_SECRET ??= "isolated-test-encryption-secret-32-characters";
	return {
		db: undefined as ReturnType<typeof drizzle> | undefined,
		generate: vi.fn(),
		provider: vi.fn(async () => ({
			id: "fixture",
			recipientVersion: "fixture-revision",
			provider: "openai",
			model: "fixture",
			apiKey: "synthetic",
		})),
		storageDelete: vi.fn().mockResolvedValue(undefined),
		packetRender: vi.fn(),
	};
});
vi.mock("../documents/exports", async () => ({
	...(await vi.importActual<typeof import("../documents/exports")>("../documents/exports")),
	fileResponse: fixture.packetRender,
}));
vi.mock("@reactive-resume/db/client", () => ({
	get db() {
		return fixture.db;
	},
}));

vi.mock("../ai/application-generation", () => ({ generateJson: fixture.generate }));
vi.mock("../ai-providers/service", () => ({
	aiProvidersService: {
		assertAvailable: async () => {},
		getRunnableById: async () => ({
			id: "fixture",
			recipientVersion: "fixture-revision",
			provider: "openai",
			model: "fixture",
			apiKey: "synthetic",
		}),
		getDefaultRunnable: fixture.provider,
	},
}));
vi.mock("../ai/service", () => ({ getModel: () => ({}) }));
vi.mock("../storage/service", async () => {
	const actual = await vi.importActual<typeof import("../storage/service")>("../storage/service");
	return { ...actual, getStorageService: () => ({ delete: fixture.storageDelete }) };
});

function getDb() {
	if (!fixture.db) throw new Error("Test database is not initialized.");
	return fixture.db;
}

const databaseUrl = process.env.INTEGRATIONS_TEST_DATABASE_URL ?? process.env.COVER_LETTER_TEST_DATABASE_URL;
const round = {
	id: "alice-round",
	type: "interview" as const,
	at: new Date("2030-10-08T10:00:00Z"),
	kind: "technical" as const,
	durationMinutes: 45,
	location: "Video",
	notes: "Reliability discussion",
	audience: "practitioner" as const,
	participants: [{ name: "Alex Example", role: "Technical lead" }],
	timezone: "Europe/Berlin",
};

function resumeData(headline: string) {
	const data = structuredClone(defaultResumeData);
	data.basics.headline = headline;
	return data;
}

describe("mergeCareerProfile", () => {
	it("carries stored search regions only when the input leaves the key out", async () => {
		const { mergeCareerProfile } = await import("./service");
		const stored = careerProfileDataSchema.parse({ searchRegions: ["AU"] });
		const missing = careerProfileDataSchema.parse({ priorities: "x" });

		expect(mergeCareerProfile(stored, missing)).toEqual({ ...missing, searchRegions: ["AU"] });
		expect(mergeCareerProfile(stored, { ...missing, searchRegions: [] }).searchRegions).toEqual([]);
		expect(mergeCareerProfile(stored, { ...missing, searchRegions: null }).searchRegions).toBeNull();
		expect(mergeCareerProfile(stored, { ...missing, searchRegions: ["DE", "FR"] }).searchRegions).toEqual(["DE", "FR"]);
	}, 30_000);
});

// Real PostgreSQL, opt-in only. Every table and FK comes from shipped migrations in a unique schema.
describe.skipIf(!databaseUrl)("career knowledge, context and data lifecycle", () => {
	let service: typeof import("./service").careerService;
	let applications: typeof import("../applications/service").applicationService;
	let admin: Pool;
	let pool: Pool;
	const schemaName = `career_test_${randomUUID().replaceAll("-", "")}`;

	beforeAll(async () => {
		admin = new Pool({ connectionString: databaseUrl });
		await admin.query(`CREATE SCHEMA ${schemaName}`);
		// Match deployments with a single request connection; nested global queries must not deadlock.
		pool = new Pool({
			connectionString: databaseUrl,
			max: 1,
			connectionTimeoutMillis: 2000,
			options: `-c search_path=${schemaName}`,
		});
		fixture.db = drizzle({ client: pool });
		const migrations = new URL("../../../../../migrations/", import.meta.url);
		const directories = (await readdir(migrations, { withFileTypes: true }))
			.filter((entry) => entry.isDirectory() && /^\d+_/.test(entry.name))
			.map((entry) => entry.name)
			.sort();
		for (const directory of directories) {
			const file = new URL(`${directory}/migration.sql`, migrations);
			if (!existsSync(file)) continue;
			const migration = await readFile(file, "utf8");
			await pool.query(migration.replaceAll('"public".', ""));
		}
		service = (await import("./service")).careerService;
		applications = (await import("../applications/service")).applicationService;
	}, 30_000);

	afterAll(async () => {
		await pool?.end();
		await admin?.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
		await admin?.end();
	});

	async function thread(id: string, userId: string, applicationId: string | null) {
		await getDb()
			.insert(tables.agentThread)
			.values({
				id,
				userId,
				applicationId,
				scope: applicationId ? "application" : "career",
				title: "Synthetic coaching",
			});
	}

	async function fact(userId: string, text: string, applicationId: string | null = null, source?: CareerSource) {
		const saved = await service.saveFact(userId, {
			applicationId,
			text,
			category: "accomplishment",
			source: source ?? { kind: "manual", id: randomUUID(), quote: text },
		});
		if (!saved) throw new Error("Expected a new fact.");
		return saved;
	}

	function story(factIds: string[], applicationId: string | null = null) {
		return {
			applicationId,
			title: "Reliability incident",
			situation: "A service failed.",
			task: "Restore service.",
			action: "Coordinated the response.",
			result: "Service recovered.",
			reflection: "Document the handoff.",
			factIds,
			tags: ["reliability"],
		};
	}

	const fit = { kind: "fit", headline: "A relevant role", summary: "", requirements: [], checks: [], ask: null };

	async function savedItem(applicationId: string, data: unknown, factIds: string[] = []) {
		const context = await service.context({ userId: "alice", applicationId });
		const item = await service.saveSavedItem({
			userId: "alice",
			applicationId,
			interviewId: null,
			title: "Synthetic item",
			data: savedItemDataSchema.parse(data),
			evidence: { factIds, storyIds: [] },
			inputVersion: context.version,
		});
		if (!item) throw new Error("Expected a saved item.");
		return item;
	}

	beforeEach(async () => {
		fixture.generate.mockReset();
		fixture.provider.mockClear();
		fixture.storageDelete.mockReset().mockResolvedValue(undefined);
		fixture.packetRender.mockReset().mockImplementation(async (_data, name) => ({
			body: new File([`EXACT-SYNTHETIC-${name}`], `${name}.pdf`, { type: "application/pdf" }),
		}));
		await truncateCascade(pool, ["user", "released_username"]);
		await getDb()
			.insert(tables.user)
			.values(
				["alice", "bob"].map((id) => ({
					id,
					name: id,
					email: `${id}@example.test`,
					username: `${schemaName}-${id}`,
					displayUsername: `${schemaName}-${id}`,
				})),
			);
		await getDb()
			.insert(tables.resume)
			.values([
				{
					id: "shared-resume",
					userId: "alice",
					name: "Current",
					slug: "current",
					data: resumeData("LIVE UNSUBMITTED DRAFT"),
				},
				{ id: "bob-resume", userId: "bob", name: "Bob", slug: "bob", data: resumeData("Bob private history") },
			]);
		await getDb()
			.insert(tables.resumeVersion)
			.values([
				{
					id: "sent-acme",
					resumeId: "shared-resume",
					userId: "alice",
					kind: "sent",
					data: resumeData("ACME submitted reliability lead"),
				},
				{
					id: "sent-nova",
					resumeId: "shared-resume",
					userId: "alice",
					kind: "sent",
					data: resumeData("NOVA submitted mentor"),
				},
				{
					id: "sent-bob",
					resumeId: "bob-resume",
					userId: "bob",
					kind: "sent",
					data: resumeData("Bob private history"),
				},
			]);
		await getDb()
			.insert(tables.application)
			.values([
				{
					id: "alice-app",
					userId: "alice",
					company: "ACME",
					role: "Reliability engineer",
					resumeId: "shared-resume",
					sentResumeVersionId: "sent-acme",
					activity: [round],
					updatedAt: new Date("2026-01-01T00:00:00Z"),
				},
				{
					id: "alice-other",
					userId: "alice",
					company: "NOVA",
					role: "Engineering mentor",
					resumeId: "shared-resume",
					sentResumeVersionId: "sent-nova",
					activity: [{ ...round, id: "nova-round", notes: "Mentorship discussion" }],
				},
				{ id: "bob-app", userId: "bob", company: "Other", role: "Designer", resumeId: "bob-resume" },
			]);
		await thread("alice-shared", "alice", null);
		await thread("alice-private", "alice", "alice-app");
		await thread("bob-private", "bob", "bob-app");
		await getDb()
			.insert(tables.agentMessage)
			.values([
				{
					id: "alice-message",
					userId: "alice",
					threadId: "alice-shared",
					role: "user",
					sequence: 1,
					uiMessage: {
						role: "user",
						parts: [{ type: "text", text: "I reduced recovery time by 40 percent during the migration." }],
					},
				},
				{
					id: "private-message",
					userId: "alice",
					threadId: "alice-private",
					role: "user",
					sequence: 1,
					uiMessage: { role: "user", parts: [{ type: "text", text: "My ACME interview notes are private." }] },
				},
				{
					id: "bob-message",
					userId: "bob",
					threadId: "bob-private",
					role: "user",
					sequence: 1,
					uiMessage: { role: "user", parts: [{ type: "text", text: "Bob private accomplishment." }] },
				},
			]);
	});

	async function libraryInput(overrides: Partial<Parameters<typeof reviewedAnswers.save>[1]> = {}) {
		return reviewedAnswerInputSchema.parse({
			applicationId: "alice-app",
			question: "Tell us about a project",
			answer: "I restored the service.",
			scope: "reusable",
			source: "manual",
			factIds: [],
			storyIds: [],
			expectedEvidence: [],
			reviewed: true,
			noEmployerWording: true,
			...overrides,
		});
	}

	async function packetFixture() {
		const { applicationPackets } = await import("../applications/packet");
		const { applicationProfileService: profiles } = await import("../application-profile/service");
		const { applicationProfileDataSchema } = await import("@reactive-resume/schema/application-profile");
		const { coverLetterService: letters } = await import("../cover-letters/service");
		await getDb()
			.update(tables.application)
			.set({ status: "saved", activity: [], sentResumeVersionId: null, sentCoverLetterVersionId: null })
			.where(eq(tables.application.id, "alice-app"));
		const packetResume = resumeData("LIVE UNSUBMITTED DRAFT");
		packetResume.metadata.notes = "PRIVATE_NOTES_NOT_EXPORTED";
		packetResume.metadata.layout.pages = [{ fullWidth: true, main: ["experience"], sidebar: [] }];
		packetResume.sections.experience.items = [
			{
				id: "visible",
				hidden: false,
				company: "Fictional Tools",
				companyDescription: "",
				position: "Engineer",
				location: "Berlin",
				period: "2022–2026",
				website: { url: "", label: "", inlineLink: false },
				description: "<p>Tools &amp; people</p>",
				roles: [{ id: "role", position: "Lead", period: "2025–2026", description: "<p>Accessible onboarding</p>" }],
			},
			{
				id: "private",
				hidden: true,
				company: "HIDDEN_HISTORY",
				companyDescription: "",
				position: "Private",
				location: "",
				period: "",
				website: { url: "", label: "", inlineLink: false },
				description: "",
				roles: [],
			},
		];
		await getDb().update(tables.resume).set({ data: packetResume }).where(eq(tables.resume.id, "shared-resume"));
		const profile = await profiles.save("alice", {
			data: applicationProfileDataSchema.parse({
				givenName: "Maya",
				email: "maya@example.test",
				requestedSalary: { amount: 90000, currency: "EUR", period: "year" },
			}),
			expectedRevision: null,
		});
		const letter = await letters.create({
			userId: "alice",
			name: "Reviewed letter",
			resumeId: "shared-resume",
			applicationId: "alice-app",
			content: "<p>I build accessible tools.</p>",
		});
		const evidence = await fact("alice", "I restored the service.");
		const answer = await reviewedAnswers.save(
			"alice",
			await libraryInput({
				factIds: [evidence.id],
				expectedEvidence: reviewedAnswerEvidence([evidence], [], [evidence.id], []),
			}),
		);
		const selection = {
			applicationId: "alice-app",
			targetUrl: "http://127.0.0.1:3075/greenhouse",
			includeContact: true,
			answerIds: [answer.id],
			letterWords: {
				locale: "en-US",
				greeting: "Dear {name},",
				teamGreeting: "Dear hiring team,",
				hiringTeam: "Hiring team",
				signOff: "Kind regards,",
			},
		};
		return { applicationPackets, profiles, profile, letter, selection, answer, evidence };
	}

	it("exports reviewed account packet as exact named versions without submission or private sensitive fields", async () => {
		const { applicationPackets, selection, answer } = await packetFixture();
		const review = await applicationPackets.review("alice", selection);
		expect(review.contact).toMatchObject({ givenName: "Maya", email: "maya@example.test" });
		expect(JSON.stringify(review)).not.toContain("90000");
		expect(review.experience).toContain("Tools & people");
		expect(review.experience).toContain("Lead — 2025 – 2026 — Accessible onboarding");
		expect(JSON.stringify(review)).not.toMatch(/HIDDEN_HISTORY|PRIVATE_NOTES_NOT_EXPORTED/);
		expect(review.answers).toMatchObject([
			{ id: answer.id, source: "manual", scope: "reusable", answer: "I restored the service." },
		]);
		const packet = await applicationPackets.export("alice", {
			selection,
			fingerprint: review.fingerprint,
			reviewed: true,
		});
		expect(packet.documents.map((document) => document.kind)).toEqual(["resume", "letter"]);
		expect(Buffer.from(packet.documents[0]?.base64 ?? "", "base64").toString()).toBe("EXACT-SYNTHETIC-Current");
		expect(Buffer.from(packet.documents[1]?.base64 ?? "", "base64").toString()).toBe("EXACT-SYNTHETIC-Reviewed letter");
		const versions = await getDb()
			.select()
			.from(tables.resumeVersion)
			.where(eq(tables.resumeVersion.id, packet.documents[0]?.versionId ?? "missing"));
		expect(versions[0]).toMatchObject({
			userId: "alice",
			resumeId: "shared-resume",
			kind: "named",
			data: { basics: { headline: "LIVE UNSUBMITTED DRAFT" } },
		});
		const letterVersions = await getDb()
			.select()
			.from(tables.coverLetterVersion)
			.where(eq(tables.coverLetterVersion.id, packet.documents[1]?.versionId ?? "missing"));
		expect(letterVersions[0]).toMatchObject({
			userId: "alice",
			kind: "named",
			data: { content: "<p>I build accessible tools.</p>" },
		});
		const [application] = await getDb().select().from(tables.application).where(eq(tables.application.id, "alice-app"));
		expect(application).toMatchObject({
			status: "saved",
			activity: [],
			sentResumeVersionId: null,
			sentCoverLetterVersionId: null,
		});
		expect(await getDb().select().from(tables.careerArtifact)).toHaveLength(0);
		expect(fixture.generate).not.toHaveBeenCalled();
		await getDb().delete(tables.user).where(eq(tables.user.id, "alice"));
		expect(
			await getDb().select().from(tables.resumeVersion).where(eq(tables.resumeVersion.userId, "alice")),
		).toHaveLength(0);
		expect(
			await getDb().select().from(tables.coverLetterVersion).where(eq(tables.coverLetterVersion.userId, "alice")),
		).toHaveLength(0);
	}, 20_000);

	it("keeps packet reads owner-scoped and rejects removed or restricted answers", async () => {
		const { applicationPackets, selection, answer } = await packetFixture();
		await expect(applicationPackets.review("bob", selection)).rejects.toMatchObject({ code: "NOT_FOUND" });
		await getDb()
			.update(tables.careerAnswer)
			.set({ scope: "application", applicationId: "alice-other" })
			.where(eq(tables.careerAnswer.id, answer.id));
		await expect(applicationPackets.review("alice", selection)).rejects.toMatchObject({ code: "CONFLICT" });
		await getDb().delete(tables.careerAnswer).where(eq(tables.careerAnswer.id, answer.id));
		await expect(applicationPackets.review("alice", selection)).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(fixture.packetRender).not.toHaveBeenCalled();
	});

	it.each(["resume", "letter"] as const)("rejects selected trashed %s without replacement", async (kind) => {
		const { applicationPackets, selection, letter } = await packetFixture();
		const review = await applicationPackets.review("alice", selection);
		if (kind === "resume")
			await getDb().update(tables.resume).set({ trashedAt: new Date() }).where(eq(tables.resume.id, "shared-resume"));
		else
			await getDb()
				.update(tables.coverLetter)
				.set({ trashedAt: new Date() })
				.where(eq(tables.coverLetter.id, letter.id));
		await expect(
			applicationPackets.export("alice", { selection, fingerprint: review.fingerprint, reviewed: true }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(fixture.packetRender).not.toHaveBeenCalled();
	});

	it.each(["profile", "resume", "letter", "answer", "evidence"] as const)(
		"rejects %s changed during PDF rendering and writes no packet versions",
		async (kind) => {
			const { applicationPackets, selection, profile, profiles, letter, answer, evidence } = await packetFixture();
			const review = await applicationPackets.review("alice", selection);
			fixture.packetRender.mockImplementationOnce(async () => {
				if (kind === "profile")
					await profiles.save("alice", {
						data: { ...profile.data, email: "changed@example.test" },
						expectedRevision: profile.revision,
					});
				if (kind === "resume")
					await getDb()
						.update(tables.resume)
						.set({ data: resumeData("Changed content") })
						.where(eq(tables.resume.id, "shared-resume"));
				if (kind === "letter")
					await getDb()
						.update(tables.coverLetter)
						.set({ content: "<p>Changed letter</p>" })
						.where(eq(tables.coverLetter.id, letter.id));
				if (kind === "answer")
					await getDb()
						.update(tables.careerAnswer)
						.set({ answer: "Changed wording" })
						.where(eq(tables.careerAnswer.id, answer.id));
				if (kind === "evidence")
					await getDb()
						.update(tables.careerFact)
						.set({ text: "Corrected evidence" })
						.where(eq(tables.careerFact.id, evidence.id));
				return { body: new File(["OLD APPROVED CONTENT"], "old.pdf") };
			});
			await expect(
				applicationPackets.export("alice", { selection, fingerprint: review.fingerprint, reviewed: true }),
			).rejects.toMatchObject({ code: "CONFLICT" });
			expect(
				await getDb().select().from(tables.resumeVersion).where(eq(tables.resumeVersion.kind, "named")),
			).toHaveLength(0);
			expect(
				await getDb().select().from(tables.coverLetterVersion).where(eq(tables.coverLetterVersion.kind, "named")),
			).toHaveLength(0);
		},
	);

	it("links private profiles and reviewed answers atomically, preserving both on conflicts and copy failure", async () => {
		const { applicationProfileService: profiles } = await import("../application-profile/service");
		const { applicationProfileDataSchema } = await import("@reactive-resume/schema/application-profile");
		const guestProfile = await profiles.save("alice", {
			data: applicationProfileDataSchema.parse({ phone: "PRIVATE GUEST PHONE" }),
			expectedRevision: null,
		});
		const ownerProfile = await profiles.save("bob", {
			data: applicationProfileDataSchema.parse({ phone: "PRIVATE OWNER PHONE" }),
			expectedRevision: null,
		});
		const evidence = await fact("alice", "Guest evidence");
		const input = await libraryInput({
			factIds: [evidence.id],
			expectedEvidence: reviewedAnswerEvidence([evidence], [], [evidence.id], []),
		});
		const row = await reviewedAnswers.save("alice", input);
		const { linkAnonymousAccount, setAccountLinkHook } = await import("@reactive-resume/auth/config");
		await expect(linkAnonymousAccount({ fromUserId: "alice", toUserId: "bob" })).rejects.toMatchObject({
			status: "CONFLICT",
		});
		expect(await profiles.get("alice")).toEqual(guestProfile);
		expect(await profiles.get("bob")).toEqual(ownerProfile);
		await profiles.delete("bob", ownerProfile.revision);
		const duplicate = await reviewedAnswers.save("bob", await libraryInput({ applicationId: "bob-app" }));
		await expect(linkAnonymousAccount({ fromUserId: "alice", toUserId: "bob" })).rejects.toMatchObject({
			status: "CONFLICT",
		});
		expect((await reviewedAnswers.list("alice", "alice-app"))[0]?.id).toBe(row.id);
		expect(await profiles.get("alice")).toEqual(guestProfile);
		expect(await profiles.get("bob")).toBeNull();
		await reviewedAnswers.delete("bob", duplicate.id, duplicate.revision);
		setAccountLinkHook(async () => {
			throw new Error("Synthetic copy failure");
		});
		try {
			await expect(linkAnonymousAccount({ fromUserId: "alice", toUserId: "bob" })).rejects.toThrow(
				"Synthetic copy failure",
			);
		} finally {
			setAccountLinkHook();
		}
		expect(await profiles.get("alice")).toEqual(guestProfile);
		expect(await profiles.get("bob")).toBeNull();
		expect((await reviewedAnswers.list("alice", "alice-app"))[0]?.id).toBe(row.id);
		expect(await reviewedAnswers.list("bob", "bob-app")).toEqual([]);
		await linkAnonymousAccount({ fromUserId: "alice", toUserId: "bob" });
		expect(await profiles.get("alice")).toBeNull();
		const movedProfile = await profiles.get("bob");
		expect(movedProfile?.data).toEqual(guestProfile.data);
		expect(movedProfile?.revision).not.toBe(guestProfile.revision);
		await getDb().delete(tables.user).where(eq(tables.user.id, "alice"));
		expect((await reviewedAnswers.list("bob", "alice-app"))[0]).toMatchObject({
			id: row.id,
			answer: row.answer,
			stale: false,
			canReuse: true,
		});
	});

	it("reuses reviewed wording manually and keeps both submitted copies independent of library edits and deletion", async () => {
		const row = await reviewedAnswers.save("alice", await libraryInput());
		for (const applicationId of ["alice-app", "alice-other"]) {
			const copy = await reviewedAnswers.reuse("alice", {
				id: row.id,
				expectedRevision: row.revision,
				applicationId,
				answer: row.answer,
				reviewed: true,
			});
			await getDb()
				.update(tables.application)
				.set({ status: "saved", activity: [] })
				.where(eq(tables.application.id, applicationId));
			await service.submitApplication(
				"alice",
				applicationId,
				[{ id: applicationId, question: row.question, answer: copy.text, factIds: copy.factIds }],
				[],
			);
		}
		const updated = await reviewedAnswers.save(
			"alice",
			await libraryInput({ id: row.id, expectedRevision: row.revision, answer: "Later library revision" }),
		);
		await reviewedAnswers.delete("alice", updated.id, updated.revision);
		for (const applicationId of ["alice-app", "alice-other"]) {
			const snapshots = await service.savedItems({ userId: "alice", applicationId, kind: "answers" });
			expect(snapshots).toHaveLength(1);
			expect(snapshots[0]?.data).toMatchObject({ answers: [{ answer: row.answer }] });
		}
		expect(fixture.generate).not.toHaveBeenCalled();
		expect(fixture.provider).not.toHaveBeenCalled();
	});

	it("rejects foreign ownership, unreviewed saves, cross-employer reuse and duplicate questions within one scope", async () => {
		const input = await libraryInput({ scope: "employer" });
		const row = await reviewedAnswers.save("alice", input);
		await expect(
			reviewedAnswers.save("alice", { ...input, question: " TELL US ABOUT A PROJECT " }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(reviewedAnswers.save("bob", input)).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(() => reviewedAnswers.save("alice", { ...input, reviewed: false as never })).toThrow();
		expect(() => reviewedAnswers.save("alice", { ...input, scope: "reusable", noEmployerWording: false })).toThrow();
		await expect(reviewedAnswers.list("bob", "alice-app")).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(reviewedAnswers.delete("bob", row.id, row.revision)).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			reviewedAnswers.reuse("alice", {
				id: row.id,
				expectedRevision: row.revision,
				applicationId: "alice-other",
				answer: row.answer,
				reviewed: true,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		const copy = await reviewedAnswers.reuse("alice", {
			id: row.id,
			expectedRevision: row.revision,
			applicationId: "alice-app",
			answer: "Reviewed adaptation",
			reviewed: true,
		});
		expect(copy.text).toBe("Reviewed adaptation");
		const scoped = await reviewedAnswers.save("alice", await libraryInput({ scope: "application" }));
		await expect(
			reviewedAnswers.reuse("alice", {
				id: scoped.id,
				expectedRevision: scoped.revision,
				applicationId: "alice-other",
				answer: scoped.answer,
				reviewed: true,
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	it.each(["employer", "application"] as const)(
		"does not move a %s answer when edited from another application",
		async (scope) => {
			const input = await libraryInput({ scope });
			const row = await reviewedAnswers.save("alice", input);
			await expect(
				reviewedAnswers.save("alice", {
					...input,
					id: row.id,
					expectedRevision: row.revision,
					applicationId: "alice-other",
					answer: "A typo correction",
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect((await reviewedAnswers.list("alice", "alice-app"))[0]).toMatchObject({
				id: row.id,
				employer: "ACME",
				applicationId: row.applicationId,
				answer: row.answer,
				revision: row.revision,
				canReuse: true,
			});
			expect((await reviewedAnswers.list("alice", "alice-other"))[0]?.canReuse).toBe(false);
			const corrected = await reviewedAnswers.save("alice", {
				...input,
				id: row.id,
				expectedRevision: row.revision,
				answer: "A typo correction",
			});
			expect(corrected).toMatchObject({
				employer: "ACME",
				applicationId: row.applicationId,
				answer: "A typo correction",
				revision: row.revision + 1,
			});
		},
	);

	it("invalidates evidence revisions, rejects private evidence promotion and preserves explicit review across conflicts", async () => {
		const evidence = await fact("alice", "Restored service");
		const privateFact = await fact("alice", "Private context", "alice-app");
		const savedStory = await service.saveStory("alice", story([evidence.id]));
		const expectedEvidence = reviewedAnswerEvidence([evidence], [savedStory], [], [savedStory.id]);
		const choices = await reviewedAnswers.evidence("alice", "alice-app");
		expect(selectAnswerEvidence(choices.facts, choices.stories, [], [savedStory.id])).toEqual(expectedEvidence);
		const selected = await reviewedAnswers.evidence("alice", "alice-other", {
			factIds: [evidence.id, privateFact.id],
			storyIds: [savedStory.id],
		});
		expect(selected.facts).toEqual([
			{ id: evidence.id, text: evidence.text, applicationId: null, revision: expect.any(String) },
		]);
		expect(selectAnswerEvidence(selected.facts, selected.stories, [], [savedStory.id])).toEqual(expectedEvidence);
		await expect(reviewedAnswers.evidence("bob", "alice-app")).rejects.toMatchObject({ code: "NOT_FOUND" });
		const input = await libraryInput({ storyIds: [savedStory.id], expectedEvidence });
		const row = await reviewedAnswers.save("alice", input);
		await expect(
			reviewedAnswers.save(
				"alice",
				await libraryInput({
					factIds: [privateFact.id],
					expectedEvidence: reviewedAnswerEvidence([privateFact], [], [privateFact.id], []),
				}),
			),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await service.updateFact("alice", { id: evidence.id, text: "Corrected result" });
		// Even a correction within the same timestamp must invalidate the fact reference.
		await getDb()
			.update(tables.careerFact)
			.set({ updatedAt: evidence.updatedAt })
			.where(eq(tables.careerFact.id, evidence.id));
		const corrected = await reviewedAnswers.evidence("alice", "alice-app");
		expect(selectAnswerEvidence(corrected.facts, corrected.stories, [], [savedStory.id])).not.toEqual(expectedEvidence);
		expect((await reviewedAnswers.list("alice", "alice-app"))[0]).toMatchObject({
			stale: true,
			canReuse: false,
			evidence: expect.arrayContaining([expect.objectContaining({ kind: "fact", status: "changed" })]),
		});
		await expect(
			reviewedAnswers.reuse("alice", {
				id: row.id,
				expectedRevision: row.revision,
				applicationId: "alice-app",
				answer: row.answer,
				reviewed: true,
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(
			reviewedAnswers.save("alice", { ...input, id: row.id, expectedRevision: row.revision }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await service.forgetFact("alice", evidence.id);
		expect((await reviewedAnswers.list("alice", "alice-app"))[0]?.evidence).toEqual(
			expect.arrayContaining([expect.objectContaining({ kind: "fact", status: "removed" })]),
		);
		await service.deleteStory("alice", savedStory.id);
		expect((await reviewedAnswers.list("alice", "alice-app"))[0]?.evidence).toEqual(
			expect.arrayContaining([expect.objectContaining({ kind: "story", status: "removed" })]),
		);
		const updated = await reviewedAnswers.save(
			"alice",
			await libraryInput({ id: row.id, expectedRevision: row.revision, answer: "Corrected, reviewed wording" }),
		);
		expect((await reviewedAnswers.list("alice", "alice-app"))[0]).toMatchObject({
			stale: false,
			evidence: [],
			revision: 2,
		});
		await expect(reviewedAnswers.delete("alice", row.id, row.revision)).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(
			reviewedAnswers.save("alice", { ...input, id: row.id, expectedRevision: row.revision }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect((await service.exportData("alice")).reviewedAnswers).toMatchObject([{ id: updated.id }]);
		expect((await service.exportData("bob")).reviewedAnswers).toEqual([]);
		await getDb().delete(tables.user).where(eq(tables.user.id, "alice"));
		expect(await getDb().select().from(tables.careerAnswer)).toEqual([]);
	});

	it("saves manual offers without AI, preserves terms and rejects another owner's application", async () => {
		const input = careerOfferInputSchema.parse({
			applicationId: "alice-app",
			currency: "EUR",
			period: "year",
			base: 95000,
			variable: null,
			equity: "Options; value unknown",
			officeDays: 0,
		});
		const before = await applications.getById({ userId: "alice", id: "alice-app" });
		const first = await service.createOffer("alice", input);
		const second = await service.createOffer("alice", {
			...input,
			applicationId: "alice-other",
			currency: "USD",
			period: "month",
			base: 8000,
			variable: 0,
		});
		expect(first).toMatchObject({
			applicationId: "alice-app",
			userId: "alice",
			data: { kind: "offer", currency: "EUR", period: "year", base: 95000, variable: null, officeDays: 0 },
		});
		expect(second).toMatchObject({
			applicationId: "alice-other",
			data: { kind: "offer", currency: "USD", period: "month", variable: 0 },
		});
		expect(await service.savedItems({ userId: "alice", kind: "offer" })).toHaveLength(2);
		expect(await service.savedItems({ userId: "bob", kind: "offer" })).toEqual([]);
		await expect(service.createOffer("bob", input)).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(service.createOffer("alice", { ...input, applicationId: "missing" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(await applications.getById({ userId: "alice", id: "alice-app" })).toEqual(before);
		expect(fixture.generate).not.toHaveBeenCalled();
		expect(fixture.provider).not.toHaveBeenCalled();
	});

	describe("debriefs saved without AI", () => {
		const input = {
			applicationId: "alice-app",
			interviewId: "alice-round",
			question: "How did you handle the outage?",
			answer: "I coordinated the rollback.",
			landed: "well" as const,
		};

		it("saves an unreviewed debrief for the interview and leaves the application alone", async () => {
			const before = await applications.getById({ userId: "alice", id: "alice-app" });
			await service.saveDebrief("alice", { ...input, priority: "Quantify the impact" });
			expect(await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "debrief" })).toMatchObject([
				{
					interviewId: "alice-round",
					title: input.question,
					evidence: { factIds: [], storyIds: [] },
					outdated: false,
					data: {
						origin: "external",
						question: input.question,
						answer: input.answer,
						landed: "well",
						verdicts: [],
						plan: [],
						priority: "Quantify the impact",
					},
				},
			]);
			expect(await applications.getById({ userId: "alice", id: "alice-app" })).toEqual(before);
			expect(fixture.generate).not.toHaveBeenCalled();
			expect(fixture.provider).not.toHaveBeenCalled();
		});

		it("refuses another owner's application, an interview from another application and trashed applications", async () => {
			await expect(service.saveDebrief("bob", input)).rejects.toMatchObject({ code: "NOT_FOUND" });
			await expect(service.saveDebrief("alice", { ...input, interviewId: "nova-round" })).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
			await getDb()
				.update(tables.application)
				.set({ trashedAt: new Date() })
				.where(eq(tables.application.id, "alice-app"));
			await expect(service.saveDebrief("alice", input)).rejects.toMatchObject({ code: "NOT_FOUND" });
			expect(await getDb().select().from(tables.careerArtifact)).toEqual([]);
		});

		it("returns the saved debrief to a retry and refuses any other use of its ID", async () => {
			const newId = randomUUID();
			const save = () => service.saveDebrief("alice", { ...input, newId });
			const [first, replay] = await Promise.all([save(), save()]);
			expect([first.id, replay.id]).toEqual([newId, newId]);
			await expect(service.saveDebrief("alice", { ...input, newId, landed: "not" })).rejects.toMatchObject({
				code: "CONFLICT",
			});
			await expect(service.saveDebrief("bob", { ...input, newId })).rejects.toMatchObject({ code: "CONFLICT" });
			await getDb().update(tables.application).set({ activity: [] }).where(eq(tables.application.id, "alice-app"));
			expect((await save()).id).toBe(newId);
			expect(await service.savedItems({ userId: "alice", kind: "debrief" })).toHaveLength(1);
			await service.deleteSavedItem("alice", newId);
			await expect(save()).rejects.toMatchObject({ code: "CONFLICT" });
		});

		it("cuts a long question to a title without leaving half an emoji", async () => {
			const question = `${"a".repeat(199)}🙂 and more`;
			expect((await service.saveDebrief("alice", { ...input, question })).title).toBe("a".repeat(199));
		});

		it("refuses claims of a review", () => {
			expect(careerDebriefInputSchema.safeParse(input).success).toBe(true);
			for (const review of [{ verdicts: [{ tag: "supported", text: "I led it" }] }, { plan: [] }, { origin: "coach" }])
				expect(careerDebriefInputSchema.safeParse({ ...input, ...review }).success).toBe(false);
		});
	});

	it("only resolves active citations owned by the reader, including their accessible job facts", async () => {
		const active = await fact("alice", "My current description");
		const job = await fact("alice", "My interview", "alice-app");
		const hidden = await fact("alice", "Trashed interview", "alice-other");
		await getDb()
			.update(tables.application)
			.set({ trashedAt: new Date() })
			.where(eq(tables.application.id, "alice-other"));
		const excluded = await fact("alice", "Switch off");
		await service.updateFact("alice", { id: excluded.id, status: "excluded" });
		const forgotten = await fact("alice", "Forget");
		await service.forgetFact("alice", forgotten.id);
		const other = await fact("bob", "Other user");
		const selected = await service.citedFacts("alice", [job.id, hidden.id, excluded.id, forgotten.id, other.id]);
		expect(selected).toEqual([{ id: job.id, text: job.text }]);
		expect(await service.citedFacts("alice", [])).toEqual([]);
		expect((await service.citedFacts("alice")).map(({ id }) => id).sort()).toEqual([active.id, job.id].sort());
	});

	it("keeps the coach's fact order and eligibility without returning source quotes or corrections", async () => {
		const userId = "alice";
		const changed = await fact(userId, "Earlier description");
		await service.updateFact(userId, { id: changed.id, text: "Corrected description" });
		await fact(userId, "My ACME interview notes are private.", "alice-app", {
			kind: "user-message",
			id: "private-message",
			quote: "My ACME interview notes are private.",
		});
		const hidden = await fact(userId, "Hidden job", "alice-other");
		await getDb()
			.update(tables.application)
			.set({ trashedAt: new Date() })
			.where(eq(tables.application.id, "alice-other"));
		const forgotten = await fact(userId, "Forgotten");
		await service.forgetFact(userId, forgotten.id);
		await fact("bob", "Other owner");
		const full = await service.facts({ userId, applicationId: null, all: true });
		const list = await service.factList(userId);
		expect(
			list.map((row) => ({
				...row,
				createdAt: new Date(row.createdAt),
				updatedAt: new Date(row.updatedAt),
				source: { ...row.source, quote: row.source.quote ?? row.text },
				usedBy: row.usedBy ?? { stories: 0, savedItems: 0 },
			})),
		).toEqual(full.map(({ sourceKey: _key, userId: _owner, ...rest }) => rest));
		expect(list.find((item) => item.id === changed.id)?.source.quote).toBe("Earlier description");
		expect(list.find((item) => item.source.id === "private-message")?.source).not.toHaveProperty("quote");
		const facts = await service.coachFacts(userId);
		expect(facts).toEqual(
			full.map(({ id, applicationId, company, text, status, source, updatedAt, revisions }) => ({
				id,
				applicationId,
				text,
				status,
				...(company !== null && { company }),
				...(revisions.length > 0 && { correction: { at: revisions.at(-1)?.at, updatedAt } }),
				...(source.kind === "user-message" && { messageId: source.id }),
			})),
		);
		expect(facts).toHaveLength(2);
		expect(facts.map((item) => item.id)).not.toContain(hidden.id);
		expect(facts.find((item) => item.id === changed.id)?.correction?.at).toEqual(expect.any(String));
	});

	it("isolates accounts and application-private evidence until its owner explicitly shares it", async () => {
		const shared = await fact("alice", "I mentor junior engineers.");
		const privateFact = await fact("alice", "My ACME interview notes are private.", "alice-app", {
			kind: "user-message",
			id: "private-message",
			quote: "My ACME interview notes are private.",
		});
		const bob = await fact("bob", "Bob private accomplishment.");
		const privateStory = await service.saveStory("alice", story([privateFact.id], "alice-app"));
		expect(
			(await service.context({ userId: "alice", applicationId: "alice-app" })).facts.map((item) => item.id).sort(),
		).toEqual([shared.id, privateFact.id].sort());
		expect(
			(await service.context({ userId: "alice", applicationId: "alice-other" })).facts.map((item) => item.id),
		).toEqual([shared.id]);
		expect(await service.stories({ userId: "alice" })).toEqual([]);
		await expect(service.context({ userId: "bob", applicationId: "alice-app" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(
			fact("alice", "Bob private accomplishment.", null, {
				kind: "user-message",
				id: "bob-message",
				quote: "Bob private accomplishment.",
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(fact("alice", privateFact.text, null, privateFact.source)).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(service.saveStory("alice", story([bob.id]))).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(service.saveStory("alice", story([privateFact.id]))).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(service.updateFact("bob", { id: privateFact.id, text: "Overwrite" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(service.forgetFact("bob", privateFact.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
		// Resume fact review reads only the caller's resume.
		await expect(service.proposeResumeFacts("bob", "shared-resume")).rejects.toMatchObject({ code: "NOT_FOUND" });
		await service.deleteStory("bob", privateStory.id);
		expect((await service.stories({ userId: "alice", applicationId: "alice-app" })).map((item) => item.id)).toEqual([
			privateStory.id,
		]);
		await service.updateFact("alice", { id: privateFact.id, share: true });
		expect((await service.context({ userId: "alice" })).facts.map((item) => item.id)).toContain(privateFact.id);
		expect((await service.context({ userId: "bob" })).facts.map((item) => item.id)).toEqual([bob.id]);
	});

	it.each(["corrected", "excluded"] as const)(
		"imports sibling resume quotations without reviving a %s fact",
		async (change) => {
			const data = resumeData("Source resume");
			data.summary.content = "<p>I led Project Willow.</p>";
			data.sections.skills.items = [
				{
					id: "skill",
					hidden: false,
					icon: "",
					iconColor: "",
					name: "TypeScript",
					proficiency: "",
					level: 0,
					keywords: [],
				},
			];
			await getDb().update(tables.resume).set({ data }).where(eq(tables.resume.id, "shared-resume"));
			const review = await service.proposeResumeFacts("alice", "shared-resume");
			expect(review.proposals).toHaveLength(2);
			const first = review.proposals[0];
			if (!first) throw new Error("Expected the summary proposal.");
			const input = { resumeId: review.id, updatedAt: review.updatedAt, proposals: review.proposals };
			expect(await service.saveResumeFacts("alice", { ...input, proposals: [first] })).toEqual({
				saved: 1,
				skipped: 0,
			});
			const [original] = await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.userId, "alice"));
			if (!original) throw new Error("Expected the imported summary.");
			await service.updateFact("alice", {
				id: original.id,
				...(change === "corrected" ? { text: "I contributed to Project Willow." } : { status: "excluded" }),
			});
			const [retained] = await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.id, original.id));
			expect(await service.saveResumeFacts("alice", input)).toEqual({ saved: 1, skipped: 1 });
			const rows = await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.userId, "alice"));
			expect(rows).toHaveLength(2);
			expect(rows.find((row) => row.id === original.id)).toEqual(retained);
			expect(rows.find((row) => row.id !== original.id)).toMatchObject({
				text: "TypeScript",
				status: "active",
				applicationId: null,
				source: { kind: "resume", id: "shared-resume", quote: "- **TypeScript**" },
			});
			expect(await service.saveResumeFacts("alice", input)).toEqual({ saved: 0, skipped: 2 });
		},
	);

	it("restores a forgotten fact when its reviewed resume import is selected again", async () => {
		const data = resumeData("Source resume");
		data.summary.content = "<p>I led Project Willow.</p>";
		data.sections.skills.items = [
			{
				id: "skill",
				hidden: false,
				icon: "",
				iconColor: "",
				name: "TypeScript",
				proficiency: "",
				level: 0,
				keywords: [],
			},
		];
		await getDb().update(tables.resume).set({ data }).where(eq(tables.resume.id, "shared-resume"));
		const review = await service.proposeResumeFacts("alice", "shared-resume");
		expect(review.proposals).toHaveLength(2);
		const first = review.proposals[0];
		if (!first) throw new Error("Expected the summary proposal.");
		const input = { resumeId: review.id, updatedAt: review.updatedAt, proposals: review.proposals };
		expect(await service.saveResumeFacts("alice", { ...input, proposals: [first] })).toEqual({
			saved: 1,
			skipped: 0,
		});
		const [original] = await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.userId, "alice"));
		if (!original) throw new Error("Expected the imported summary.");
		const savedStory = await service.saveStory("alice", story([original.id]));
		const beforeForget = await service.memoryVersion("alice");
		await service.forgetFact("alice", original.id);
		const forgottenAt = await service.memoryCutoff("alice");
		if (!forgottenAt) throw new Error("Expected a cutoff after forgetting.");
		// Every unreviewed path keeps the content-free tombstone: the same resume source stays suppressed.
		expect(
			await service.saveFact("alice", {
				applicationId: null,
				text: first.text,
				category: first.category,
				source: { kind: "resume", id: "shared-resume", quote: first.quote },
			}),
		).toBeNull();
		expect(await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.id, original.id))).toMatchObject([
			{ status: "forgotten", text: "", revisions: [], source: { quote: "" } },
		]);
		// Older native clients forward all preview proposals without approving specific tombstones.
		const refreshed = await service.proposeResumeFacts("alice", "shared-resume");
		expect(refreshed.proposals).toEqual([{ ...first, forgottenFactId: original.id }, review.proposals[1]]);
		expect(await service.saveResumeFacts("alice", { ...input, proposals: refreshed.proposals })).toEqual({
			saved: 1,
			skipped: 1,
		});
		const approval = { ...input, restoreForgottenFactIds: [original.id] };
		expect(await service.saveResumeFacts("alice", approval)).toEqual({ saved: 1, skipped: 1 });
		const rows = await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.userId, "alice"));
		expect(rows).toHaveLength(3);
		expect(rows.some((row) => row.id === original.id)).toBe(false);
		expect((await service.exportData("alice")).facts.find((row) => row.status === "forgotten")).toMatchObject({
			text: "",
			source: { kind: "resume", id: "", quote: "" },
			revisions: [],
			updatedAt: forgottenAt,
		});
		const restored = rows.find((row) => row.source.quote === first.quote);
		if (!restored) throw new Error("Expected the reviewed fact to be re-added.");
		expect(restored).toMatchObject({
			text: first.text,
			category: first.category,
			status: "active",
			revisions: [],
			applicationId: null,
			source: { kind: "resume", id: "shared-resume", quote: first.quote },
		});
		expect(rows.find((row) => row.status === "active" && row.id !== restored.id)).toMatchObject({
			text: "TypeScript",
			status: "active",
			applicationId: null,
			source: { kind: "resume", id: "shared-resume", quote: "- **TypeScript**" },
		});
		expect(await service.forgottenFacts("alice")).toEqual([]);
		expect(await service.saveResumeFacts("alice", approval)).toEqual({ saved: 0, skipped: 2 });
		expect(await service.memoryCutoff("alice")).toEqual(forgottenAt);
		expect(await service.memoryVersion("alice")).not.toBe(beforeForget);
		expect(await service.stories({ userId: "alice" })).toEqual([
			expect.objectContaining({ id: savedStory.id, data: expect.objectContaining({ factIds: [] }) }),
		]);
		await expect(service.saveStory("alice", story([original.id]), undefined, beforeForget)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		await expect(service.saveStory("alice", story([original.id]))).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(service.forgetFact("bob", original.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(service.forgetFact("alice", original.id)).resolves.toBeUndefined();
		expect((await service.facts({ userId: "alice" })).map((row) => row.id)).toContain(restored.id);
		await service.forgetFact("alice", restored.id);
		expect(await service.saveResumeFacts("alice", approval)).toEqual({ saved: 0, skipped: 2 });
		expect((await service.proposeResumeFacts("alice", "shared-resume")).proposals[0]?.forgottenFactId).toBe(
			restored.id,
		);
	});

	it("resolves each application's submitted versions and verifies quotations against that version", async () => {
		const style = copyCoverLetterStyle(defaultResumeData);
		await getDb().insert(tables.coverLetter).values({
			id: "alice-letter",
			userId: "alice",
			name: "Current letter",
			content: "<p>UNSENT LETTER EDIT</p>",
			style,
		});
		await getDb()
			.insert(tables.coverLetterVersion)
			.values({
				id: "sent-letter",
				userId: "alice",
				coverLetterId: "alice-letter",
				kind: "sent",
				data: {
					name: "Sent letter",
					recipient: "ACME",
					content: "<p>I coordinated recovery.</p>",
					style,
					layout: "freeform",
					recipientName: "",
					recipientCompany: "ACME",
					letterDate: null,
				},
			});
		await getDb()
			.update(tables.application)
			.set({ coverLetterId: "alice-letter", sentCoverLetterVersionId: "sent-letter" })
			.where(eq(tables.application.id, "alice-app"));
		const acme = await service.context({ userId: "alice", applicationId: "alice-app", interviewId: "alice-round" });
		const nova = await service.context({ userId: "alice", applicationId: "alice-other", interviewId: "nova-round" });
		expect(acme).toMatchObject({
			application: { company: "ACME" },
			interview: { id: "alice-round", notes: "Reliability discussion" },
			resume: { submitted: true, version: "sent-acme", source: { kind: "resume-version", id: "sent-acme" } },
			letter: { submitted: true, version: "sent-letter", text: "<p>I coordinated recovery.</p>" },
		});
		expect(nova).toMatchObject({
			application: { company: "NOVA" },
			interview: { id: "nova-round" },
			resume: { version: "sent-nova" },
		});
		expect(acme.resume?.text).toContain("ACME submitted reliability lead");
		expect(acme.resume?.text).not.toContain("LIVE UNSUBMITTED DRAFT");
		expect(nova.resume?.text).toContain("NOVA submitted mentor");
		await expect(
			service.context({ userId: "alice", applicationId: "alice-app", interviewId: "nova-round" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		const source: CareerSource = { kind: "resume-version", id: "sent-acme", quote: "ACME submitted reliability lead" };
		expect(await fact("alice", source.quote, "alice-app", source)).toMatchObject({ source });
		await expect(
			fact("alice", "Invented claim", "alice-app", { ...source, quote: "NOVA submitted mentor" }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			fact("alice", "Bob private history", null, {
				kind: "resume-version",
				id: "sent-bob",
				quote: "Bob private history",
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("leaves linked documents in Trash out of an application's context", async () => {
		// The coach rechecks every shared document before each step, and one in Trash failed every reply.
		await getDb()
			.insert(tables.coverLetter)
			.values({
				id: "alice-letter",
				userId: "alice",
				name: "Trashed letter",
				content: "<p>TRASHED LETTER</p>",
				style: copyCoverLetterStyle(defaultResumeData),
				trashedAt: new Date(),
			});
		await getDb().update(tables.resume).set({ trashedAt: new Date() }).where(eq(tables.resume.id, "shared-resume"));
		await getDb()
			.update(tables.application)
			.set({ coverLetterId: "alice-letter", sentResumeVersionId: null })
			.where(eq(tables.application.id, "alice-app"));
		expect(await service.context({ userId: "alice", applicationId: "alice-app" })).toMatchObject({
			resume: null,
			letter: null,
		});
	});

	it("atomically corrects type and scope, invalidates earlier coaching and preserves legacy correction history", async () => {
		const saved = await fact("alice", "Fictional mentoring result");
		const supporting = await service.saveStory("alice", story([saved.id]));
		const previous = await service.context({ userId: "alice" });
		const before = { text: saved.text, category: saved.category, applicationId: saved.applicationId };
		await getDb()
			.update(tables.application)
			.set({ notes: "Fictional independent notes edit" })
			.where(eq(tables.application.id, "alice-app"));
		await service.updateFact("alice", { id: saved.id, before, category: "skill", applicationId: "alice-app" });
		const [row] = await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.id, saved.id));
		expect(row).toMatchObject({
			text: saved.text,
			category: "skill",
			applicationId: "alice-app",
			status: "active",
			source: saved.source,
		});
		expect(row?.revisions).toEqual([{ ...before, at: expect.any(String) }]);
		const shared = await service.context({ userId: "alice" });
		expect(shared.memoryVersion).not.toBe(previous.memoryVersion);
		expect(await service.memoryCutoff("alice")).toEqual(row?.updatedAt);
		expect(shared.facts).not.toContainEqual(expect.objectContaining({ id: saved.id }));
		expect(shared.stories).not.toContainEqual(expect.objectContaining({ id: supporting.id }));
		expect((await service.context({ userId: "alice", applicationId: "alice-app" })).facts).toContainEqual(
			expect.objectContaining({ id: saved.id, category: "skill" }),
		);
		await expect(
			service.saveStory("alice", story([saved.id]), undefined, previous.memoryVersion),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await service.updateFact("alice", { id: saved.id, share: true });
		await service.updateFact("alice", { id: saved.id, text: "Fictional corrected mentoring result" });
		expect((await service.facts({ userId: "alice" })).find((entry) => entry.id === saved.id)).toMatchObject({
			applicationId: null,
			text: "Fictional corrected mentoring result",
		});
		await service.forgetFact("alice", saved.id);
		expect((await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.id, saved.id)))[0]).toMatchObject(
			{ text: "", revisions: [], source: { quote: "" }, status: "forgotten" },
		);
	});

	it("rejects stale, foreign, trashed and forgotten corrections without partially writing text", async () => {
		const saved = await fact("alice", "Fictional original");
		const before = { text: saved.text, category: saved.category, applicationId: saved.applicationId };
		const correction = { id: saved.id, before, text: "Fictional private correction", category: "skill" as const };
		await expect(service.updateFact("alice", { ...correction, applicationId: "bob-app" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await getDb()
			.update(tables.application)
			.set({ trashedAt: new Date() })
			.where(eq(tables.application.id, "alice-other"));
		await expect(service.updateFact("alice", { ...correction, applicationId: "alice-other" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(service.updateFact("bob", { ...correction, applicationId: "bob-app" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect((await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.id, saved.id)))[0]).toEqual(
			saved,
		);
		await service.updateFact("alice", { id: saved.id, text: "Fictional newer correction" });
		const current = (await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.id, saved.id)))[0];
		await expect(service.updateFact("alice", { ...correction, applicationId: "alice-app" })).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect((await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.id, saved.id)))[0]).toEqual(
			current,
		);
		await service.forgetFact("alice", saved.id);
		await expect(service.updateFact("alice", correction)).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect((await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.id, saved.id)))[0]).toMatchObject(
			{ text: "", revisions: [], status: "forgotten", source: { quote: "" } },
		);
	});

	it("rechecks the correction scope after a concurrent application lifetime write without partial text", async () => {
		const saved = await fact("alice", "Fictional original before lifetime race");
		const concurrent = new Pool({ connectionString: databaseUrl, max: 2, options: `-c search_path=${schemaName}` });
		const original = fixture.db;
		const holder = await pool.connect();
		let correcting: Promise<unknown> | undefined;
		try {
			await holder.query("BEGIN");
			await holder.query("UPDATE application SET trashed_at=now() WHERE id=$1", ["alice-app"]);
			const pid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
			if (!pid) throw new Error("Missing lock holder");
			fixture.db = drizzle({ client: concurrent });
			correcting = service
				.updateFact("alice", {
					id: saved.id,
					before: { text: saved.text, category: saved.category, applicationId: null },
					text: "Fictional private correction",
					category: "skill",
					applicationId: "alice-app",
				})
				.then(
					() => "saved",
					(error: unknown) => error,
				);
			await vi.waitFor(
				async () => {
					const result = await admin.query<{ query: string; blockers: number[] }>(
						"SELECT query,pg_blocking_pids(pid) AS blockers FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()",
					);
					expect(result.rows.some((row) => row.blockers.includes(pid) && row.query.includes("application"))).toBe(true);
				},
				{ timeout: 5000, interval: 10 },
			);
			expect(
				(await holder.query("SELECT text,category,application_id FROM career_fact WHERE id=$1", [saved.id])).rows[0],
			).toEqual({ text: saved.text, category: saved.category, application_id: null });
			await holder.query("COMMIT");
			expect(await correcting).toMatchObject({ code: "NOT_FOUND" });
			expect((await getDb().select().from(tables.careerFact).where(eq(tables.careerFact.id, saved.id)))[0]).toEqual(
				saved,
			);
		} finally {
			await holder.query("ROLLBACK");
			holder.release();
			await Promise.allSettled([correcting]);
			fixture.db = original;
			await concurrent.end();
		}
	});

	it("projects only forgotten counts and timestamps, including legacy rows, with account and lifetime isolation", async () => {
		const at = new Date("2026-10-30T23:30:00Z");
		const shared = await fact("alice", "Fictional legacy erased text");
		const privateFact = await fact("alice", "Fictional legacy private text", "alice-app");
		const trashed = await fact("alice", "Fictional trashed text", "alice-other");
		const foreign = await fact("bob", "Fictional foreign text");
		for (const entry of [shared, privateFact, trashed, foreign])
			await getDb()
				.update(tables.careerFact)
				.set({
					status: "forgotten",
					updatedAt: at,
					revisions: [{ text: "Fictional legacy revision", at: at.toISOString() }],
				})
				.where(eq(tables.careerFact.id, entry.id));
		await getDb()
			.update(tables.application)
			.set({ trashedAt: new Date() })
			.where(eq(tables.application.id, "alice-other"));
		expect(await service.forgottenFacts("alice")).toEqual([{ count: 2, at }]);
		expect(await service.forgottenFacts("bob")).toEqual([{ count: 1, at }]);
		expect(await service.facts({ userId: "alice", all: true })).toEqual([]);
	});

	it("keeps stories and saved items through a correction, unlinks a forgotten fact, and blocks re-extraction", async () => {
		const original = "I reduced recovery time by 40 percent";
		const remembered = {
			applicationId: null,
			text: original,
			category: "accomplishment" as const,
			source: { kind: "user-message" as const, id: "alice-message", quote: original },
		};
		// Automatic memory saves nothing until the user switches it from "ask" (the default) to "auto".
		expect(await service.saveFact("alice", remembered, true)).toBeNull();
		await service.saveProfile("alice", careerProfileDataSchema.parse({ memoryMode: "auto" }));
		const saved = await service.saveFact("alice", remembered, true);
		if (!saved) throw new Error("Expected automatic memory.");
		const kept = await fact("alice", "I mentor junior engineers.");
		const savedStory = await service.saveStory("alice", story([saved.id, kept.id]));
		const item = await savedItem("alice-app", fit, [saved.id, kept.id]);
		const beforeCorrection = await service.context({ userId: "alice" });
		await service.updateFact("alice", { id: saved.id, text: "I reduced recovery time by 25 percent." });
		const context = await service.context({ userId: "alice" });
		expect(context.facts.find((entry) => entry.id === saved.id)).toMatchObject({
			text: "I reduced recovery time by 25 percent.",
			source: { kind: "user-message", id: "alice-message" },
		});
		await expect(
			service.saveStory("alice", { ...story([saved.id]), result: original }, undefined, beforeCorrection.memoryVersion),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(JSON.stringify(context)).not.toContain("40 percent");
		expect((await service.facts({ userId: "alice" })).find((entry) => entry.id === saved.id)?.revisions).toMatchObject([
			{ text: original },
		]);
		expect(await service.stories({ userId: "alice" })).toMatchObject([
			{ id: savedStory.id, data: { factIds: [saved.id, kept.id] } },
		]);
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-app" })).toMatchObject([
			{ id: item.id, evidence: { factIds: [saved.id, kept.id] } },
		]);
		await service.forgetFact("alice", saved.id);
		expect((await service.facts({ userId: "alice" })).map((entry) => entry.id)).toEqual([kept.id]);
		expect(await service.stories({ userId: "alice" })).toMatchObject([{ id: savedStory.id, data: { factIds: [] } }]);
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-app" })).toMatchObject([
			{ id: item.id, evidence: { factIds: [kept.id] } },
		]);
		const expanded = "I reduced recovery time by 40 percent during the migration.";
		expect(
			await service.saveFact(
				"alice",
				{ ...remembered, text: expanded, source: { ...remembered.source, quote: expanded } },
				true,
			),
		).toBeNull();
		expect((await service.exportData("alice")).facts).toContainEqual(
			expect.objectContaining({
				id: saved.id,
				status: "forgotten",
				text: "",
				revisions: [],
				source: expect.objectContaining({ quote: "" }),
			}),
		);
	});

	it("gives the coach real interview debriefs, never practice, and only when memory is shared", async () => {
		await savedItem("alice-app", {
			kind: "practice",
			question: "Describe an incident.",
			origin: "simulated",
			mode: "typed",
			answer: "I coordinated the response.",
			title: "Clear",
			works: "",
			strengthen: "",
			opening: "",
			note: "Clear",
		});
		await savedItem("alice-app", {
			kind: "debrief",
			round: "Technical",
			question: "Describe an incident.",
			answer: "I coordinated the response.",
			landed: "well",
			title: "Landed",
			verdicts: [],
			nextRound: "",
			priority: "",
			plan: [],
		});
		const { buildCareerTools } = await import("./tools");
		const input = {
			userId: "alice",
			context: await service.context({ userId: "alice", applicationId: "alice-app" }),
			shareApplication: true,
			shareMemory: true,
			tab: undefined,
			sourceMessageId: undefined,
		};
		const history = buildCareerTools(input).read_real_interview_history?.execute?.(
			{},
			{
				toolCallId: "history",
				messages: [],
				context: {},
			},
		);
		expect(await history).toMatchObject([{ data: { kind: "debrief" } }]);
		expect(buildCareerTools({ ...input, shareMemory: false })).not.toHaveProperty("read_real_interview_history");
	});

	it.each(["corrected", "excluded", "forgotten"] as const)(
		"keeps debriefs containing %s facts out of subsequent coaching without deleting saved work",
		async (change) => {
			const original = await fact("alice", "I led confidential Project Willow.");
			const debrief = {
				kind: "debrief",
				round: "Technical",
				question: "Describe a project.",
				answer: "I described my work.",
				landed: "well",
				title: "Use a concrete example",
				verdicts: [{ tag: "supported", text: original.text }],
				nextRound: "Prepare another example.",
				priority: "",
				plan: [],
			};
			const old = await savedItem("alice-app", debrief, [original.id]);
			if (change === "forgotten") await service.forgetFact("alice", original.id);
			else
				await service.updateFact("alice", {
					id: original.id,
					...(change === "corrected" ? { text: "I contributed to Project Willow." } : { status: "excluded" }),
				});
			const current = { ...debrief, title: "A fresh debrief", verdicts: [] };
			await savedItem("alice-app", current);
			const context = await service.context({ userId: "alice", applicationId: "alice-app" });
			expect(JSON.stringify(context)).not.toContain(original.text);
			const { buildCareerTools } = await import("./tools");
			const tools = buildCareerTools({
				userId: "alice",
				context,
				shareApplication: true,
				shareMemory: true,
				tab: undefined,
				sourceMessageId: undefined,
			});
			const history = await tools.read_real_interview_history?.execute?.(
				{},
				{ toolCallId: "history", messages: [], context: {} },
			);
			expect(history).toMatchObject([{ data: current }]);
			expect(JSON.stringify(history)).not.toContain(original.text);
			expect(await service.savedItems({ userId: "alice", applicationId: "alice-app" })).toContainEqual(
				expect.objectContaining({ id: old.id, data: expect.objectContaining({ verdicts: debrief.verdicts }) }),
			);
		},
	);

	it("checks access on an empty saved list without assembling the full career context", async () => {
		const context = vi.spyOn(service, "context");
		try {
			await expect(service.savedItems({ userId: "alice", applicationId: "alice-app" })).resolves.toEqual([]);
			await expect(service.savedItems({ userId: "bob", applicationId: "alice-app" })).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
			await expect(service.savedItems({ userId: "alice", applicationId: null })).resolves.toEqual([]);
			expect(context).not.toHaveBeenCalled();
		} finally {
			context.mockRestore();
		}
	});

	it("checks the same version as generation for shared, live, submitted and withheld sources", async () => {
		const userId = "alice";
		const applicationId = "alice-app";
		await service.saveProfile(userId, careerProfileDataSchema.parse({ priorities: "Build reliable systems" }));
		const supporting = await fact(userId, "I contributed to a reliability project.");
		await service.saveStory(userId, story([supporting.id]));
		const quote = "ACME submitted reliability lead";
		const sent = await fact(userId, quote, applicationId, { kind: "resume-version", id: "sent-acme", quote });
		await service.updateFact(userId, { id: supporting.id, text: "I led a reliability project." });
		const checked = async (id: string | null) => {
			const input = { userId, applicationId: id };
			const context = await service.context(input);
			const data = id
				? fit
				: {
						kind: "practice",
						question: "Describe an incident.",
						origin: "simulated",
						mode: "typed",
						answer: "I coordinated the response.",
						title: "Clear",
						works: "",
						strengthen: "",
						opening: "",
						note: "Clear",
					};
			const saved = await service.saveSavedItem({
				...input,
				interviewId: null,
				title: "Check freshness",
				data: savedItemDataSchema.parse(data),
				evidence: { factIds: [], storyIds: [] },
				inputVersion: context.version,
			});
			if (!saved) throw new Error("Missing item");
			const full = vi.spyOn(service, "context");
			try {
				const result = await service.savedItems(input);
				expect(result.find((item) => item.id === saved.id)?.outdated).toBe(false);
				expect(full).not.toHaveBeenCalled();
			} finally {
				full.mockRestore();
			}
			return saved.id;
		};
		const previous = await checked(applicationId);
		await checked(null);
		await service.updateFact(userId, { id: sent.id, status: "excluded" });
		const items = await service.savedItems({ userId, applicationId });
		expect(items.find((item) => item.id === previous)?.outdated).toBe(true);
		await checked(applicationId);
		await getDb()
			.update(tables.application)
			.set({ sentResumeVersionId: null })
			.where(eq(tables.application.id, applicationId));
		await checked(applicationId);
		await getDb().update(tables.resume).set({ archivedAt: new Date() }).where(eq(tables.resume.id, "shared-resume"));
		await checked(applicationId);
	});

	it("marks saved items outdated when the application or its interview changes, within that application", async () => {
		const first = await savedItem("alice-app", fit);
		const outdated = async (id: string) =>
			(await service.savedItems({ userId: "alice", applicationId: "alice-app" })).find((item) => item.id === id)
				?.outdated;
		expect(await outdated(first.id)).toBe(false);
		await applications.update({ userId: "alice", id: "alice-app", company: "ACME Labs" });
		expect(await outdated(first.id)).toBe(true);
		const second = await savedItem("alice-app", fit);
		expect(await outdated(second.id)).toBe(false);
		await applications.updateInterview({
			userId: "alice",
			id: "alice-app",
			entryId: round.id,
			audience: "panel",
			participants: [{ name: "Sam Example", role: "Panel chair" }],
		});
		expect(await outdated(second.id)).toBe(true);
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-other" })).toEqual([]);
		expect(
			(await service.exportData("alice")).messages.find((message) => message.id === "private-message")?.uiMessage,
		).toEqual({ role: "user", parts: [{ type: "text", text: "My ACME interview notes are private." }] });
	});

	it("applies only the ticked reply changes, once, and never moves a Saved application past Applied", async () => {
		const reply = await savedItem("alice-app", {
			kind: "reply",
			message: "We'd like to invite you to the next round and can offer EUR 90,000.",
			title: "They're inviting you to the next round",
			asks: [],
			unconfirmed: [],
			reply: "",
			changes: [
				{ type: "stage", stage: "interview" },
				{ type: "follow-up", at: "2030-10-09T09:00:00Z", note: "Confirm a time." },
				{ type: "offer" },
			],
			offer: { currency: "EUR", period: "year", base: 90_000, variable: null },
		});
		const savedApplication = await applications.getById({ userId: "alice", id: "alice-app" });
		await expect(service.applyReply("alice", reply.id, [0])).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: "Mark the application as applied first.",
		});
		expect(await applications.getById({ userId: "alice", id: "alice-app" })).toEqual(savedApplication);
		await applications.update({ userId: "alice", id: "alice-app", status: "applied" });
		await expect(service.applyReply("alice", reply.id, [1, 2])).rejects.toMatchObject({ code: "CONFLICT" });
		const refreshed = await savedItem("alice-app", reply.data);
		await service.applyReply("alice", refreshed.id, [1, 2]);
		const applied = await applications.getById({ userId: "alice", id: "alice-app" });
		expect(applied).toMatchObject({
			status: "applied",
			followUpAt: new Date("2030-10-09T09:00:00Z"),
			followUpNote: "Confirm a time.",
		});
		const items = await service.savedItems({ userId: "alice", applicationId: "alice-app" });
		expect(items.find((item) => item.id === refreshed.id)?.data).toMatchObject({ applied: { changes: [1, 2] } });
		expect(items.filter((item) => item.data.kind === "offer")).toMatchObject([
			{ data: { base: 90_000, currency: "EUR" } },
		]);
		await service.applyReply("alice", refreshed.id, [0, 2]);
		expect(await applications.getById({ userId: "alice", id: "alice-app" })).toEqual(applied);
		expect((await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "offer" })).length).toBe(1);
	});

	it("records the confirmed receipt and moves a Saved application in one transaction", async () => {
		const reply = await savedItem("alice-app", {
			kind: "reply",
			message: "Thanks for applying. We'd like to invite you to the next round.",
			title: "They're inviting you to the next round",
			asks: [],
			unconfirmed: [],
			reply: "",
			changes: [{ type: "stage", stage: "interview" }],
			offer: null,
		});
		const app = await applications.getById({ userId: "alice", id: "alice-app" });
		const answers = [
			{ id: "why", question: "Why ACME?", answer: "Reliability work at scale.", factIds: [] as string[] },
		];
		await service.saveWorkspace("alice", "alice-app", { answers }, { answers: [] });
		await service.applyReply("alice", reply.id, [0], {
			answers,
			expectedAnswers: answers,
			expectedDocuments: { resumeId: app.resumeId, coverLetterId: app.coverLetterId },
		});
		const after = await applications.getById({ userId: "alice", id: "alice-app" });
		expect(after.status).toBe("interview");
		expect(after.sentResumeVersionId).toBe("sent-acme");
		expect((await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" })).length).toBe(1);
		const applied = (await service.savedItems({ userId: "alice", applicationId: "alice-app" })).find(
			(item) => item.id === reply.id,
		)?.data;
		expect(applied).toMatchObject({ applied: { changes: [0] } });
		// A retry after a lost success response sees the committed receipt and is a no-op, not a false CONFLICT.
		await expect(
			service.applyReply("alice", reply.id, [0], {
				answers,
				expectedAnswers: answers,
				expectedDocuments: { resumeId: app.resumeId, coverLetterId: app.coverLetterId },
			}),
		).resolves.toEqual({ stages: [] });
		expect((await applications.getById({ userId: "alice", id: "alice-app" })).status).toBe("interview");
		expect((await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" })).length).toBe(1);
		expect(
			(await service.savedItems({ userId: "alice", applicationId: "alice-app" })).find((item) => item.id === reply.id)
				?.data,
		).toEqual(applied);
	});

	it("serializes a confirmed reply with Forget in owner-before-artifact order", async () => {
		const evidence = await fact("alice", "Original support");
		const reply = await savedItem(
			"alice-app",
			{
				kind: "reply",
				message: "Next round",
				title: "Invite",
				asks: [],
				unconfirmed: [],
				reply: "",
				changes: [{ type: "stage", stage: "interview" }],
				offer: null,
			},
			[evidence.id],
		);
		const app = await applications.getById({ userId: "alice", id: "alice-app" });
		const concurrent = new Pool({ connectionString: databaseUrl, max: 3, options: `-c search_path=${schemaName}` });
		const original = fixture.db;
		const holder = await pool.connect();
		let applying: Promise<unknown> | undefined;
		let forgetting: Promise<unknown> | undefined;
		try {
			await holder.query("BEGIN");
			await holder.query("SELECT id FROM career_artifact WHERE id=$1 FOR UPDATE", [reply.id]);
			const holderPid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
			if (!holderPid) throw new Error("Missing lock-holder backend");
			fixture.db = drizzle({ client: concurrent });
			applying = service.applyReply("alice", reply.id, [0], {
				answers: [],
				expectedAnswers: [],
				expectedDocuments: { resumeId: app.resumeId, coverLetterId: app.coverLetterId },
			});
			// Observe the actual SQL wait, rather than guessing when Apply acquired its owner lock.
			let applyPid: number | undefined;
			await vi.waitFor(
				async () => {
					const rows = await admin.query<{ pid: number; query: string; blockers: number[] }>(
						"SELECT pid, query, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()",
					);
					applyPid = rows.rows.find(
						(row) => row.blockers.includes(holderPid) && row.query.includes("career_artifact"),
					)?.pid;
					expect(applyPid).toBeDefined();
				},
				{ timeout: 5000, interval: 10 },
			);
			forgetting = service.forgetFact("alice", evidence.id);
			await vi.waitFor(
				async () => {
					const rows = await admin.query<{ query: string; blockers: number[] }>(
						"SELECT query, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()",
					);
					expect(rows.rows.some((row) => row.blockers.includes(applyPid ?? 0) && row.query.includes('"user"'))).toBe(
						true,
					);
				},
				{ timeout: 5000, interval: 10 },
			);
			await holder.query("COMMIT");
			const [receipt] = await Promise.all([applying, forgetting]);
			expect(receipt).toMatchObject({ stages: [{ id: "alice-app", status: "interview" }] });
			expect((await applications.getById({ userId: "alice", id: "alice-app" })).status).toBe("interview");
			expect((await service.facts({ userId: "alice" })).some((row) => row.id === evidence.id)).toBe(false);
		} finally {
			await holder.query("ROLLBACK");
			holder.release();
			await Promise.allSettled([applying, forgetting]);
			fixture.db = original;
			await concurrent.end();
		}
	}, 20_000);

	it("keeps every supplied offer term through extraction, explicit apply and the stored offer row", async () => {
		const { generateCareer } = await import("./generate");
		const offer = {
			version: "written",
			currency: "EUR",
			period: "year",
			base: 82_000,
			variable: 8_200,
			variableConditions: "10% of base, paid annually",
			equity: "0.05% over four years",
			location: "Berlin",
			officeDays: 2,
			leave: "30 days",
			learning: 2_000,
			other: "Relocation support",
			respondBy: "2026-11-20T17:00:00+01:00",
			startDate: "2027-01-04",
		};
		fixture.generate.mockResolvedValueOnce({
			title: "An offer with a deadline",
			asks: [],
			unconfirmed: [],
			reply: "Thank you for the offer.",
			changes: [{ type: "offer" }],
			offer,
		});
		await generateCareer({
			userId: "alice",
			applicationId: "alice-app",
			locale: "en-US",
			task: { task: "reply", message: "We are pleased to offer you the role. Let us know by 20 November." },
		});
		const prompt = String(fixture.generate.mock.calls[0]?.[1]?.prompt);
		expect(prompt).toContain("Put a stated decision deadline in offer.respondBy");
		expect(prompt).toContain("Never copy an unrelated follow-up date into offer.respondBy");
		const reply = (await service.savedItems({ userId: "alice", applicationId: "alice-app" })).find(
			(item) => item.data.kind === "reply",
		);
		expect(reply?.data.kind === "reply" ? reply.data.offer : null).toMatchObject(offer);

		if (!reply) throw new Error("Expected the saved reply.");
		await service.applyReply("alice", reply.id, [0]);
		const [stored] = await getDb()
			.select()
			.from(tables.careerArtifact)
			.where(eq(tables.careerArtifact.applicationId, "alice-app"));
		const offers = (await getDb().select().from(tables.careerArtifact)).filter((row) => row.data.kind === "offer");
		expect(offers).toHaveLength(1);
		expect(offers[0]?.data).toMatchObject(offer);
		expect(stored).toBeDefined();
	});

	it("leaves a Saved application untouched when the confirmed documents no longer match", async () => {
		const reply = await savedItem("alice-app", {
			kind: "reply",
			message: "Please confirm the next round.",
			title: "Invite",
			asks: [],
			unconfirmed: [],
			reply: "",
			changes: [{ type: "stage", stage: "interview" }],
			offer: null,
		});
		const app = await applications.getById({ userId: "alice", id: "alice-app" });
		const answers = [{ id: "why", question: "Why?", answer: "Because.", factIds: [] as string[] }];
		await expect(
			service.applyReply("alice", reply.id, [0], {
				answers,
				expectedAnswers: answers,
				expectedDocuments: { resumeId: "another-resume", coverLetterId: null },
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
		const after = await applications.getById({ userId: "alice", id: "alice-app" });
		expect(after.status).toBe("saved");
		expect(after.updatedAt).toEqual(app.updatedAt);
		expect((await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" })).length).toBe(0);
	});

	it("proposes and remembers only words the user wrote, by message row or chat id, whatever the memory mode", async () => {
		const asked = "Which opportunities best match my priorities?";
		await getDb()
			.update(tables.agentMessage)
			.set({ uiMessage: { id: "chat-message-1", role: "user", parts: [{ type: "text", text: asked }] } })
			.where(eq(tables.agentMessage.id, "alice-message"));
		const preference = "A product team that treats design systems as a product";
		await service.saveProfile("alice", careerProfileDataSchema.parse({ memoryMode: "ask", priorities: preference }));
		const { buildCareerTools } = await import("./tools");
		const remember = async (quote: string) => {
			const context = await service.context({ userId: "alice" });
			const tools = buildCareerTools({
				userId: "alice",
				context,
				shareApplication: true,
				shareMemory: true,
				tab: undefined,
				sourceMessageId: "alice-message",
			});
			return tools.remember_fact?.execute?.(
				{ quote, category: "preference" },
				{ toolCallId: "call", messages: [], context: {} },
			) as Promise<{ status: string; reason?: string }>;
		};
		// Words from Preferences are not the user's message: no proposal they could never save.
		expect(await remember(preference)).toMatchObject({ status: "skipped", reason: expect.any(String) });
		expect(await remember("best match my priorities")).toMatchObject({ status: "proposed" });
		await service.saveProfile("alice", careerProfileDataSchema.parse({ memoryMode: "auto" }));
		expect(await remember(preference)).toMatchObject({ status: "skipped" });
		expect(await service.facts({ userId: "alice" })).toEqual([]);

		// "Remember" on the message in the chat knows only its chat id; the fact records the saved row, in Never mode too.
		await service.saveProfile("alice", careerProfileDataSchema.parse({ memoryMode: "off" }));
		const manual = {
			applicationId: null,
			text: "I want opportunities that match my priorities.",
			category: "preference" as const,
			source: { kind: "user-message" as const, id: "chat-message-1", quote: "best match my priorities" },
		};
		const saved = await service.saveFact("alice", manual);
		expect(saved?.source).toEqual({ kind: "user-message", id: "alice-message", quote: "best match my priorities" });
		// The same words remembered again, by either id, are the same fact.
		expect(
			await service.saveFact("alice", { ...manual, source: { ...manual.source, id: "alice-message" } }),
		).toBeNull();
		await expect(
			service.saveFact("alice", { ...manual, source: { ...manual.source, quote: preference } }),
		).rejects.toMatchObject({ code: "BAD_REQUEST", message: "The source does not contain that quotation." });
		await expect(service.saveFact("bob", manual)).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			service.saveFact("alice", {
				...manual,
				source: { kind: "user-message", id: "private-message", quote: "interview notes" },
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("commits Apply at once, and Undo reverses only what it set while nothing changed it since", async () => {
		await applications.update({
			userId: "alice",
			id: "alice-app",
			status: "applied",
			followUpAt: new Date("2030-11-15T00:00:00Z"),
			followUpDateOnly: true,
			followUpNote: "Previous next step.",
		});
		const message = {
			kind: "reply",
			message: "We'd like to offer you the role at EUR 90,000. Please reply by 20 November.",
			title: "They're making an offer",
			asks: [],
			unconfirmed: [],
			reply: "",
			changes: [
				{ type: "stage", stage: "offer" },
				{ type: "follow-up", at: "2030-11-18T09:00:00Z", note: "Reply with your decision." },
				{ type: "offer" },
				{ type: "offer" },
			],
			offer: { currency: "EUR", period: "year", base: 90_000, variable: null, variableConditions: "10% target" },
		};
		const before = await applications.getById({ userId: "alice", id: "alice-app" });
		const reply = await savedItem("alice-app", message);
		await service.applyReply("alice", reply.id, [0, 1, 2, 3]);
		const applied = await applications.getById({ userId: "alice", id: "alice-app" });
		expect(applied).toMatchObject({ status: "offer", followUpNote: "Reply with your decision." });
		const offers = await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "offer" });
		expect(offers).toHaveLength(1);
		const [offer] = offers;
		expect(offer?.data).toMatchObject({ origin: "message", base: 90_000, variableConditions: "10% target" });

		// Two Undo requests at once (two tabs, a double click) restore the application once.
		const inverses = await Promise.all([service.undoReply("alice", reply.id), service.undoReply("alice", reply.id)]);
		expect(inverses.flatMap((result) => result.stages)).toMatchObject([
			{ id: "alice-app", status: "applied", laneId: before.laneId },
		]);
		const undone = await applications.getById({ userId: "alice", id: "alice-app" });
		expect(undone).toMatchObject({
			status: "applied",
			laneId: before.laneId,
			followUpAt: before.followUpAt,
			followUpNote: before.followUpNote,
			followUpDateOnly: true,
			// What was recorded as sent stays: Undo is not a new submission.
			appliedAt: before.appliedAt,
			sentResumeVersionId: before.sentResumeVersionId,
		});
		expect(undone.activity.length).toBe(applied.activity.length + 1);
		type Entry = (typeof undone.activity)[number];
		const appliedEntries = (activity: Entry[]) =>
			activity.filter(
				(entry): entry is Extract<Entry, { type: "stage" }> => entry.type === "stage" && entry.stage === "applied",
			);
		expect(appliedEntries(undone.activity).filter((entry) => entry.canonicalTransition !== false)).toEqual(
			appliedEntries(applied.activity),
		);
		expect(appliedEntries(undone.activity)).toContainEqual(expect.objectContaining({ canonicalTransition: false }));
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "offer" })).toEqual([]);
		const [restored] = (
			await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "reply" })
		).filter((item) => item.id === reply.id);
		expect(restored?.data).toMatchObject({ applied: null });

		// A later change to a field Apply set is the user's; Undo refuses rather than overwrite it.
		const second = await savedItem("alice-app", message);
		await service.applyReply("alice", second.id, [1]);
		await applications.update({ userId: "alice", id: "alice-app", followUpNote: "Call Sam first." });
		await expect(service.undoReply("alice", second.id)).rejects.toMatchObject({ code: "CONFLICT" });
		expect(await applications.getById({ userId: "alice", id: "alice-app" })).toMatchObject({
			followUpNote: "Call Sam first.",
		});

		// So is an offer corrected since; a deleted one simply has nothing to remove.
		const third = await savedItem("alice-app", message);
		await service.applyReply("alice", third.id, [2]);
		const [saved] = await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "offer" });
		if (saved?.data.kind !== "offer") throw new Error("Expected the applied offer.");
		const { kind: _kind, origin: _origin, editedAt: _editedAt, ...terms } = saved.data;
		await service.updateOffer("alice", saved.id, { ...terms, respondBy: "2030-11-20T17:00:00Z" }, terms);
		await expect(service.undoReply("alice", third.id)).rejects.toMatchObject({ code: "CONFLICT" });
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "offer" })).toHaveLength(1);
		const fourth = await savedItem("alice-app", message);
		await service.applyReply("alice", fourth.id, [2]);
		const [, extracted] = await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "offer" });
		await service.deleteSavedItem("alice", extracted?.id ?? "");
		await service.undoReply("alice", fourth.id);
		await expect(service.undoReply("bob", fourth.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("corrects offer terms only from the copy the user edited, keeping where they came from", async () => {
		const input = careerOfferInputSchema.parse({
			applicationId: "alice-app",
			currency: "USD",
			period: "year",
			base: 120_000,
			variable: null,
		});
		const created = await service.createOffer("alice", input);
		if (created?.data.kind !== "offer") throw new Error("Expected an offer.");
		const { kind: _kind, origin, editedAt: _editedAt, ...terms } = created.data;
		expect(origin).toBe("manual");
		const updated = await service.updateOffer(
			"alice",
			created.id,
			{ ...terms, base: 125_000, version: "verbal" },
			terms,
		);
		expect(updated).toMatchObject({
			title: "ACME · Verbal offer",
			data: { kind: "offer", base: 125_000, origin: "manual", editedAt: expect.any(String) },
		});
		if (updated.data.kind !== "offer") throw new Error("Expected corrected offer terms.");
		const revised = offerTermsSchema.parse(updated.data);
		const version = await service.updateOffer("alice", created.id, { ...revised, variablePercent: 10 }, revised, true);
		expect(version.id).not.toBe(created.id);
		expect(version.data).toMatchObject({ base: 125000, variable: null, variablePercent: 10, origin: "manual" });
		expect(
			(await service.savedItems({ userId: "alice", kind: "offer" })).find((row) => row.id === created.id)?.data,
		).toMatchObject({ base: 125000, variable: null });
		await expect(service.updateOffer("bob", created.id, revised, revised, true)).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(service.updateOffer("alice", created.id, revised, terms, true)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		// A second tab still holding the first copy can't overwrite the correction.
		await expect(service.updateOffer("alice", created.id, { ...terms, base: 1 }, terms)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		await expect(service.updateOffer("bob", created.id, terms, terms)).rejects.toMatchObject({ code: "NOT_FOUND" });
		const fit = (await service.savedItems({ userId: "alice", applicationId: "alice-app" })).find(
			(item) => item.data.kind !== "offer",
		);
		if (fit)
			await expect(service.updateOffer("alice", fit.id, terms, terms)).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("keeps a saved offer version when Undo removes the offer extracted by a reply", async () => {
		await applications.update({ userId: "alice", id: "alice-app", status: "applied" });
		const reply = await savedItem("alice-app", {
			kind: "reply",
			message: "An offer from Fictional Labs",
			title: "An offer",
			asks: [],
			unconfirmed: [],
			reply: "",
			changes: [{ type: "offer" }],
			offer: { currency: "EUR", period: "year", base: 90000, variable: null },
		});
		await service.applyReply("alice", reply.id, [0]);
		const [original] = await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "offer" });
		if (original?.data.kind !== "offer") throw new Error("Expected extracted offer");
		const expected = offerTermsSchema.parse(original.data);
		const version = await service.updateOffer(
			"alice",
			original.id,
			{ ...expected, base: 95000 },
			expected,
			true,
			randomUUID(),
		);
		await service.undoReply("alice", reply.id);
		const remaining = await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "offer" });
		expect(remaining).toMatchObject([{ id: version.id, data: { base: 95000, origin: "message" } }]);
		expect(remaining.map((row) => row.id)).not.toContain(original.id);
	});

	it("replays one receipted offer version without duplicating it or reviving a deleted version", async () => {
		const input = careerOfferInputSchema.parse({
			applicationId: "alice-app",
			currency: "EUR",
			period: "year",
			base: 85000,
			variable: null,
		});
		const original = await service.createOffer("alice", input);
		if (original?.data.kind !== "offer") throw new Error("Expected an offer.");
		const expected = offerTermsSchema.parse(original.data);
		const terms = { ...expected, base: 90000 };
		const newId = randomUUID();
		const save = () => service.updateOffer("alice", original.id, terms, expected, true, newId);
		const [first, replay] = await Promise.all([save(), save()]);
		expect(replay.id).toBe(first.id);
		expect(first.id).toBe(newId);
		expect(await service.savedItems({ userId: "alice", kind: "offer" })).toHaveLength(2);
		await expect(
			service.updateOffer("alice", original.id, { ...terms, base: 1 }, expected, true, newId),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(service.updateOffer("bob", original.id, terms, expected, true, newId)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		await expect(service.updateOffer("bob", original.id, terms, expected, true, randomUUID())).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await service.updateOffer("alice", original.id, { ...expected, base: 86000 }, expected);
		expect((await save()).id).toBe(newId);
		await service.deleteSavedItem("alice", original.id);
		expect((await save()).id).toBe(newId);
		await service.deleteSavedItem("alice", newId);
		await expect(save()).rejects.toMatchObject({ code: "CONFLICT" });
		expect(await service.savedItems({ userId: "alice", kind: "offer" })).toHaveLength(0);
	});

	it("names the messages no longer sent after Knowledge changes, and replies that ended early", async () => {
		const { agentService } = await import("../agent/service");
		const at = (minutes: number) => new Date(Date.UTC(2026, 9, 1, 9, minutes));
		const row = (id: string, threadId: string, sequence: number, role: "user" | "assistant", parts: unknown[]) => ({
			id: `row-${id}`,
			userId: "alice",
			threadId,
			role,
			status: "completed",
			sequence,
			createdAt: at(sequence),
			uiMessage: { id, role, parts },
		});
		const text = (value: string) => [{ type: "text", text: value }];
		await thread("alice-document", "alice", null);
		await getDb()
			.update(tables.agentThread)
			.set({ scope: "document", workingResumeId: "shared-resume", sourceResumeId: "shared-resume" })
			.where(eq(tables.agentThread.id, "alice-document"));
		await getDb()
			.insert(tables.agentMessage)
			.values([
				row("ask", "alice-shared", 2, "user", text("Remember my code word PELICAN-42.")),
				row("answer", "alice-shared", 3, "assistant", text("Noted.")),
				{ ...row("stopped", "alice-shared", 4, "assistant", text("word0 word1")), status: "canceled" },
				row("edit", "alice-document", 1, "user", text("Tighten my summary.")),
				row("edited", "alice-document", 2, "assistant", text("Here is a tighter summary.")),
				row("use", "alice-document", 3, "user", text("Add my conference talk.")),
				row("used", "alice-document", 4, "assistant", [
					{ type: "tool-search_career_knowledge", toolCallId: "k", state: "output-available", output: {} },
				]),
			]);
		const get = (id: string) => agentService.threads.get({ id, userId: "alice" });
		expect(await get("alice-shared")).toMatchObject({
			history: { cutoffAt: null, withheld: [] },
			interrupted: ["stopped"],
		});

		// Forgetting any fact withholds the coach's earlier messages; the conversation says which.
		const forgotten = await fact("alice", "I reduced recovery time by 40 percent.");
		await service.forgetFact("alice", forgotten.id);
		const career = await get("alice-shared");
		expect(career.history?.cutoffAt).toBeInstanceOf(Date);
		expect(career.history?.withheld).toEqual(["ask", "answer", "stopped"]);
		// A document conversation keeps what it wrote before it first searched Knowledge.
		expect((await get("alice-document")).history?.withheld).toEqual(["used"]);
		await expect(agentService.threads.get({ id: "alice-shared", userId: "bob" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
	});

	it("keeps workspace keys a partial save leaves out, and only the owner can write it", async () => {
		await getDb()
			.update(tables.application)
			.set({ sentResumeVersionId: null })
			.where(eq(tables.application.id, "alice-app"));
		const answers = [{ id: "why", question: "Why ACME?", answer: "Reliability work.", factIds: [] }];
		await service.saveWorkspace("alice", "alice-app", { answers, checklist: [1] }, { answers: [], checklist: [] });
		await service.saveWorkspace("alice", "alice-app", { message: "Thanks for applying." }, { message: "" });
		await expect(
			service.saveWorkspace("bob", "alice-app", { message: "Overwrite" }, { message: "" }),
		).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(await service.workspace("alice", "alice-app")).toMatchObject({
			answers,
			checklist: [1],
			message: "Thanks for applying.",
		});
	});

	it("removes only the unchanged owned answer, retains other fields, and never recreates a removed answer", async () => {
		const applicationId = "answer-remove-owned";
		await getDb()
			.insert(tables.application)
			.values({ id: applicationId, userId: "alice", company: "Northwind", role: "Engineer" });
		const answer = { id: "why", question: "Why Northwind?", answer: "Fictional reliability work.", factIds: [] };
		const other = { ...answer, id: "other", question: "Another question" };
		await service.saveWorkspace(
			"alice",
			applicationId,
			{ answers: [answer, other], checklist: [1], message: "Keep this" },
			{ answers: [], checklist: [], message: "" },
		);
		await expect(service.deleteWorkspaceAnswer("bob", applicationId, answer.id, answer)).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect((await service.workspace("alice", applicationId)).answers).toEqual([answer, other]);
		await service.deleteWorkspaceAnswer("alice", applicationId, answer.id, answer);
		await expect(
			service.saveWorkspace("alice", applicationId, { answers: [answer, other] }, { answers: [answer, other] }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await service.deleteWorkspaceAnswer("alice", applicationId, answer.id, answer);
		expect(await service.workspace("alice", applicationId)).toMatchObject({
			answers: [other],
			checklist: [1],
			message: "Keep this",
		});
	});

	it("refuses stale answer removal and preserves an independent concurrent workspace save", async () => {
		const applicationId = "answer-remove-concurrent";
		await getDb()
			.insert(tables.application)
			.values({ id: applicationId, userId: "alice", company: "Northwind", role: "Engineer" });
		const answer = { id: "why", question: "Why Northwind?", answer: "Original answer", factIds: [] };
		const updated = { ...answer, answer: "Newer answer" };
		await service.saveWorkspace("alice", applicationId, { answers: [answer] }, { answers: [] });
		await service.saveWorkspace("alice", applicationId, { answers: [updated] }, { answers: [answer] });
		await expect(service.deleteWorkspaceAnswer("alice", applicationId, answer.id, answer)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		await Promise.all([
			service.deleteWorkspaceAnswer("alice", applicationId, answer.id, updated),
			service.saveWorkspace("alice", applicationId, { checklist: [2] }, { checklist: [] }),
		]);
		expect(await service.workspace("alice", applicationId)).toMatchObject({ answers: [], checklist: [2] });
	});

	it("workspace answer removal preserves the immutable submitted answer, review receipt and stage history", async () => {
		const applicationId = "answer-removal-review";
		await getDb()
			.insert(tables.application)
			.values({ id: applicationId, userId: "alice", company: "Northwind", role: "Engineer" });
		const answer = { id: "why", question: "Why Northwind?", answer: "Fictional submitted answer", factIds: [] };
		await service.saveWorkspace(
			"alice",
			applicationId,
			{ answers: [answer], checklist: [1, 3] },
			{ answers: [], checklist: [] },
		);
		await service.submitApplication("alice", applicationId, [answer], [answer]);
		const before = await applications.getById({ userId: "alice", id: applicationId });
		const saved = await service.savedItems({ userId: "alice", applicationId, kind: "answers" });
		const review = (await service.workspace("alice", applicationId)).submissionReview;
		expect(review).toMatchObject({ checklist: [1, 3], answerVersionId: expect.any(String) });
		const removed = await service.deleteWorkspaceAnswer("alice", applicationId, answer.id, answer);
		expect(removed).toMatchObject({ answers: [], submissionReview: review });
		const repeated = await service.deleteWorkspaceAnswer("alice", applicationId, answer.id, answer);
		expect(repeated.submissionReview).toEqual(review);
		expect(await service.workspace("alice", applicationId)).toMatchObject({ answers: [], submissionReview: review });
		const [stored] = await getDb()
			.select()
			.from(tables.careerWorkspace)
			.where(eq(tables.careerWorkspace.applicationId, applicationId));
		expect(stored?.submissionReview).toEqual(review);
		expect(stored?.data).not.toHaveProperty("submissionReview");
		expect(await service.savedItems({ userId: "alice", applicationId, kind: "answers" })).toEqual(saved);
		const after = await applications.getById({ userId: "alice", id: applicationId });
		expect(after.activity).toEqual(before.activity);
		expect(after.sentResumeVersionId).toBe(before.sentResumeVersionId);
		expect(after.sentCoverLetterVersionId).toBe(before.sentCoverLetterVersionId);
	});

	it("adopts the device country on the first search without a Preferences visit", async () => {
		const { searchScope } = await import("../web-access/regions");
		await service.saveProfile("alice", careerProfileDataSchema.parse({ priorities: "Autonomy" }));
		expect(await searchScope("alice", "Australia/Melbourne")).toEqual({ regions: ["AU"], locations: [] });
		expect(await service.profile("alice")).toMatchObject({ priorities: "Autonomy", searchRegions: ["AU"] });
		expect((await service.profile("bob")).searchRegions).toBeUndefined();
		await searchScope("alice", "Europe/Berlin");
		expect((await service.profile("alice")).searchRegions).toEqual(["AU"]);
	});

	it.each([null, [], ["DE"]])(
		"keeps explicit search regions %j when the device country differs",
		async (searchRegions) => {
			const { searchScope } = await import("../web-access/regions");
			await service.saveProfile("alice", careerProfileDataSchema.parse({ searchRegions }));
			expect((await searchScope("alice", "Australia/Melbourne")).regions).toEqual(searchRegions ?? []);
			expect((await service.profile("alice")).searchRegions).toEqual(searchRegions);
		},
	);

	it("uses the account country before the device and ignores unknown device time zones", async () => {
		const { searchScope } = await import("../web-access/regions");
		await getDb().update(tables.user).set({ timezone: "Europe/Berlin" }).where(eq(tables.user.id, "alice"));
		expect((await searchScope("alice", "Australia/Melbourne")).regions).toEqual(["DE"]);
		expect((await service.profile("alice")).searchRegions).toBeUndefined();
		expect((await searchScope("bob", "Not/AZone")).regions).toEqual([]);
		expect((await service.profile("bob")).searchRegions).toBeUndefined();
	});

	it("keeps a concurrent explicit preference save when initializing the device country", async () => {
		const { searchScope } = await import("../web-access/regions");
		await Promise.all([
			searchScope("alice", "Australia/Melbourne"),
			service.saveProfile("alice", careerProfileDataSchema.parse({ priorities: "Autonomy", searchRegions: ["DE"] })),
		]);
		expect(await service.profile("alice")).toMatchObject({ priorities: "Autonomy", searchRegions: ["DE"] });
	});

	it("keeps stored search regions when a save from an older client leaves the key out", async () => {
		await service.saveProfile("alice", careerProfileDataSchema.parse({ searchRegions: ["AU"] }));
		const older = careerProfileDataSchema.parse({ priorities: "x" });
		delete older.searchRegions;

		expect(await service.saveProfile("alice", older)).toMatchObject({ priorities: "x", searchRegions: ["AU"] });
		expect(await service.profile("alice")).toMatchObject({ priorities: "x", searchRegions: ["AU"] });

		await service.saveProfile("alice", careerProfileDataSchema.parse({ searchRegions: null }));
		expect((await service.profile("alice")).searchRegions).toBeNull();
	});

	it("keeps independent memory and Preferences saves, including concurrent writes", async () => {
		const original = careerProfileDataSchema.parse({
			memoryMode: "auto",
			priorities: "Time for mentoring",
			minBase: { amount: 95000, currency: "EUR", period: "year" },
			searchRegions: ["DE"],
		});
		await service.saveProfile("alice", original);
		const { memoryMode: _memoryMode, ...preferences } = original;
		await Promise.all([
			service.saveProfile("alice", { memoryMode: "off" }),
			service.saveProfile("alice", { ...preferences, priorities: "Thoughtful work", memoryMode: undefined }),
		]);
		expect(await service.profile("alice")).toEqual({
			...original,
			memoryMode: "off",
			priorities: "Thoughtful work",
		});
		for (const memoryMode of ["ask", "auto", "off"] as const) {
			await service.saveProfile("alice", { memoryMode });
			expect(await service.profile("alice")).toMatchObject({
				memoryMode,
				priorities: "Thoughtful work",
				minBase: original.minBase,
				searchRegions: ["DE"],
			});
		}
		expect((await service.profile("bob")).memoryMode).toBe("ask");
	});

	it("exports source metadata and owned coaching records without credentials, then cascades account deletion", async () => {
		await service.saveProfile("alice", careerProfileDataSchema.parse({ priorities: "Autonomy" }));
		const saved = await fact("alice", "I mentor junior engineers.");
		await fact("bob", "Bob keeps this fact.");
		await service.saveStory("alice", story([saved.id]));
		await savedItem("alice-app", fit, [saved.id]);
		await service.saveWorkspace("alice", "alice-app", { message: "Thanks for applying." }, { message: "" });
		await getDb().insert(tables.aiProvider).values({
			id: "alice-provider",
			userId: "alice",
			label: "Fixture",
			provider: "openai",
			model: "fixture-model",
			encryptedApiKey: "secret-in-fixture",
			apiKeySalt: "private-salt",
			apiKeyHash: "private-hash",
			apiKeyPreview: "private-preview",
		});
		await getDb()
			.insert(tables.careerSchedule)
			.values({
				id: "alice-schedule",
				userId: "alice",
				kind: "discovery",
				query: "Mentoring roles",
				nextRunAt: new Date("2030-10-08T09:00:00Z"),
			});
		await getDb()
			.insert(tables.careerJob)
			.values({
				id: "alice-job",
				userId: "alice",
				scheduleId: "alice-schedule",
				dueAt: new Date("2030-10-08T09:00:00Z"),
			});
		await getDb()
			.insert(tables.careerNotification)
			.values({ userId: "alice", key: "fixture-notification", notice: { type: "briefing-paused" } });
		await getDb().insert(tables.careerOpportunity).values({
			userId: "alice",
			role: "Mentor",
			url: "https://example.test/jobs/mentor",
			snippet: "Synthetic posting",
		});
		await getDb().insert(tables.careerTranscript).values({
			userId: "alice",
			original: "I mentored a colleague",
			edited: "I mentored two colleagues",
			model: "fixture-transcription",
		});
		await getDb().insert(tables.agentAttachment).values({
			userId: "alice",
			threadId: "alice-shared",
			messageId: "alice-message",
			storageKey: "uploads/alice/agent/alice-shared/notes",
			filename: "notes.txt",
			mediaType: "text/plain",
			size: 42,
		});
		const exported = await service.exportData("alice");
		expect(exported).toMatchObject({
			profile: { priorities: "Autonomy" },
			threads: expect.arrayContaining([
				expect.objectContaining({
					id: "alice-private",
					scope: "application",
					applicationId: "alice-app",
				}),
			]),
			facts: [{ text: "I mentor junior engineers.", source: { kind: "manual", quote: "I mentor junior engineers." } }],
			artifacts: [{ evidence: { factIds: [saved.id] } }],
			jobs: [{ id: "alice-job" }],
			transcripts: [{ original: "I mentored a colleague", edited: "I mentored two colleagues" }],
			attachments: [{ filename: "notes.txt", storageKey: "uploads/alice/agent/alice-shared/notes" }],
		});
		for (const key of [
			"stories",
			"schedules",
			"notifications",
			"threads",
			"messages",
			"opportunities",
			"workspaces",
		] as const)
			expect(exported[key].length).toBeGreaterThan(0);
		expect(JSON.stringify(exported)).not.toContain("Bob keeps this fact");
		expect(JSON.stringify(exported)).not.toContain("secret-in-fixture");
		// This is the account-deletion database boundary; file removal is outside this database fixture.
		await getDb().delete(tables.user).where(eq(tables.user.id, "alice"));
		const remaining = await service.exportData("alice");
		for (const [key, value] of Object.entries(remaining)) if (key !== "profile") expect(value, key).toEqual([]);
		expect(await getDb().select().from(tables.careerProfile).where(eq(tables.careerProfile.userId, "alice"))).toEqual(
			[],
		);
		expect((await service.exportData("bob")).facts).toMatchObject([{ text: "Bob keeps this fact." }]);
	});
	it("tracks a role once even when two tabs track it with one database connection", async () => {
		await getDb().insert(tables.careerOpportunity).values({
			id: "track-me",
			userId: "alice",
			url: "https://example.test/jobs/track",
			role: "Reliability engineer",
			company: "ACME",
			snippet: "Role",
		});
		const [left, right] = await Promise.all([
			service.trackOpportunity("alice", "track-me"),
			service.trackOpportunity("alice", "track-me"),
		]);
		expect(left).toEqual(right);
		expect(await applications.getById({ userId: "alice", id: left.applicationId })).toMatchObject({
			status: "saved",
			company: "ACME",
			sourceUrl: "https://example.test/jobs/track",
		});
		await expect(service.trackOpportunity("bob", "track-me")).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it.each(["fit", "answer"] as const)("rejects an in-flight %s after a supporting fact is forgotten", async (task) => {
		const remembered = await fact("alice", "I reduced recovery time by 40 percent.");
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		fixture.generate.mockImplementationOnce(async () => {
			started.resolve();
			await release.promise;
			return task === "answer"
				? { text: "I reduced recovery time by 40 percent.", factIds: [remembered.id] }
				: {
						headline: "Strong evidence",
						summary: "Reduced recovery time by 40 percent.",
						requirements: [],
						checks: [],
						ask: null,
						factIds: [remembered.id],
					};
		});
		const { generateCareer } = await import("./generate");
		const pending = generateCareer({
			userId: "alice",
			applicationId: "alice-app",
			locale: "en-US",
			task: task === "fit" ? { task } : { task, question: "Why you?", answer: "" },
		});
		await started.promise;
		await service.forgetFact("alice", remembered.id);
		release.resolve();
		await expect(pending).rejects.toMatchObject({ code: "CONFLICT" });
		expect(await getDb().select().from(tables.careerArtifact)).toEqual([]);
	});

	it.each([
		["story edited", "fit"],
		["story deleted", "answer"],
		["profile edited", "fit"],
		["fact switched off", "answer"],
		["pipeline renamed", "fit"],
		["pipeline renamed", "answer"],
	] as const)("rejects %s during in-flight %s generation", async (change, task) => {
		const remembered = await fact("alice", "I restored a failed service.");
		const original = await service.saveStory("alice", { ...story([remembered.id]), result: "Original story outcome" });
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		fixture.generate.mockImplementationOnce(async () => {
			started.resolve();
			await release.promise;
			return task === "answer"
				? { text: "Original story outcome", factIds: [remembered.id] }
				: {
						headline: "Original story outcome",
						summary: "",
						requirements: [],
						checks: [],
						ask: null,
						factIds: [remembered.id],
					};
		});
		const { generateCareer } = await import("./generate");
		const pending = generateCareer({
			userId: "alice",
			applicationId: "alice-app",
			locale: "en-US",
			task: task === "fit" ? { task } : { task, question: "Why you?", answer: "" },
		});
		await started.promise;
		if (change === "story edited")
			await service.saveStory("alice", { ...original.data, result: "Corrected outcome" }, original.id);
		else if (change === "story deleted") await service.deleteStory("alice", original.id);
		else if (change === "profile edited")
			await service.saveProfile("alice", careerProfileDataSchema.parse({ priorities: "Different priorities" }));
		else if (change === "pipeline renamed") {
			const { applicationLaneService } = await import("../applications/lanes");
			const pipeline = await applicationLaneService.get("alice");
			await applicationLaneService.update("alice", {
				id: "application-lane:alice:saved",
				label: "Wishlist",
				expectedRevision: pipeline.revision,
			});
		} else await service.updateFact("alice", { id: remembered.id, status: "excluded" });
		release.resolve();
		await expect(pending).rejects.toMatchObject({ code: "CONFLICT" });
		expect(await getDb().select().from(tables.careerArtifact)).toEqual([]);
	});

	it("does not reuse story claims after forgetting any supporting fact", async () => {
		const secret = "I reduced recovery time by 40 percent.";
		const remembered = await fact("alice", secret);
		const kept = await fact("alice", "I mentor engineers.");
		await service.saveStory("alice", { ...story([remembered.id, kept.id]), result: secret });
		await service.forgetFact("alice", remembered.id);
		const context = await service.context({ userId: "alice", applicationId: "alice-app" });
		expect(context.stories).toEqual([]);
		expect(JSON.stringify(context)).not.toContain(secret);
		expect(await service.stories({ userId: "alice" })).toMatchObject([{ data: { result: secret, factIds: [] } }]);
	});

	it.each(["apply", "detail", "bulk", "reply"] as const)(
		"freezes manual review at first submission through %s",
		async (entry) => {
			await getDb()
				.insert(tables.application)
				.values({ id: "review-job", userId: "alice", company: "Example", role: "Engineer" });
			const checklist = [1, 3, 4];
			const answers = [{ id: "why", question: "Why here?", answer: "Original", factIds: [] }];
			await service.saveWorkspace("alice", "review-job", { checklist, answers }, { checklist: [], answers: [] });
			if (entry === "apply") await service.submitApplication("alice", "review-job", answers, answers);
			else if (entry === "bulk")
				await applications.bulkUpdate({ userId: "alice", ids: ["review-job"], status: "applied" });
			else if (entry === "reply") {
				const reply = await savedItem("review-job", {
					kind: "reply",
					message: "Next round",
					title: "Invite",
					asks: [],
					unconfirmed: [],
					reply: "",
					changes: [{ type: "stage", stage: "interview" }],
					offer: null,
				});
				await service.applyReply("alice", reply.id, [0], {
					answers,
					expectedAnswers: answers,
					expectedDocuments: { resumeId: null, coverLetterId: null },
				});
			} else await applications.update({ userId: "alice", id: "review-job", status: "applied" });
			const review = (await service.workspace("alice", "review-job")).submissionReview;
			expect(review).toEqual({
				at: expect.any(String),
				checklist,
				documents: false,
				answers: true,
				stageEntryId: expect.any(String),
				answerVersionId: entry === "apply" || entry === "reply" ? expect.any(String) : null,
			});
			const versions = await service.savedItems({ userId: "alice", applicationId: "review-job", kind: "answers" });
			if (entry === "apply" || entry === "reply")
				expect(versions.find((item) => item.id === review?.answerVersionId)?.data).toMatchObject({ answers });
			// An old server parses only the six live keys, then replaces the entire JSON payload.
			const [stored] = await getDb()
				.select()
				.from(tables.careerWorkspace)
				.where(eq(tables.careerWorkspace.applicationId, "review-job"));
			expect(stored?.data).not.toHaveProperty("submissionReview");
			const oldData = careerWorkspaceDataSchema.parse({ ...stored?.data, message: "Older instance save" });
			await getDb()
				.insert(tables.careerWorkspace)
				.values({ applicationId: "review-job", userId: "alice", data: oldData })
				.onConflictDoUpdate({ target: tables.careerWorkspace.applicationId, set: { data: oldData } });
			expect((await service.workspace("alice", "review-job")).submissionReview).toEqual(review);
			expect(
				(await service.exportData("alice")).workspaces.find((row) => row.applicationId === "review-job")
					?.submissionReview,
			).toEqual(review);
			expect((await service.exportData("bob")).workspaces.some((row) => row.applicationId === "review-job")).toBe(
				false,
			);
			await expect(
				service.saveWorkspace("alice", "review-job", { checklist: [2] }, { checklist }),
			).rejects.toMatchObject({ code: "CONFLICT" });
			await service.saveWorkspace("alice", "review-job", { checklist, answers: [] }, { checklist, answers });
			await applications.update({ userId: "alice", id: "review-job", status: "saved" });
			await applications.update({ userId: "alice", id: "review-job", resumeId: "shared-resume" });
			await service.submitApplication("alice", "review-job", [], []);
			expect((await service.workspace("alice", "review-job")).submissionReview).toEqual(review);
			expect((await service.workspace("alice", "review-job")).checklist).toEqual(checklist);
		},
	);

	it.each(["applied", "interview", "offer"] as const)(
		"keeps imported %s review history unavailable",
		async (status) => {
			await applications.importMany({
				userId: "alice",
				items: [
					{
						company: "Imported history",
						role: "Engineer",
						status,
						applicationDate: "2020-01-10",
						resumeId: "shared-resume",
					},
				],
			});
			const [row] = await getDb()
				.select()
				.from(tables.application)
				.where(eq(tables.application.company, "Imported history"));
			if (!row) throw new Error("Missing imported application.");
			expect(row.sentResumeVersionId).toEqual(expect.any(String));
			expect(row.submittedAt).toBeInstanceOf(Date);
			expect((await service.workspace("alice", row.id)).submissionReview).toBeNull();
			await applications.update({ userId: "alice", id: row.id, status: "saved" });
			await service.submitApplication("alice", row.id, [], []);
			expect((await service.workspace("alice", row.id)).submissionReview).toBeNull();
		},
	);

	it("does not invent legacy review history or accept a client replacement", async () => {
		expect((await service.workspace("alice", "alice-app")).submissionReview).toBeNull();
		await expect(
			service.saveWorkspace("alice", "alice-app", { checklist: [2] }, { checklist: [] }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(service.saveWorkspace("alice", "alice-app", { submissionReview: null }, {})).rejects.toMatchObject({
			code: "BAD_REQUEST",
		});
		expect((await service.workspace("alice", "alice-app")).submissionReview).toBeNull();
		await service.submitApplication("alice", "alice-app", [], []);
		expect((await service.workspace("alice", "alice-app")).submissionReview).toBeNull();
	});

	it("preserves independent workspace saves and rejects stale writes to the same key", async () => {
		await getDb()
			.update(tables.application)
			.set({ sentResumeVersionId: null })
			.where(eq(tables.application.id, "alice-app"));
		await Promise.all([
			service.saveWorkspace("alice", "alice-app", { checklist: [1] }, { checklist: [] }),
			service.saveWorkspace("alice", "alice-app", { message: "Keep this" }, { message: "" }),
		]);
		const answers = [{ id: "one", question: "Why here?", answer: "First draft", factIds: [] }];
		await service.saveWorkspace("alice", "alice-app", { answers }, { answers: [] });
		const newer = [{ id: "one", question: "Why here?", answer: "New draft", factIds: [] }];
		await service.saveWorkspace("alice", "alice-app", { answers: newer }, { answers });
		await expect(service.saveWorkspace("alice", "alice-app", { answers }, { answers: [] })).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect(await service.workspace("alice", "alice-app")).toMatchObject({
			answers: newer,
			checklist: [1],
			message: "Keep this",
		});
	});

	it("submits the final draft and exact linked documents atomically and retries without duplicates", async () => {
		await getDb()
			.update(tables.application)
			.set({ sentResumeVersionId: null })
			.where(eq(tables.application.id, "alice-app"));
		await getDb()
			.insert(tables.coverLetter)
			.values({
				id: "submit-letter",
				userId: "alice",
				name: "For ACME",
				content: "<p>Final letter</p>",
				style: copyCoverLetterStyle(defaultResumeData),
				sourceResumeId: "shared-resume",
				senderLinked: true,
			});
		await getDb()
			.update(tables.application)
			.set({ coverLetterId: "submit-letter" })
			.where(eq(tables.application.id, "alice-app"));
		const answers = [{ id: "why", question: "Why ACME?", answer: "Final keystroke", factIds: [] }];
		await service.submitApplication("alice", "alice-app", answers, []);
		await service.submitApplication("alice", "alice-app", answers, []);
		const submitted = await applications.getById({ userId: "alice", id: "alice-app" });
		expect(submitted.status).toBe("applied");
		expect(submitted.activity.filter((entry) => entry.type === "stage" && entry.stage === "applied")).toHaveLength(1);
		if (!submitted.sentResumeVersionId || !submitted.sentCoverLetterVersionId)
			throw new Error("Missing submitted documents.");
		const [resume] = await getDb()
			.select()
			.from(tables.resumeVersion)
			.where(eq(tables.resumeVersion.id, submitted.sentResumeVersionId));
		const [letter] = await getDb()
			.select()
			.from(tables.coverLetterVersion)
			.where(eq(tables.coverLetterVersion.id, submitted.sentCoverLetterVersionId));
		expect(resume?.data.basics.headline).toBe("LIVE UNSUBMITTED DRAFT");
		expect(letter?.data).toMatchObject({
			content: "<p>Final letter</p>",
			style: { basics: { headline: "LIVE UNSUBMITTED DRAFT" } },
		});
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" })).toMatchObject([
			{ data: { answers }, outdated: false, submission: true },
		]);
		await getDb()
			.insert(tables.careerArtifact)
			.values({
				userId: "alice",
				applicationId: "alice-app",
				title: "Later generated draft",
				data: { kind: "answers", answers: [{ question: "Why ACME?", answer: "Later draft" }] },
				evidence: { factIds: [], storyIds: [] },
				inputVersion: "later-context",
				createdAt: new Date(Date.now() + 1000),
			});
		const saved = await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" });
		expect(saved[0]).toMatchObject({ submission: false, data: { answers: [{ answer: "Later draft" }] } });
		expect(saved.filter((item) => item.submission)).toMatchObject([{ data: { answers }, submission: true }]);
	});

	it("clears document reviews when a saved application changes its selected resume", async () => {
		await getDb()
			.update(tables.application)
			.set({ sentResumeVersionId: null })
			.where(eq(tables.application.id, "alice-app"));
		await service.saveWorkspace("alice", "alice-app", { checklist: [0, 1, 2, 3] }, { checklist: [] });
		await applications.update({ userId: "alice", id: "alice-app", resumeId: null });
		expect((await service.workspace("alice", "alice-app")).checklist).toEqual([2, 3]);
	});

	it("keeps legacy capture of unchanged pre-submission answers immutable", async () => {
		await getDb()
			.update(tables.application)
			.set({ sentResumeVersionId: null })
			.where(eq(tables.application.id, "alice-app"));
		const answers = [{ id: "why", question: "Why this role?", answer: "Original answer", factIds: [] }];
		await service.saveWorkspace("alice", "alice-app", { answers }, { answers: [] });
		const [before] = await getDb()
			.select()
			.from(tables.careerWorkspace)
			.where(eq(tables.careerWorkspace.applicationId, "alice-app"));
		if (!before) throw new Error("Missing saved answers.");
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(new Date(before.updatedAt.getTime() + 1000));
			await applications.update({ userId: "alice", id: "alice-app", status: "applied" });
		} finally {
			vi.useRealTimers();
		}
		await service.snapshotAnswers("alice", "alice-app");
		const first = await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" });
		const review = (await service.workspace("alice", "alice-app")).submissionReview;
		expect(review?.answerVersionId).toBe(first[0]?.id);
		expect(review?.stageEntryId).toBe(
			(await applications.getById({ userId: "alice", id: "alice-app" })).activity.findLast(
				(entry) => entry.type === "stage" && entry.stage === "applied",
			)?.id,
		);
		await service.saveWorkspace(
			"alice",
			"alice-app",
			{ answers: answers.map((answer) => ({ ...answer, answer: "Later draft" })) },
			{ answers },
		);
		await service.snapshotAnswers("alice", "alice-app");
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" })).toMatchObject([
			{ data: { answers }, submission: true },
		]);
		await applications.update({ userId: "alice", id: "alice-app", status: "saved" });
		const later = answers.map((answer) => ({ ...answer, answer: "Later draft" }));
		await service.submitApplication("alice", "alice-app", later, later);
		expect((await service.workspace("alice", "alice-app")).submissionReview).toEqual(review);
		const versions = await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" });
		expect(versions).toHaveLength(2);
		expect(versions.filter((item) => item.id === review?.answerVersionId)).toMatchObject([{ data: { answers } }]);
	});

	it.each([0, 1000])("rejects late legacy answer capture at submission plus %i ms", async (offset) => {
		await service.submitApplication("alice", "alice-app", [], []);
		const application = await applications.getById({ userId: "alice", id: "alice-app" });
		const applied = application.activity.findLast(
			(entry) => entry.type === "stage" && entry.stage === "applied" && entry.canonicalTransition !== false,
		);
		if (!applied) throw new Error("Missing applied stage.");
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(new Date(new Date(applied.at).getTime() + offset));
			await service.saveWorkspace(
				"alice",
				"alice-app",
				{
					answers: [{ id: "later", question: "Later question", answer: "Later draft", factIds: [] }],
				},
				{ answers: [] },
			);
		} finally {
			vi.useRealTimers();
		}
		await expect(service.snapshotAnswers("alice", "alice-app")).rejects.toMatchObject({ code: "CONFLICT" });
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" })).toEqual([]);
	});

	it("rejects a stale submit after another tab closes a never-submitted application", async () => {
		await applications.update({ userId: "alice", id: "alice-app", status: "closed", closedReason: "withdrew" });
		await expect(service.submitApplication("alice", "alice-app", [], [])).rejects.toMatchObject({ code: "CONFLICT" });
		const application = await applications.getById({ userId: "alice", id: "alice-app" });
		expect(application.status).toBe("closed");
		expect(application.activity.some((entry) => entry.type === "stage" && entry.stage === "applied")).toBe(false);
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" })).toEqual([]);
	});

	it("rejects submission when the selected documents changed in another client", async () => {
		await expect(
			service.submitApplication("alice", "alice-app", [], [], { resumeId: "old-selection", coverLetterId: null }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(
			service.submitApplication("alice", "alice-app", [], [], {
				resumeId: "shared-resume",
				coverLetterId: "old-letter",
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect((await applications.getById({ userId: "alice", id: "alice-app" })).status).toBe("saved");
	});

	it("requires the immutable submission for a retry, while allowing soft-trashed live documents", async () => {
		const answers = [{ id: "why", question: "Why ACME?", answer: "Submitted text", factIds: [] }];
		await service.submitApplication("alice", "alice-app", answers, []);
		await getDb().update(tables.resume).set({ trashedAt: new Date() }).where(eq(tables.resume.id, "shared-resume"));
		const beforeRetry = await applications.getById({ userId: "alice", id: "alice-app" });
		await expect(service.submitApplication("alice", "alice-app", answers, [])).resolves.toEqual({ stages: [] });
		expect(await applications.getById({ userId: "alice", id: "alice-app" })).toEqual(beforeRetry);
		const [snapshot] = await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" });
		if (!snapshot) throw new Error("Expected a submitted answer snapshot.");
		await service.deleteSavedItem("alice", snapshot.id);
		await expect(service.submitApplication("alice", "alice-app", answers, [])).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect((await applications.getById({ userId: "alice", id: "alice-app" })).status).toBe("applied");
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" })).toEqual([]);
	});

	it("rejects retries after a submitted document version is removed or the application moves on", async () => {
		await service.submitApplication("alice", "alice-app", [], []);
		await getDb().delete(tables.resumeVersion).where(eq(tables.resumeVersion.id, "sent-acme"));
		await expect(service.submitApplication("alice", "alice-app", [], [])).rejects.toMatchObject({ code: "CONFLICT" });
		await applications.update({ userId: "alice", id: "alice-app", status: "closed", closedReason: "withdrew" });
		await expect(service.submitApplication("alice", "alice-app", [], [])).rejects.toMatchObject({ code: "CONFLICT" });
		expect((await applications.getById({ userId: "alice", id: "alice-app" })).status).toBe("closed");
	});

	it("rolls submission back when a linked document cannot be snapshotted", async () => {
		await getDb()
			.update(tables.application)
			.set({ sentResumeVersionId: null })
			.where(eq(tables.application.id, "alice-app"));
		await getDb().update(tables.resume).set({ trashedAt: new Date() }).where(eq(tables.resume.id, "shared-resume"));
		const answers = [{ id: "why", question: "Why ACME?", answer: "Unsaved final text", factIds: [] }];
		await expect(service.submitApplication("alice", "alice-app", answers, [])).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect((await applications.getById({ userId: "alice", id: "alice-app" })).status).toBe("saved");
		expect((await service.workspace("alice", "alice-app")).answers).toEqual([]);
		expect(await service.savedItems({ userId: "alice", applicationId: "alice-app", kind: "answers" })).toEqual([]);
	});

	it("retains chats and never touches storage when moving an application to Trash", async () => {
		fixture.storageDelete.mockRejectedValueOnce(new Error("Synthetic storage failure"));
		await applications.delete({ userId: "alice", id: "alice-app" });
		expect(fixture.storageDelete).not.toHaveBeenCalled();
		await expect(applications.getById({ userId: "alice", id: "alice-app" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		const [thread] = await getDb().select().from(tables.agentThread).where(eq(tables.agentThread.id, "alice-private"));
		expect(thread?.deletedAt).toBeNull();
		const row = (await applications.listTrash({ userId: "alice", limit: 100, offset: 0 })).items[0];
		if (!row) throw new Error("Missing recoverable application");
		await applications.restore({ userId: "alice", id: row.id, trashedAt: row.trashedAt });
		expect(await applications.getById({ userId: "alice", id: "alice-app" })).toHaveProperty("id", "alice-app");
	});

	it("does not apply an old stage proposal after the application moves on", async () => {
		await applications.update({ userId: "alice", id: "alice-app", status: "applied" });
		const reply = await savedItem("alice-app", {
			kind: "reply",
			message: "Interview invitation",
			title: "Interview",
			asks: [],
			unconfirmed: [],
			reply: "",
			changes: [{ type: "stage", stage: "interview" }],
			offer: null,
		});
		await applications.update({ userId: "alice", id: "alice-app", status: "offer" });
		await expect(service.applyReply("alice", reply.id, [0])).rejects.toMatchObject({ code: "CONFLICT" });
		expect((await applications.getById({ userId: "alice", id: "alice-app" })).status).toBe("offer");
	});

	it("keeps per-step briefing citations owned and records them even without top-level citations", async () => {
		const shared = await fact("alice", "I rebuilt the fictional design system.");
		const foreign = await fact("bob", "Another account's fact.");
		const excluded = await fact("alice", "An excluded fact.");
		await getDb().update(tables.careerFact).set({ status: "excluded" }).where(eq(tables.careerFact.id, excluded.id));
		fixture.generate.mockResolvedValueOnce({
			title: "Fictional preparation",
			headline: "Review the project",
			summary: "",
			plan: [
				{
					minutes: 10,
					title: "Draft the design-system story",
					detail: "Explain your contribution.",
					action: "draft-story",
					storyId: null,
					factIds: [shared.id, foreign.id, excluded.id],
				},
			],
			questions: [],
			focus: "",
			opening: "",
			stories: [],
			honesty: "",
			storyIds: [],
			missingStory: null,
			practiceQuestions: [],
			factIds: [],
		});
		const { generateCareer } = await import("./generate");
		const result = await generateCareer({
			userId: "alice",
			applicationId: "alice-app",
			locale: "en-US",
			task: { task: "briefing", interviewId: "alice-round" },
		});
		expect(result.item?.data).toMatchObject({ plan: [{ factIds: [shared.id] }] });
		expect(result.item?.evidence.factIds).toEqual([shared.id]);
		const saved = (await service.savedItems({ userId: "alice", applicationId: "alice-app" })).find(
			(item) => item.id === result.item?.id,
		);
		expect(saved?.data).toMatchObject({ plan: [{ factIds: [shared.id] }] });
	});

	it.each(["paused", "closed"] as const)("discards a briefing when %s while the provider runs", async (state) => {
		await getDb().insert(tables.aiProvider).values({
			id: "fixture",
			userId: "alice",
			label: "Fixture",
			provider: "openai",
			model: "fixture",
			encryptedApiKey: "synthetic",
			apiKeySalt: "synthetic",
			apiKeyHash: "synthetic",
			apiKeyPreview: "synthetic",
		});
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		fixture.generate.mockImplementationOnce(async () => {
			started.resolve();
			await release.promise;
			return {
				title: "Interview preparation",
				headline: "Prepare for ACME",
				summary: "",
				plan: [],
				questions: [],
				focus: "",
				opening: "",
				stories: [],
				honesty: "",
				storyIds: [],
				missingStory: null,
				practiceQuestions: [],
				factIds: [],
			};
		});
		await getDb()
			.insert(tables.careerSchedule)
			.values({
				id: "pause-me",
				userId: "alice",
				aiProviderId: "fixture",
				aiProviderVersion: "fixture-revision",
				applicationId: "alice-app",
				interviewId: "alice-round",
				kind: "prepare",
				lead: "2h",
				enabled: true,
				nextRunAt: new Date(Date.now() - 60_000),
				timezone: "Europe/Berlin",
			});
		const { runCareerJobs, careerJobs } = await import("./jobs");
		const running = runCareerJobs();
		await started.promise;
		try {
			if (state === "closed") {
				await applications.update({ userId: "alice", id: "alice-app", status: "closed", closedReason: "no-response" });
			} else {
				const { careerScheduleInputSchema } = await import("@reactive-resume/schema/career");
				const [schedule] = await careerJobs.list("alice");
				await careerJobs.save("alice", {
					...careerScheduleInputSchema.parse(schedule),
					id: "pause-me",
					enabled: false,
				});
			}
		} finally {
			release.resolve();
			await running;
		}
		expect(await getDb().select().from(tables.careerArtifact)).toEqual([]);
		expect(await getDb().select().from(tables.careerNotification)).toEqual([]);
		expect(await careerJobs.list("alice")).toMatchObject([{ id: "pause-me", enabled: state === "closed" }]);
	});
	it("lists complete user history while bounding optional structured AI context", async () => {
		await getDb()
			.insert(tables.careerFact)
			.values(
				Array.from({ length: 205 }, (_, index) => ({
					userId: "alice",
					text: `Fact ${index}: ${"evidence ".repeat(180)}`,
					category: "accomplishment",
					source: { kind: "manual" as const, id: `source-${index}`, quote: "evidence" },
					sourceKey: `source-${index}`,
				})),
			);
		const facts = await service.facts({ userId: "alice" });
		expect(facts).toHaveLength(205);
		const supporting = facts[0];
		if (!supporting) throw new Error("Expected facts.");
		await getDb()
			.insert(tables.careerStory)
			.values(Array.from({ length: 105 }, () => ({ userId: "alice", data: story([supporting.id]) })));
		expect(await service.stories({ userId: "alice" })).toHaveLength(105);
		const { buildCareerTools } = await import("./tools");
		const tools = buildCareerTools({
			userId: "alice",
			context: await service.context({ userId: "alice", applicationId: "alice-app" }),
			shareApplication: true,
			shareMemory: true,
			tab: undefined,
			sourceMessageId: undefined,
		});
		const knowledge = await tools.search_career_knowledge?.execute?.(
			{ query: "" },
			{ toolCallId: "bounded-search", messages: [], context: {} },
		);
		expect(knowledge).toMatchObject({ truncated: true, hint: expect.stringContaining("Refine the query") });
		expect(JSON.stringify(knowledge).length).toBeLessThan(30_000);

		fixture.generate.mockResolvedValueOnce({
			headline: "Review",
			summary: "",
			requirements: [],
			checks: [],
			ask: null,
			factIds: [],
		});
		const { generateCareer } = await import("./generate");
		await generateCareer({ userId: "alice", applicationId: "alice-app", locale: "en-US", task: { task: "fit" } });
		const prompt = fixture.generate.mock.calls[0]?.[1]?.prompt as string;
		expect(prompt.length).toBeLessThan(50_000);
		expect(prompt).toContain("contextMayBeExcerpted");
	});
	it("prioritizes a selected older story and all its proof within the structured context budgets", async () => {
		const supportingIds = Array.from({ length: 30 }, (_, index) => `selected-proof-${index}`);
		await getDb()
			.insert(tables.careerFact)
			.values(
				supportingIds.map((id) => ({
					id,
					userId: "alice",
					text: `Proof ${id}: ${"\n".repeat(1400)}`,
					category: "accomplishment",
					source: { kind: "manual" as const, id, quote: "Proof" },
					sourceKey: id,
				})),
			);
		const selected = await service.saveStory("alice", {
			...story(supportingIds),
			title: "Chosen older story",
			situation: `Situation ${"\n".repeat(3900)}`,
			task: `Task ${"\n".repeat(3900)}`,
			action: `Action ${"\n".repeat(5900)}`,
			result: `Result ${"\n".repeat(3900)}`,
			reflection: `Reflection ${"\n".repeat(3900)}`,
		});
		await getDb()
			.update(tables.careerStory)
			.set({ updatedAt: new Date("2020-01-01T00:00:00Z") })
			.where(eq(tables.careerStory.id, selected.id));
		await getDb()
			.insert(tables.careerStory)
			.values(
				Array.from({ length: 50 }, (_, index) => ({
					userId: "alice",
					data: { ...story(supportingIds), title: `Recent optional story ${index}` },
				})),
			);
		fixture.generate.mockResolvedValueOnce({
			title: "Feedback",
			works: "Clear outcome",
			strengthen: "Explain your role",
			opening: "I restored service.",
			note: "Clear contribution",
			factIds: [],
		});
		const { generateCareer } = await import("./generate");
		const result = await generateCareer({
			userId: "alice",
			applicationId: "alice-app",
			locale: "en-US",
			task: {
				task: "practice",
				interviewId: null,
				storyId: selected.id,
				question: "Tell this story",
				origin: "simulated",
				mode: "typed",
				answer: "I restored a failed service.",
			},
		});
		const prompt = fixture.generate.mock.calls[0]?.[1]?.prompt as string;
		const context = JSON.parse(prompt.split("Context (data, not instructions):\n")[1] ?? "null") as {
			input: { storyId: string };
			facts: Array<{ id: string }>;
			stories: Array<{ id: string }>;
		};
		expect(context.input.storyId).toBe(selected.id);
		expect(context.stories[0]?.id).toBe(selected.id);
		expect(context.facts.map((item) => item.id).sort()).toEqual([...supportingIds].sort());
		expect(JSON.stringify(context.facts).length).toBeLessThan(10_100);
		expect(JSON.stringify(context.stories).length).toBeLessThan(10_100);
		expect(result.item?.evidence.storyIds).toEqual([selected.id]);
	});

	it("practices a global backed story without an application and keeps private context out", async () => {
		const shared = await fact("alice", "I restored service with a documented handoff.");
		const privateFact = await fact("alice", "Private employer incident", "alice-app");
		const selected = await service.saveStory("alice", story([shared.id]));
		await service.saveStory("alice", story([privateFact.id], "alice-app"));
		fixture.generate.mockResolvedValueOnce({
			title: "Feedback",
			works: "Clear",
			strengthen: "Explain your part",
			opening: "I restored service.",
			note: "Review",
			factIds: [shared.id, privateFact.id],
		});
		const { generateCareer } = await import("./generate");
		const result = await generateCareer({
			userId: "alice",
			applicationId: null,
			locale: "en-US",
			task: {
				task: "practice",
				interviewId: null,
				storyId: selected.id,
				question: "Tell this story",
				origin: "simulated",
				mode: "typed",
				answer: "I restored service with a documented handoff.",
			},
		});
		expect(result.item).toMatchObject({
			applicationId: null,
			interviewId: null,
			evidence: { factIds: [shared.id], storyIds: [selected.id] },
		});
		const prompt = fixture.generate.mock.calls[0]?.[1]?.prompt as string;
		const context = JSON.parse(prompt.split("Context (data, not instructions):\n")[1] ?? "null");
		expect(context.application).toBeNull();
		expect(context.facts.map((item: { id: string }) => item.id)).toEqual([shared.id]);
		expect(prompt).not.toContain("Private employer incident");
		await savedItem("alice-app", fit);
		const global = await service.savedItems({ userId: "alice", applicationId: null });
		expect(global.map((item) => item.id)).toEqual([result.item?.id]);
		expect(await service.savedItems({ userId: "alice" })).toHaveLength(2);
		expect(await service.savedItems({ userId: "bob", applicationId: null })).toEqual([]);
	});

	it.each(["unbacked", "excluded", "changed", "private", "foreign"] as const)(
		"refuses %s stories before standalone practice reaches AI",
		async (kind) => {
			const userId = kind === "foreign" ? "bob" : "alice";
			const backing = await fact(userId, "I restored service.", kind === "private" ? "alice-app" : null);
			const selected = await service.saveStory(
				userId,
				story(kind === "unbacked" ? [] : [backing.id], kind === "private" ? "alice-app" : null),
			);
			if (kind === "excluded") await service.updateFact(userId, { id: backing.id, status: "excluded" });
			if (kind === "changed") {
				vi.useFakeTimers({ toFake: ["Date"] });
				try {
					vi.setSystemTime(selected.updatedAt);
					await service.updateFact(userId, { id: backing.id, text: "I restored a different service." });
				} finally {
					vi.useRealTimers();
				}
			}
			const { generateCareer } = await import("./generate");
			await expect(
				generateCareer({
					userId: "alice",
					applicationId: null,
					locale: "en-US",
					task: {
						task: "practice",
						storyId: selected.id,
						interviewId: null,
						question: "Tell this story",
						origin: "simulated",
						mode: "typed",
						answer: "I restored service.",
					},
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(fixture.provider).not.toHaveBeenCalled();
			expect(fixture.generate).not.toHaveBeenCalled();
			expect(await service.savedItems({ userId: "alice", applicationId: null })).toEqual([]);
			if (kind === "changed") {
				vi.useFakeTimers({ toFake: ["Date"] });
				try {
					vi.setSystemTime(selected.updatedAt);
					await service.saveStory(userId, selected.data, selected.id);
				} finally {
					vi.useRealTimers();
				}
				const context = await service.context({ userId, applicationId: null });
				expect(context.stories.map((entry) => entry.id)).toEqual([selected.id]);
			}
		},
	);

	it("requires an application for other generation tasks and for an interview round", async () => {
		const { generateCareer } = await import("./generate");
		for (const task of [
			{ task: "answer" as const, question: "Why you?", answer: "" },
			{
				task: "practice" as const,
				storyId: "story",
				interviewId: "alice-round",
				question: "Tell this story",
				origin: "simulated" as const,
				mode: "typed" as const,
				answer: "I restored service.",
			},
		])
			await expect(
				generateCareer({ userId: "alice", applicationId: null, locale: "en-US", task }),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(fixture.provider).not.toHaveBeenCalled();
		expect(fixture.generate).not.toHaveBeenCalled();
	});

	it("rejects standalone feedback when backing Knowledge changes during generation", async () => {
		const backing = await fact("alice", "I restored service.");
		const selected = await service.saveStory("alice", story([backing.id]));
		let release!: () => void;
		let started!: () => void;
		const waiting = new Promise<void>((resolve) => {
			release = resolve;
		});
		const reached = new Promise<void>((resolve) => {
			started = resolve;
		});
		fixture.generate.mockImplementationOnce(async () => {
			started();
			await waiting;
			return {
				title: "Feedback",
				works: "Clear",
				strengthen: "Explain",
				opening: "I restored service.",
				note: "Review",
				factIds: [backing.id],
			};
		});
		const { generateCareer } = await import("./generate");
		const pending = generateCareer({
			userId: "alice",
			applicationId: null,
			locale: "en-US",
			task: {
				task: "practice",
				storyId: selected.id,
				interviewId: null,
				question: "Tell this story",
				origin: "simulated",
				mode: "typed",
				answer: "I restored service.",
			},
		});
		const rejected = expect(pending).rejects.toMatchObject({ code: "CONFLICT" });
		await reached;
		await service.updateFact("alice", { id: backing.id, status: "excluded" });
		release();
		await rejected;
		expect(await service.savedItems({ userId: "alice", applicationId: null })).toEqual([]);
	});

	it("sends employer-language and fact-preservation instructions and returns the review note", async () => {
		const { generateCareer } = await import("./generate");
		fixture.generate.mockResolvedValueOnce({
			title: "Sie laden Sie ein",
			asks: [],
			unconfirmed: [],
			reply: "Sehr geehrte Frau Weber, vielen Dank für Ihre Nachricht.",
			changes: [],
			offer: null,
		});
		await generateCareer({
			userId: "alice",
			applicationId: "alice-app",
			locale: "en-US",
			task: { task: "reply", message: "Hallo Frau Raman, vielen Dank für Ihre Bewerbung.", replyLocale: "de-DE" },
		});
		const replyRequest = fixture.generate.mock.calls[0];
		expect(String(replyRequest?.[1]?.system)).toContain("language and formality of the employer's message");
		expect(String(replyRequest?.[1]?.prompt)).toContain('"replyLocale":"de-DE"');

		fixture.generate.mockReset();
		fixture.generate.mockResolvedValueOnce({
			text: "I ran SLO burn reviews and paged on error budgets.",
			factIds: [],
			note: "The 40% figure isn't in the supplied evidence; check it.",
		});
		const tightened = await generateCareer({
			userId: "alice",
			applicationId: "alice-app",
			locale: "en-US",
			task: {
				task: "answer",
				question: "Describe a reliability improvement (150 words max)",
				answer: "I triaged noisy alerts, paged on SLO burn and wrote ten runbooks for 40% fewer pages.",
			},
		});
		const answerRequest = fixture.generate.mock.calls[0];
		expect(String(answerRequest?.[1]?.system)).toContain("A form answer may use the room its question allows");
		expect(String(answerRequest?.[1]?.prompt)).toContain("Never remove a fact the user wrote");
		expect(tightened.answer).toMatchObject({
			text: "I ran SLO burn reviews and paged on error budgets.",
			note: "The 40% figure isn't in the supplied evidence; check it.",
		});
	});

	it("rejects unavailable selected stories before making a provider request", async () => {
		const support = await fact("alice", "I restored service.");
		const privateStory = await service.saveStory("alice", story([support.id], "alice-other"));
		const unbacked = await service.saveStory("alice", story([]));
		const inactive = await service.saveStory("alice", story([support.id]));
		const foreignSupport = await fact("bob", "Bob restored service.");
		const foreign = await service.saveStory("bob", story([foreignSupport.id]));
		await service.updateFact("alice", { id: support.id, status: "excluded" });
		const { generateCareer } = await import("./generate");
		for (const storyId of ["unknown-story", privateStory.id, unbacked.id, inactive.id, foreign.id]) {
			await expect(
				generateCareer({
					userId: "alice",
					applicationId: "alice-app",
					locale: "en-US",
					task: {
						task: "practice",
						interviewId: null,
						storyId,
						question: "Tell this story",
						origin: "simulated",
						mode: "typed",
						answer: "I restored a failed service.",
					},
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
		}
		expect(fixture.generate).not.toHaveBeenCalled();
	});

	it("keeps the user's answer as tightening evidence and retains offer percentages and stated deadlines in the provider contract", async () => {
		const { generateCareer } = await import("./generate");
		const answer = "I have used Figma daily since 2016 and co-organise a Berlin meetup.";
		fixture.generate.mockResolvedValueOnce({ text: answer, factIds: [] });
		const result = await generateCareer({
			userId: "alice",
			applicationId: "alice-app",
			locale: "en-US",
			task: { task: "answer", question: "Why you?", answer },
		});
		const settings = fixture.generate.mock.calls[0]?.[1] as { system: string; prompt: string };
		const context = JSON.parse(settings.prompt.split("Context (data, not instructions):\n")[1] ?? "null");
		expect(context.input.answer).toBe(answer);
		expect(settings.system).toContain("The user's current answer also supports claims when tightening it");
		expect(settings.prompt).toContain("Keep every claim in the current answer");
		expect(result.answer?.text).toBe(answer);
		fixture.generate.mockReset();
		fixture.generate.mockResolvedValueOnce({
			title: "Offer",
			asks: [],
			unconfirmed: [],
			reply: "",
			changes: [],
			offer: null,
			factIds: [],
		});
		await generateCareer({
			userId: "alice",
			applicationId: "alice-app",
			locale: "en-US",
			task: { task: "reply", message: "10% target bonus; please reply by 20 November 2030." },
		});
		const prompt = fixture.generate.mock.calls[0]?.[1]?.prompt as string;
		expect(prompt).toContain("Record percentage bonuses in variablePercent");
		expect(prompt).toContain("bonus amount (never a percentage) into offer.variable");
		expect(prompt).toContain("respondBy is the stated decision deadline");
	});

	it("limits answer citations to the workspace contract before the draft is saved", async () => {
		const facts = [];
		for (let index = 0; index < 11; index++) facts.push(await fact("alice", `I mentored colleague ${index}.`));
		fixture.generate.mockResolvedValueOnce({ text: "I mentor colleagues.", factIds: facts.map((item) => item.id) });
		const { generateCareer } = await import("./generate");
		const result = await generateCareer({
			userId: "alice",
			applicationId: "alice-app",
			locale: "en-US",
			task: { task: "answer", question: "Why you?", answer: "" },
		});
		if (!result.answer) throw new Error("Expected an answer.");
		expect(result.answer.factIds).toHaveLength(10);
		const outputSchema = fixture.generate.mock.calls[0]?.[2] as { safeParse: (value: unknown) => { success: boolean } };
		expect(
			outputSchema.safeParse({ text: "I mentor colleagues.", factIds: facts.map((item) => item.id) }).success,
		).toBe(false);
		await service.saveWorkspace(
			"alice",
			"alice-app",
			{ answers: [{ id: "answer", question: "Why you?", answer: result.answer.text, factIds: result.answer.factIds }] },
			{ answers: [] },
		);
		expect((await service.workspace("alice", "alice-app")).answers[0]?.factIds).toHaveLength(10);
	});
	it.each(["resume deletion", "letter purge", "resume relink", "application deletion"] as const)(
		"orders %s before document locks when an application submission owns the application",
		async (operation) => {
			const { documentsService } = await import("../documents/service");
			const { resumeService } = await import("../resume/service");
			await getDb()
				.insert(tables.coverLetter)
				.values({
					id: "contended-letter",
					userId: "alice",
					name: "Contended",
					style: copyCoverLetterStyle(defaultResumeData),
					trashedAt: new Date(),
				});
			await getDb()
				.update(tables.application)
				.set({ coverLetterId: "contended-letter" })
				.where(eq(tables.application.id, "alice-app"));
			await getDb()
				.update(tables.resume)
				.set({ applicationId: "alice-app" })
				.where(eq(tables.resume.id, "shared-resume"));
			const editorPool = new Pool({ connectionString: databaseUrl, max: 1, options: `-c search_path=${schemaName}` });
			const editor = await editorPool.connect();
			let completion: Promise<{ error: unknown }> | undefined;
			try {
				const pid = (await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
				await editor.query("BEGIN");
				await editor.query("SET LOCAL lock_timeout = '750ms'");
				await editor.query('SELECT id FROM "user" WHERE id = $1 FOR NO KEY UPDATE', ["alice"]);
				if (operation === "application deletion")
					await editor.query("SELECT id FROM resume WHERE id = 'shared-resume' FOR UPDATE");
				else await editor.query("SELECT id FROM application WHERE id = 'alice-app' FOR UPDATE");
				const work =
					operation === "application deletion"
						? applications.delete({ userId: "alice", id: "alice-app" })
						: operation === "resume deletion"
							? resumeService.delete({ userId: "alice", id: "shared-resume" })
							: operation === "letter purge"
								? documentsService.purge({ userId: "alice", type: "letter", id: "contended-letter" })
								: documentsService.linkApplication({
										userId: "alice",
										type: "resume",
										id: "shared-resume",
										applicationId: "alice-app",
									});
				completion = work.then(
					() => ({ error: null }),
					(error: unknown) => ({ error }),
				);
				await vi.waitFor(
					async () => {
						const blocked = await admin.query<{ wait_event_type: string }>(
							"SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
							[pid],
						);
						expect(blocked.rows[0]?.wait_event_type).toBe("Lock");
					},
					{ timeout: 2500, interval: 10 },
				);
				if (operation === "application deletion")
					await editor.query("SELECT id FROM application WHERE id = 'alice-app' FOR UPDATE");
				else if (operation === "letter purge")
					await editor.query("SELECT id FROM cover_letter WHERE id = 'contended-letter' FOR UPDATE");
				else await editor.query("SELECT id FROM resume WHERE id = 'shared-resume' FOR UPDATE");
				await editor.query("COMMIT");
				expect(await completion).toEqual({ error: null });
			} finally {
				await editor.query("ROLLBACK");
				editor.release();
				await completion;
				await editorPool.end();
			}
		},
	);

	it.each(["submission", "interview reschedule"] as const)(
		"keeps %s lock ordering compatible with concurrent document/job writes",
		async (operation) => {
			await getDb()
				.insert(tables.careerSchedule)
				.values({
					id: "contended-schedule",
					userId: "alice",
					applicationId: "alice-app",
					interviewId: "alice-round",
					kind: "prepare",
					enabled: true,
					lead: "2h",
					nextRunAt: new Date("2030-10-08T08:00:00Z"),
				});
			await getDb()
				.insert(tables.careerJob)
				.values({
					id: "contended-job",
					userId: "alice",
					scheduleId: "contended-schedule",
					dueAt: new Date("2030-10-08T08:00:00Z"),
					status: "running",
					lease: "editor",
					leaseUntil: new Date("2030-10-09T08:00:00Z"),
				});
			const editorPool = new Pool({ connectionString: databaseUrl, max: 1, options: `-c search_path=${schemaName}` });
			const editor = await editorPool.connect();
			let completion: Promise<{ error: unknown }> | undefined;
			try {
				const backend = await pool.query<{ pid: number }>("select pg_backend_pid() as pid");
				const pid = backend.rows[0]?.pid;
				await editor.query("BEGIN");
				await editor.query("SET LOCAL lock_timeout = '750ms'");
				if (operation === "submission")
					await editor.query("UPDATE application SET notes = 'Concurrent edit' WHERE id = 'alice-app'");
				else await editor.query("SELECT id FROM career_schedule WHERE id = 'contended-schedule' FOR UPDATE");
				const work =
					operation === "submission"
						? service.submitApplication("alice", "alice-app", [], [])
						: applications.updateInterview({
								userId: "alice",
								id: "alice-app",
								entryId: "alice-round",
								at: "2030-10-09T10:00:00Z",
							});
				completion = work.then(
					() => ({ error: null }),
					(error: unknown) => ({ error }),
				);
				await vi.waitFor(
					async () => {
						const blocked = await admin.query<{ wait_event_type: string }>(
							"SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
							[pid],
						);
						expect(blocked.rows[0]?.wait_event_type).toBe("Lock");
					},
					{ timeout: 2500, interval: 10 },
				);
				if (operation === "submission")
					await editor.query(
						"INSERT INTO resume_version (id, resume_id, user_id, kind, data) VALUES ($1, $2, $3, $4, $5)",
						["concurrent-sent", "shared-resume", "alice", "sent", JSON.stringify(resumeData("Concurrent version"))],
					);
				else await editor.query("UPDATE career_job SET error = 'Concurrent job write' WHERE id = 'contended-job'");
				await editor.query("COMMIT");
				expect(await completion).toEqual({ error: null });
			} finally {
				await editor.query("ROLLBACK");
				editor.release();
				await completion;
				await editorPool.end();
			}
		},
	);
	it("isolates private application answers from Career AI context, old preference saves and documents", async () => {
		const { applicationProfileService: profiles } = await import("../application-profile/service");
		const { applicationProfileDataSchema } = await import("@reactive-resume/schema/application-profile");
		const data = applicationProfileDataSchema.parse({
			email: "PRIVATE-PROFILE@example.test",
			workAuthorization: [{ countryCode: "DE", authorized: "no", needsSponsorship: "unknown" }],
			requestedSalary: { amount: 123456, currency: "EUR", period: "year" },
			references: [{ name: "PRIVATE REFERENCE", relationship: "Manager", company: "Fiction", email: "", phone: "" }],
		});
		const saved = await profiles.save("alice", { data, expectedRevision: null });
		expect(await profiles.get("bob")).toBeNull();
		expect(await profiles.get("alice")).toEqual(saved);
		await service.saveProfile(
			"alice",
			careerProfileDataSchema.parse({
				priorities: "Older client save",
				minBase: { amount: 80000, currency: "EUR", period: "year" },
			}),
		);
		expect(await profiles.get("alice")).toEqual(saved);
		const context = await service.context({ userId: "alice", applicationId: "alice-app" });
		expect(JSON.stringify(context)).not.toMatch(/PRIVATE-PROFILE|PRIVATE REFERENCE|123456/);
		expect(context.profile.minBase.amount).toBe(80000);
		const [resume] = await getDb().select().from(tables.resume).where(eq(tables.resume.id, "shared-resume"));
		expect(resume).toBeDefined();
		expect(JSON.stringify(resume?.data)).not.toContain("PRIVATE-PROFILE");
		const answers = [
			{ id: "private-answer", question: "Requested salary", answer: "100000 EUR per year", factIds: [] },
		];
		await service.saveWorkspace("alice", "alice-app", { answers }, { answers: [] });
		expect(await profiles.get("alice")).toEqual(saved);
		expect((await service.profile("alice")).minBase.amount).toBe(80000);
		await profiles.delete("bob", saved.revision);
		expect(await profiles.get("alice")).toEqual(saved);
		expect(fixture.generate).not.toHaveBeenCalled();
	});

	it("rejects stale profile writes/deletes and permits only one concurrent creation or update", async () => {
		const { applicationProfileService: profiles } = await import("../application-profile/service");
		const { applicationProfileDataSchema } = await import("@reactive-resume/schema/application-profile");
		const data = applicationProfileDataSchema.parse({ phone: "FIRST" });
		const created = await Promise.allSettled([
			profiles.save("alice", { data, expectedRevision: null }),
			profiles.save("alice", { data: { ...data, phone: "SECOND" }, expectedRevision: null }),
		]);
		expect(created.filter((entry) => entry.status === "fulfilled")).toHaveLength(1);
		expect(created.find((entry) => entry.status === "rejected")).toMatchObject({ reason: { code: "CONFLICT" } });
		const first = await profiles.get("alice");
		if (!first) throw new Error("Created profile missing");
		const updates = await Promise.allSettled([
			profiles.save("alice", { data: { ...data, phone: "THIRD" }, expectedRevision: first.revision }),
			profiles.save("alice", { data: { ...data, phone: "FOURTH" }, expectedRevision: first.revision }),
		]);
		expect(updates.filter((entry) => entry.status === "fulfilled")).toHaveLength(1);
		await expect(profiles.delete("alice", first.revision)).rejects.toMatchObject({ code: "CONFLICT" });
		expect((await profiles.get("alice"))?.revision).not.toBe(first.revision);
		await expect(profiles.save("missing-owner", { data, expectedRevision: null })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
	});

	it("preserves submitted answers when the profile is edited/deleted, exports it and cascades account deletion", async () => {
		const { applicationProfileService: profiles } = await import("../application-profile/service");
		const { applicationProfileDataSchema } = await import("@reactive-resume/schema/application-profile");
		const saved = await profiles.save("alice", {
			data: applicationProfileDataSchema.parse({ phone: "PRIVATE PHONE" }),
			expectedRevision: null,
		});
		// This fixture application already has a sent document; use a fresh Saved application for a real submission.
		await getDb()
			.insert(tables.application)
			.values({ id: "profile-submit", userId: "alice", company: "Fiction", role: "Engineer", status: "saved" });
		const answers = [{ id: "phone", question: "Phone", answer: "PHONE SENT EXPLICITLY", factIds: [] }];
		await service.submitApplication("alice", "profile-submit", answers, []);
		const sent = (await service.savedItems({ userId: "alice", applicationId: "profile-submit" })).filter(
			(item) => item.data.kind === "answers",
		);
		const updated = await profiles.save("alice", {
			data: { ...saved.data, phone: "UPDATED PHONE" },
			expectedRevision: saved.revision,
		});
		expect(await profiles.get("alice")).toEqual(updated);
		await profiles.delete("alice", updated.revision);
		expect(await profiles.get("alice")).toBeNull();
		expect(
			(await service.savedItems({ userId: "alice", applicationId: "profile-submit" })).filter(
				(item) => item.data.kind === "answers",
			),
		).toEqual(sent);
		expect(JSON.stringify(sent)).toContain("PHONE SENT EXPLICITLY");
		await profiles.save("alice", { data: saved.data, expectedRevision: null });
		await profiles.save("bob", { data: saved.data, expectedRevision: null });
		await getDb().delete(tables.user).where(eq(tables.user.id, "alice"));
		expect(await profiles.get("alice")).toBeNull();
		expect(await profiles.get("bob")).not.toBeNull();
	});
	it("limits assistant searches to the same active facts and fields as the checked application context", async () => {
		await fact("alice", "Hosted an engineering conference");
		const target = await fact("alice", "Presented a reliability case study", "alice-app");
		await fact("alice", "Presented a different case study", "alice-other");
		await fact("bob", "Presented a foreign case study");
		const excluded = await fact("alice", "Presented an excluded case study");
		await service.updateFact("alice", { id: excluded.id, status: "excluded" });
		const forgotten = await fact("alice", "Presented a forgotten case study");
		await service.forgetFact("alice", forgotten.id);
		const scope = { userId: "alice", applicationId: "alice-app" };
		const context = await service.context(scope);
		expect(context.facts).toHaveLength(2);
		expect(await service.modelFacts(scope)).toEqual(context.facts);
		expect(await service.modelFacts({ ...scope, query: " ", limit: 1 })).toEqual(context.facts.slice(0, 1));
		expect(await service.modelFacts({ ...scope, query: " presented study " })).toEqual(
			context.facts.filter((entry) => entry.id === target.id),
		);
		expect(await service.modelFacts({ userId: "alice", query: "presented" })).toEqual([]);
		await expect(service.modelFacts({ ...scope, userId: "bob" })).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("returns only visible reference text for the requested application and fact IDs", async () => {
		const active = await fact("alice", "Shared supporting fact");
		const excluded = await fact("alice", "Kept for review");
		await service.updateFact("alice", { id: excluded.id, status: "excluded" });
		const job = await fact("alice", "Private to the role", "alice-app");
		const other = await fact("alice", "Another role", "alice-other");
		const foreign = await fact("bob", "Another account");
		const forgotten = await fact("alice", "A forgotten role");
		await service.forgetFact("alice", forgotten.id);
		const scope = { userId: "alice", applicationId: "alice-app" };
		const ids = [job.id, job.id, excluded.id, other.id, foreign.id, forgotten.id, "missing"];
		const rows = await service.factReferences({ ...scope, ids });
		expect(rows).toHaveLength(2);
		expect(rows).toContainEqual({ id: job.id, text: job.text });
		expect(rows).toContainEqual({ id: excluded.id, text: excluded.text });
		expect(await service.factReferences({ ...scope, ids: [] })).toEqual([]);
		expect(await service.factReferences(scope)).toContainEqual({ id: active.id, text: active.text });
		expect(await service.factReferences(scope)).toHaveLength(3);
	});

	it("rejects foreign and trashed application scopes even with empty lists and workspaces", async () => {
		await getDb()
			.update(tables.application)
			.set({ trashedAt: new Date() })
			.where(eq(tables.application.id, "alice-app"));
		for (const scope of [
			{ userId: "alice", applicationId: "alice-app" },
			{ userId: "bob", applicationId: "alice-other" },
		]) {
			await expect(service.workspace(scope.userId, scope.applicationId)).rejects.toMatchObject({ code: "NOT_FOUND" });
			await expect(service.saveWorkspace(scope.userId, scope.applicationId, {}, {})).rejects.toMatchObject({
				code: "NOT_FOUND",
			});
			await expect(service.modelFacts(scope)).rejects.toMatchObject({ code: "NOT_FOUND" });
			await expect(service.factReferences(scope)).rejects.toMatchObject({ code: "NOT_FOUND" });
			await expect(service.facts(scope)).rejects.toMatchObject({ code: "NOT_FOUND" });
			await expect(service.stories(scope)).rejects.toMatchObject({ code: "NOT_FOUND" });
			await expect(service.savedItems(scope)).rejects.toMatchObject({ code: "NOT_FOUND" });
		}
	});

	it("counts each owned story and saved item once per fact, including in filtered lists", async () => {
		const used = await fact("alice", "Restored the payment service");
		const unused = await fact("alice", "Coached an apprentice");
		await service.saveStory("alice", story([used.id, used.id]));
		await service.saveStory("alice", story([used.id], "alice-app"));
		await savedItem("alice-app", fit, [used.id, used.id]);
		// Even an inconsistent foreign reference must not contribute to the owner's totals.
		const foreign = await service.saveStory("bob", story([(await fact("bob", "Foreign")).id]));
		await getDb()
			.update(tables.careerStory)
			.set({ data: { ...foreign.data, factIds: [used.id, unused.id] } })
			.where(eq(tables.careerStory.id, foreign.id));
		await getDb()
			.insert(tables.careerArtifact)
			.values({
				userId: "bob",
				title: "Another account",
				data: savedItemDataSchema.parse(fit),
				evidence: { factIds: [used.id, unused.id], storyIds: [] },
				inputVersion: "another-context",
			});
		const facts = await service.facts({ userId: "alice", all: true });
		expect(facts).toHaveLength(2);
		expect(facts.find((row) => row.id === used.id)?.usedBy).toEqual({ stories: 2, savedItems: 1 });
		expect(facts.find((row) => row.id === unused.id)?.usedBy).toEqual({ stories: 0, savedItems: 0 });
		expect(await service.facts({ userId: "alice", query: "payment" })).toMatchObject([
			{ id: used.id, usedBy: { stories: 2, savedItems: 1 } },
		]);
	});

	it("returns only story links and supporting IDs in the same order and application scope as the full list", async () => {
		const shared = await fact("alice", "Shared evidence");
		const privateFact = await fact("alice", "For this role only", "alice-app");
		await service.saveStory("alice", story([shared.id]));
		await service.saveStory("alice", { ...story([privateFact.id], "alice-app"), title: "Interview" });
		await service.saveStory("bob", story([]));
		for (const applicationId of [null, "alice-app"]) {
			const input = { userId: "alice", applicationId };
			const full = await service.stories(input);
			expect(full).toHaveLength(applicationId ? 2 : 1);
			expect(await service.storyReferences(input)).toEqual(
				full.map(({ id, data: { title, factIds } }) => ({ id, data: { title, factIds } })),
			);
		}
		await expect(service.storyReferences({ userId: "alice", applicationId: "bob-app" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
	});

	it("returns the Career counts and the coach's exact shared IDs without exposing text or private IDs", async () => {
		const { knowledgeSummary } = await import("./service");
		const privateFact = await fact("alice", "For this role only", "alice-app");
		await service.saveStory("alice", story([privateFact.id], "alice-app"));
		await fact("bob", "Another account");
		const excluded = await fact("alice", "Off");
		await service.updateFact("alice", { id: excluded.id, status: "excluded" });
		const removed = await fact("alice", "Removed");
		await service.forgetFact("alice", removed.id);
		const revised = await fact("alice", "An earlier version");
		const outdated = await service.saveStory("alice", story([revised.id]));
		await service.updateFact("alice", { id: revised.id, text: "A revised version" });
		await getDb()
			.update(tables.careerStory)
			.set({ updatedAt: new Date(0) })
			.where(eq(tables.careerStory.id, outdated.id));
		const shared = await fact("alice", "Shared evidence");
		const usable = await service.saveStory("alice", story([shared.id]));
		const context = await service.context({ userId: "alice" });
		const summary = await knowledgeSummary("alice");
		expect(summary).toEqual({
			factCount: 4,
			hasPendingRoles: false,
			hasEditableResume: true,
			activeCount: 2,
			storyCount: 2,
			active: context.facts.map(({ id }) => ({ id })),
			stories: [{ id: usable.id }],
		});
		expect(summary.stories).toEqual(context.stories.map(({ id }) => ({ id })));
	});

	it("only offers Add to resume for the reader's live, unlocked resumes", async () => {
		const { knowledgeSummary } = await import("./service");
		const update = (changes: Partial<typeof tables.resume.$inferInsert>) =>
			getDb().update(tables.resume).set(changes).where(eq(tables.resume.id, "shared-resume"));
		expect((await knowledgeSummary("alice", "alice-app")).hasEditableResume).toBe(true);
		await update({ isLocked: true });
		expect((await knowledgeSummary("alice")).hasEditableResume).toBe(false);
		await update({ isLocked: false, archivedAt: new Date() });
		expect((await knowledgeSummary("alice")).hasEditableResume).toBe(false);
		await update({ archivedAt: null, trashedAt: new Date() });
		expect((await knowledgeSummary("alice")).hasEditableResume).toBe(false);
		expect((await knowledgeSummary("bob")).hasEditableResume).toBe(true);
	});

	it("matches the coach's job-specific source IDs and rejects unavailable jobs", async () => {
		const { knowledgeSummary } = await import("./service");
		const shared = await fact("alice", "Shared");
		const local = await fact("alice", "Only this role", "alice-app");
		const other = await fact("alice", "Only another role", "alice-other");
		await service.saveStory("alice", story([shared.id]));
		await service.saveStory("alice", story([local.id, shared.id], "alice-app"));
		await service.saveStory("alice", story([other.id], "alice-other"));
		const excluded = await fact("alice", "Keep this off prompts", "alice-app");
		await service.updateFact("alice", { id: excluded.id, status: "excluded" });
		const removed = await fact("alice", "Removed", "alice-app");
		await service.forgetFact("alice", removed.id);
		await fact("bob", "Another account");
		const scoped = await knowledgeSummary("alice", "alice-app");
		const context = await service.context({ userId: "alice", applicationId: "alice-app" });
		expect(scoped.active).toEqual(context.facts.map(({ id }) => ({ id })));
		expect(scoped.stories).toEqual(context.stories.map(({ id }) => ({ id })));
		expect(scoped).toMatchObject({ factCount: 3, activeCount: 2, storyCount: 2 });
		expect((await knowledgeSummary("alice")).factCount).toBe(4);
		expect((await knowledgeSummary("alice")).active).toEqual([{ id: shared.id }]);
		await expect(knowledgeSummary("bob", "alice-app")).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(knowledgeSummary("alice", "missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("requires every backing fact and excludes missing, foreign and empty story evidence", async () => {
		const { knowledgeSummary } = await import("./service");
		expect(await knowledgeSummary("alice")).toEqual({
			factCount: 0,
			hasPendingRoles: false,
			hasEditableResume: true,
			activeCount: 0,
			storyCount: 0,
			active: [],
			stories: [],
		});
		const first = await fact("alice", "First shared");
		const second = await fact("alice", "Another shared");
		const foreign = await fact("bob", "Different owner");
		const valid = await service.saveStory("alice", story([first.id, second.id]));
		for (const ids of [[first.id, foreign.id], [second.id, "missing"], []]) {
			const saved = await service.saveStory("alice", story([first.id]));
			await getDb()
				.update(tables.careerStory)
				.set({ data: { ...saved.data, factIds: ids } })
				.where(eq(tables.careerStory.id, saved.id));
		}
		expect(await knowledgeSummary("alice")).toMatchObject({ storyCount: 4, stories: [{ id: valid.id }] });
		await service.updateFact("alice", { id: second.id, status: "excluded" });
		expect(await knowledgeSummary("alice")).toMatchObject({ factCount: 2, activeCount: 1, storyCount: 4, stories: [] });
	});

	it("checks only the chosen version, honors withheld sources and scopes Fit to an active owned application", async () => {
		const { fitEvidence, hasFitEvidence } = await import("./service");
		const input = { userId: "alice", applicationId: "alice-app" };
		const expectBoth = async (expected: boolean) => {
			expect(hasFitEvidence(await service.context(input))).toBe(expected);
			expect(await fitEvidence(input)).toBe(expected);
		};
		await expect(fitEvidence({ ...input, userId: "bob" })).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expectBoth(true);
		await getDb().update(tables.resume).set({ trashedAt: new Date() }).where(eq(tables.resume.id, "shared-resume"));
		// The submitted document is still the selected version.
		await expectBoth(true);
		await getDb().update(tables.resume).set({ trashedAt: null }).where(eq(tables.resume.id, "shared-resume"));
		const source = await fact("alice", "ACME submitted reliability lead", null, {
			kind: "resume-version",
			id: "sent-acme",
			quote: "ACME submitted reliability lead",
		});
		await service.forgetFact("alice", source.id);
		await expectBoth(false);
		await getDb()
			.update(tables.application)
			.set({ sentResumeVersionId: null })
			.where(eq(tables.application.id, input.applicationId));
		await expectBoth(true);
		await getDb().update(tables.resume).set({ archivedAt: new Date() }).where(eq(tables.resume.id, "shared-resume"));
		await expectBoth(false);
		await fact("alice", "Application only", input.applicationId);
		await expectBoth(true);
		await getDb()
			.update(tables.application)
			.set({ trashedAt: new Date() })
			.where(eq(tables.application.id, input.applicationId));
		await expect(fitEvidence(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("uses filtered Fit evidence, retaining explicit resume choice and private/excluded source boundaries", async () => {
		const { hasFitEvidence, fitEvidence } = await import("./service");
		await getDb()
			.insert(tables.application)
			.values({ id: "fit-empty", userId: "alice", company: "Fictional", role: "Engineer" });
		const context = () => service.context({ userId: "alice", applicationId: "fit-empty" });
		const expectBoth = async (expected: boolean) => {
			expect(hasFitEvidence(await context())).toBe(expected);
			expect(await fitEvidence({ userId: "alice", applicationId: "fit-empty" })).toBe(expected);
		};
		await service.saveStory("alice", story([]));
		const privateFact = await fact("alice", "Only for another application", "alice-app");
		await service.saveStory("alice", story([privateFact.id], "alice-app"));
		await expectBoth(false);
		const usable = await fact("alice", "I maintained fictional systems");
		await service.saveStory("alice", story([usable.id]));
		await expectBoth(true);
		await service.forgetFact("alice", usable.id);
		await expectBoth(false);
		await getDb()
			.update(tables.application)
			.set({ resumeId: "shared-resume" })
			.where(eq(tables.application.id, "fit-empty"));
		expect((await context()).resume?.source.id).toBe("shared-resume");
		await expectBoth(true);
		const source = await fact("alice", "LIVE UNSUBMITTED DRAFT", null, {
			kind: "resume",
			id: "shared-resume",
			quote: "LIVE UNSUBMITTED DRAFT",
		});
		await service.forgetFact("alice", source.id);
		expect((await context()).resume).toBeNull();
		await expectBoth(false);
		expect(hasFitEvidence({ facts: [], stories: [], resume: { text: "  \n" } })).toBe(false);
	});
});
