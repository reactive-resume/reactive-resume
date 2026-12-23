import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createRouterClient } from "@orpc/server";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as tables from "@reactive-resume/db/schema";
import { applicationNavigation } from "@reactive-resume/schema/applications/navigation";
import { getNextStep, sortKeyForStep } from "@reactive-resume/schema/applications/next-step";
import { applicationSentAt } from "@reactive-resume/schema/applications/outcomes";
import { careerStoryInputSchema, EMPTY_WORKSPACE } from "@reactive-resume/schema/career";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";

const fixture = vi.hoisted(() => ({ db: undefined as ReturnType<typeof drizzle> | undefined, directory: "" }));
vi.mock("@reactive-resume/db/client", () => ({
	get db() {
		return fixture.db;
	},
}));
vi.mock("@reactive-resume/env/server", () => ({
	env: {
		APP_URL: "http://localhost:3000",
		AUTH_SECRET: "isolated-trash-secret-at-least-32-characters",
		DATABASE_URL: "unused",
		STORAGE_BACKEND: "local",
		get LOCAL_STORAGE_PATH() {
			return fixture.directory;
		},
		FLAG_DISABLE_API_RATE_LIMIT: true,
	},
}));

const databaseUrl = process.env.INTEGRATIONS_TEST_DATABASE_URL ?? process.env.COVER_LETTER_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("application Trash: real retained rows, storage and concurrent owners", () => {
	let pool: Pool;
	let admin: Pool;
	let router: typeof import("./router").applicationsRouter;
	let storage: ReturnType<typeof import("../storage/service").getStorageService>;
	const namespace = `application_trash_${randomUUID().replaceAll("-", "")}`;
	const getDb = () => {
		if (!fixture.db) throw new Error("Fixture unavailable");
		return fixture.db;
	};
	const api = (
		userId = "alice",
		permissions: ("read" | "write" | "delete")[] = ["read", "write", "delete"],
		headers = new Headers(),
	) =>
		createRouterClient(router, {
			context: {
				locale: "en-US",
				reqHeaders: headers,
				authentication: { user: { id: userId }, method: "session", permissions },
			} as never,
		});
	beforeAll(async () => {
		fixture.directory = await mkdtemp(join(tmpdir(), "rr-application-trash-"));
		admin = new Pool({ connectionString: databaseUrl });
		await admin.query(`CREATE SCHEMA ${namespace}`);
		pool = new Pool({
			connectionString: databaseUrl,
			max: 4,
			application_name: namespace,
			options: `-c search_path=${namespace}`,
		});
		fixture.db = drizzle({ client: pool });
		const migrations = new URL("../../../../../migrations/", import.meta.url);
		for (const name of (await readdir(migrations)).filter((name) => /^\d+_/.test(name)).sort()) {
			await pool.query(
				(await readFile(new URL(`${name}/migration.sql`, migrations), "utf8")).replaceAll('"public".', ""),
			);
		}
		router = (await import("./router")).applicationsRouter;
		storage = (await import("../storage/service")).getStorageService();
	}, 30_000);
	afterAll(async () => {
		await pool?.end();
		await admin?.query(`DROP SCHEMA IF EXISTS ${namespace} CASCADE`);
		await admin?.end();
		if (fixture.directory) await rm(fixture.directory, { recursive: true, force: true });
	});
	beforeEach(async () => {
		await getDb().delete(tables.user);
		await getDb().delete(tables.releasedUsername);
		await getDb()
			.insert(tables.user)
			.values(
				["alice", "bob"].map((id) => ({
					id,
					name: id,
					email: `${id}@example.test`,
					username: id,
					displayUsername: id,
				})),
			);
	});
	const raw = async (id: string) => (await pool.query("SELECT * FROM application WHERE id=$1", [id])).rows[0];
	const trashRow = async (id: string) => {
		const row = (await api().listTrash({})).items.find((row) => row.id === id);
		if (!row) throw new Error("Missing Trash row");
		return { id: row.id, trashedAt: row.trashedAt };
	};
	const contents = (row: Record<string, unknown>) =>
		Object.fromEntries(Object.entries(row).filter(([key]) => !["trashed_at", "updated_at"].includes(key)));

	it("counts every live job for Today but reads details only for upcoming events, next steps and sent documents", async () => {
		const client = api();
		await expect(client.agenda({ scope: "today" })).resolves.toEqual({ total: 0, active: 0, items: [] });
		const job = { userId: "alice", company: "Fictional", role: "Engineer" };
		await getDb()
			.insert(tables.application)
			.values([
				{ ...job, id: "saved" },
				{ ...job, id: "closed", status: "closed", location: "Lisbon" },
				{ ...job, id: "other", userId: "bob", status: "applied" },
				{ ...job, id: "trash", status: "offer", trashedAt: new Date() },
			]);
		await expect(client.agenda({ scope: "today" })).resolves.toEqual({ total: 2, active: 1, items: [] });
		const career = await client.agenda({ scope: "career" });
		expect(career.total).toBe(2);
		expect(career.active).toBe(1);
		expect(career.items.map((item) => item.id).sort()).toEqual(["closed", "saved"]);
		expect(career.items[0]).not.toHaveProperty("location");
		expect(career.items[0]).not.toHaveProperty("followUpAt");
		expect(career.items[0]).not.toHaveProperty("followUpDateOnly");
		expect(career.items[0]).not.toHaveProperty("closedReason");
		const offers = await client.agenda({ scope: "offers" });
		expect(offers.items.map((item) => item.id)).toEqual(career.items.map((item) => item.id));
		expect(offers.items.find((item) => item.id === "closed")?.location).toBe("Lisbon");
		expect(career.items[0]).not.toHaveProperty("contacts");
		expect(career.items[0]).not.toHaveProperty("initialDetail");
		await getDb()
			.insert(tables.application)
			.values([
				{ ...job, id: "reply", status: "applied" },
				{ ...job, id: "offer", status: "offer" },
				{
					...job,
					id: "reminder",
					followUpAt: new Date("2030-01-03T00:00:00Z"),
					followUpDateOnly: false,
					followUpNote: "Follow up",
				},
			]);
		const today = await client.agenda({ scope: "today" });
		expect(today.total).toBe(5);
		expect(today.active).toBe(4);
		expect(today.items.map((item) => item.id).sort()).toEqual(["offer", "reminder", "reply"]);
		expect(today.items.find((item) => item.id === "reminder")).toMatchObject({
			followUpAt: new Date("2030-01-03T00:00:00Z"),
			followUpDateOnly: false,
			followUpNote: "Follow up",
		});
		expect(today.items[0]).not.toHaveProperty("contacts");
		expect(today.items[0]).not.toHaveProperty("initialDetail");
	});

	it("keeps the board's dates, reminders and ordering when an initial stage is redundant", async () => {
		const client = api();
		const appliedAt = new Date("2026-01-01T12:00Z");
		const job = { userId: "alice", company: "Fictional", role: "Engineer", appliedAt, status: "applied" as const };
		const stage = { id: "initial", type: "stage" as const, stage: job.status, at: appliedAt };
		const later = { ...stage, id: "new", at: new Date("2026-01-04T12:00Z") };
		await getDb()
			.insert(tables.application)
			.values([
				{ ...job, id: "initial", activity: [stage] },
				{ ...job, id: "unknown", activity: [{ ...stage, dateUnknown: true }] },
				{ ...job, id: "backdated", activity: [later] },
				{ ...job, id: "moved", activity: [stage, later] },
				{
					...job,
					id: "followed",
					activity: [
						stage,
						{ id: "note", type: "note", at: later.at, text: "Called", followedUp: { stageEntryId: stage.id } },
					],
				},
			]);
		const board = await client.listSummary({});
		const offers = await client.agenda({ scope: "offers" });
		expect(offers.items.find((row) => row.id === "initial")).toMatchObject({ activity: [], stageIds: ["initial"] });
		expect(applicationNavigation(offers.items)).toEqual(applicationNavigation(board));
		expect(board.find((row) => row.id === "initial")?.activity).toHaveLength(1);
		for (const scope of ["today", "career"] as const) {
			const { items } = await client.agenda({ scope });
			expect(items.map((row) => row.id)).toEqual(board.map((row) => row.id));
			expect(items.map((row) => row.appliedAt)).toEqual(board.map((row) => row.appliedAt.getTime()));
			expect(items.filter((row) => row.activity.length === 0).map((row) => row.id)).toEqual(["initial"]);
			expect(applicationNavigation(items)).toEqual(applicationNavigation(board));
			for (const now of [new Date("2026-01-05"), new Date("2026-01-12"), new Date("2026-02-01")]) {
				const inspect = (row: (typeof items)[number] | (typeof board)[number]) => {
					const step = getNextStep(row, now);
					return { step, sent: applicationSentAt(row), key: sortKeyForStep(row, step) };
				};
				expect(items.map(inspect)).toEqual(board.map(inspect));
			}
		}
	});

	it("keeps only the editor's first matches in board order and never follows another owner's or trashed job", async () => {
		await getDb()
			.insert(tables.resume)
			.values({ id: "resume", userId: "alice", name: "Fictional", slug: "fictional", data: defaultResumeData });
		const client = api();
		const paired = await client.create({ company: "Paired", role: "Lead", resumeId: "resume" });
		await (
			await import("../cover-letters/service")
		).coverLetterService.create({
			userId: "alice",
			name: "Letter",
			applicationId: paired,
			resumeId: "resume",
			content: "<p>Letter</p>",
		});
		const job = { userId: "alice", company: "Fictional", role: "Engineer", updatedAt: new Date("2035-04-01") };
		await getDb()
			.insert(tables.application)
			.values([
				{ ...job, id: "copy", status: "closed" },
				{ ...job, id: "shared-a", resumeId: "resume" },
				{ ...job, id: "shared-b", resumeId: "resume" },
				{ ...job, id: "saved-a" },
				{ ...job, id: "saved-b" },
				{ ...job, id: "trash", resumeId: "resume", trashedAt: new Date() },
				{ ...job, id: "unavailable", trashedAt: new Date() },
				{ ...job, id: "foreign", userId: "bob" },
			]);
		const choices = await client.choices();
		expect(choices.map((choice) => choice.id)).toEqual(["shared-b", "shared-a", "saved-b", "saved-a", "copy", paired]);
		expect(choices[0]?.firstContactName).toBeNull();
		const rows = await client.documentLinks({ applicationId: "copy", resumeId: "resume" });
		expect(rows.map((row) => row.id)).toEqual(["shared-b", "saved-b", "copy", paired]);
		expect(rows.at(-1)?.coverLetterId).toBeTruthy();
		expect(rows[0]).not.toHaveProperty("activity");
		expect(rows[0]).not.toHaveProperty("contacts");
		expect(rows[0]).not.toHaveProperty("userId");
		const overlaps = await client.documentLinks({ applicationId: paired, resumeId: "resume" });
		expect(overlaps.map((row) => row.id)).toEqual(["shared-b", "saved-b", paired]);
		await expect(client.documentLinks({ applicationId: "trash" })).resolves.toEqual([]);
		await expect(client.documentLinks({ applicationId: "foreign" })).resolves.toEqual([]);
		await expect(client.documentLinks({})).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	it("removes only the reviewed contact and refuses stale, unauthorized or invalid removal", async () => {
		const contact = {
			name: "Fictional Sam",
			role: "Recruiter",
			type: "Recruiter",
			email: "sam@example.test",
			phone: "",
		};
		const contacts = [contact, contact, { ...contact, name: "Fictional Alex" }];
		const id = await api().create({
			company: "Fictional Cedar",
			role: "Engineer",
			contacts,
			notes: "Fictional retained note",
		});
		const [choice] = await api().choices();
		expect(choice).toMatchObject({ id, firstContactName: "Fictional Sam" });
		expect(choice).not.toHaveProperty("contacts");
		expect(choice).not.toHaveProperty("notes");
		const reviewed = await api().getById({ id });
		if (!reviewed.contactsVersion) throw new Error("Missing review version");
		const input = { id, index: 1, expectedVersion: reviewed.contactsVersion };
		await expect(api("bob").deleteContact(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(api("alice", ["read", "write"]).deleteContact(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(api().deleteContact({ ...input, index: -1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(api().deleteContact({ ...input, index: 8 })).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(api("alice", ["delete"]).deleteContact(input)).resolves.toBeUndefined();
		await expect(api().deleteContact(input)).rejects.toMatchObject({ code: "CONFLICT" });
		const saved = await api().getById({ id });
		expect(saved.contacts).toEqual([contact, contacts[2]]);
		expect(saved.notes).toBe(reviewed.notes);
		expect(saved.activity).toEqual(reviewed.activity);
		expect((await raw(id)).contacts).toEqual(saved.contacts);
		await api().update({ id, contacts: [] });
		await expect(api().deleteContact(input)).rejects.toMatchObject({ code: "CONFLICT" });
		expect((await raw(id)).contacts).toEqual([]);
	});

	it("contact removal preserves a newer note without treating that unrelated edit as a contact conflict", async () => {
		const contact = { name: "Fictional Sam", role: "", type: "", email: "", phone: "" };
		const id = await api().create({ company: "Fictional Cedar", role: "Engineer", contacts: [contact] });
		const reviewed = await api().getById({ id });
		if (!reviewed.contactsVersion) throw new Error("Missing review version");
		await api().update({ id, notes: "Fictional newer note" });
		await api().deleteContact({ id, index: 0, expectedVersion: reviewed.contactsVersion });
		const saved = await api().getById({ id });
		expect(saved.contacts).toEqual([]);
		expect(saved.notes).toBe("Fictional newer note");
	});

	it("serializes simultaneous removals at the reviewed version without deleting both duplicate contacts", async () => {
		const contact = { name: "Fictional Sam", role: "", type: "", email: "", phone: "" };
		const id = await api().create({ company: "Fictional Cedar", role: "Engineer", contacts: [contact, contact] });
		const reviewed = await api().getById({ id });
		if (!reviewed.contactsVersion) throw new Error("Missing review version");
		const blocker = await pool.connect();
		let requests: Promise<PromiseSettledResult<unknown>[]> | undefined;
		try {
			await blocker.query("BEGIN");
			await blocker.query("SELECT id FROM application WHERE id=$1 FOR UPDATE", [id]);
			const input = { id, index: 0, expectedVersion: reviewed.contactsVersion };
			requests = Promise.allSettled([api().deleteContact(input), api().deleteContact(input)]);
			await expect
				.poll(async () =>
					Number(
						(
							await admin.query(
								"SELECT count(*) FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'",
								[namespace],
							)
						).rows[0].count,
					),
				)
				.toBe(2);
			await blocker.query("COMMIT");
			const outcomes = await requests;
			expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
			expect(outcomes.filter((result) => result.status === "rejected")).toEqual([
				expect.objectContaining({ reason: expect.objectContaining({ code: "CONFLICT" }) }),
			]);
			expect((await raw(id)).contacts).toEqual([contact]);
		} finally {
			await blocker.query("ROLLBACK");
			blocker.release();
			await requests;
		}
	});

	it("keeps posting PDF bytes through Trash and export, then removes them on purge", async () => {
		const client = api();
		const id = await client.create({ company: "Fictional Cedar", role: "Lead" });
		const file = new File(["%PDF-1.7 original posting"], "posting.pdf", { type: "application/pdf" });
		await expect(api("bob").attachDocument({ id, kind: "posting", file })).rejects.toMatchObject({ code: "NOT_FOUND" });
		const attached = await client.attachDocument({ id, kind: "posting", file });
		expect((await client.getById({ id })).postingFileName).toBe("posting.pdf");
		const url = attached.postingFileUrl;
		if (!url) throw new Error("Missing posting PDF URL");
		const key = new URL(url, "http://localhost:3000").pathname.replace(/^\/(?:api\/)?/, "");
		await client.trash({ id });
		const backup = await (
			await import("../auth/service")
		).authService.exportData({ userId: "alice", includeUploads: true });
		expect(backup.uploads?.files).toContainEqual({
			key,
			base64: Buffer.from(await file.arrayBuffer()).toString("base64"),
		});
		await client.restore(await trashRow(id));
		expect((await client.getById({ id })).postingFileUrl).toBe(url);
		expect((await storage.read(key))?.data).toEqual(Buffer.from(await file.arrayBuffer()));
		await client.trash({ id });
		await client.purge(await trashRow(id));
		expect(await storage.read(key)).toBeNull();
	});

	it("retains timeline, linked snapshots, workspace, facts, coach and real attachment bytes across reload/restore", async () => {
		await getDb()
			.insert(tables.resume)
			.values({ id: "resume", userId: "alice", name: "Fictional", slug: "fictional", data: defaultResumeData });
		const client = api();
		const id = await client.create({
			company: "Fictional Cedar",
			role: "Lead",
			resumeId: "resume",
			sourceUrl: "https://jobs.example.test/cedar",
		});
		await client.addNote({ id, text: "Retain this timeline" });
		const letter = await (
			await import("../cover-letters/service")
		).coverLetterService.create({
			userId: "alice",
			name: "Fictional letter",
			applicationId: id,
			resumeId: "resume",
			content: "<p>Retain submitted letter.</p>",
		});
		await client.update({ id, status: "applied" });
		await getDb()
			.insert(tables.careerStory)
			.values({
				id: "story",
				userId: "alice",
				applicationId: id,
				data: careerStoryInputSchema.parse({
					title: "Retained story",
					situation: "Fictional",
					task: "Retained",
					action: "Recorded",
					result: "Saved",
					factIds: [],
				}),
			});
		await getDb()
			.insert(tables.careerArtifact)
			.values({
				id: "artifact",
				userId: "alice",
				applicationId: id,
				title: "Saved Fit",
				data: {
					kind: "fit",
					headline: "Fictional fit",
					summary: "Saved result",
					requirements: [],
					checks: [],
					ask: null,
				},
				evidence: { factIds: [], storyIds: [] },
				inputVersion: "fixture",
			});
		await getDb()
			.insert(tables.careerWorkspace)
			.values({
				applicationId: id,
				userId: "alice",
				data: { ...EMPTY_WORKSPACE, evidence: { "Fictional requirement": "fact" } },
			})
			.onConflictDoUpdate({
				target: tables.careerWorkspace.applicationId,
				set: { data: { ...EMPTY_WORKSPACE, evidence: { "Fictional requirement": "fact" } } },
			});
		await getDb()
			.insert(tables.careerFact)
			.values({
				id: "fact",
				userId: "alice",
				applicationId: id,
				text: "Application-only fact",
				category: "experience",
				sourceKey: "manual:fact",
				source: { kind: "manual", id: "fact", quote: "Application-only fact" },
			});
		await getDb()
			.insert(tables.agentThread)
			.values({ id: "thread", userId: "alice", applicationId: id, scope: "application", title: "Retain coach" });
		await getDb()
			.insert(tables.agentMessage)
			.values({
				id: "message",
				userId: "alice",
				threadId: "thread",
				role: "user",
				sequence: 1,
				uiMessage: { id: "message", role: "user", parts: [{ type: "text", text: "Retain conversation" }] },
			});
		await getDb()
			.insert(tables.careerSchedule)
			.values({
				id: "schedule",
				userId: "alice",
				applicationId: id,
				kind: "follow-up",
				nextRunAt: new Date("2035-01-01"),
				enabled: true,
			});
		await getDb()
			.insert(tables.careerJob)
			.values({ id: "job", userId: "alice", scheduleId: "schedule", dueAt: new Date("2035-01-01") });
		const file = "uploads/alice/pictures/retained.pdf";
		const privateFile = "uploads/alice/agent/thread/file";
		await storage.write({ key: file, data: Buffer.from("%PDF-retained-resume"), contentType: "application/pdf" });
		await storage.write({
			key: privateFile,
			data: Buffer.from("private attachment"),
			contentType: "text/plain",
			private: true,
		});
		await getDb().insert(tables.agentAttachment).values({
			id: "attachment",
			userId: "alice",
			threadId: "thread",
			messageId: "message",
			storageKey: privateFile,
			filename: "fixture.txt",
			mediaType: "text/plain",
			size: 18,
		});
		await pool.query("UPDATE application SET resume_file_url=$2 WHERE id=$1", [id, `/api/${file}`]);
		const before = await raw(id);
		const related = async () =>
			Promise.all(
				[
					"career_workspace",
					"career_fact",
					"career_story",
					"career_artifact",
					"career_schedule",
					"agent_threads",
					"agent_messages",
					"agent_attachments",
					"resume_version",
					"cover_letter",
					"cover_letter_version",
				].map(async (table) => (await pool.query(`SELECT * FROM ${table} ORDER BY 1`)).rows),
			);
		const relationships = await related();
		await client.trash({ id });
		expect(contents(await raw(id))).toEqual(contents(before));
		expect((await raw(id)).trashed_at).toBeInstanceOf(Date);
		expect(await related()).toEqual(relationships);
		expect((await pool.query("SELECT status FROM career_job WHERE id='job'")).rows[0].status).toBe("canceled");
		const publicBytes = await storage.read(file);
		const privateBytes = await storage.read(privateFile);
		if (!publicBytes || !privateBytes) throw new Error("Trash removed a retained attachment");
		expect(Buffer.from(publicBytes.data).toString()).toBe("%PDF-retained-resume");
		expect(Buffer.from(privateBytes.data).toString()).toBe("private attachment");
		expect(await api().list({})).toEqual([]);
		expect(await api().listSummary({})).toEqual([]);
		expect((await api().stats({})).total).toBe(0);
		const career = (await import("../career/service")).careerService;
		expect(await career.facts({ userId: "alice", all: true })).toEqual([]);
		expect(await career.savedItems({ userId: "alice", kind: "fit" })).toEqual([]);
		const opportunities = async () => {
			const tools = (await import("../career/tools")).buildCareerTools({
				userId: "alice",
				context: await career.context({ userId: "alice" }),
				shareApplication: true,
				shareMemory: false,
				tab: undefined,
				sourceMessageId: undefined,
			});
			return tools.list_opportunities?.execute?.({}, { toolCallId: "compare", messages: [], context: {} });
		};
		expect(await opportunities()).toEqual([]);
		const backup = await (
			await import("../auth/service")
		).authService.exportData({ userId: "alice", includeUploads: true });
		expect(backup.applications).toMatchObject([{ id, trashedAt: expect.any(Date) }]);
		expect(backup.career.stories).toHaveLength(1);
		expect(backup.uploads?.files).toEqual(
			expect.arrayContaining([
				{ key: file, base64: Buffer.from("%PDF-retained-resume").toString("base64") },
				{ key: privateFile, base64: Buffer.from("private attachment").toString("base64") },
			]),
		);
		await expect(api().getById({ id })).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(api().update({ id, notes: "late edit" })).rejects.toMatchObject({ code: "NOT_FOUND" });
		const entry = await trashRow(id); // Fresh authenticated read, independent of the deletion caller.
		await api().restore(entry);
		expect(contents(await raw(id))).toEqual(contents(before));
		expect((await api().getById({ id })).sentResumeVersionId).toBe(before.sent_resume_version_id);
		expect((await api().getById({ id })).sentCoverLetterVersionId).toBe(before.sent_cover_letter_version_id);
		expect(await career.facts({ userId: "alice", all: true })).toHaveLength(1);
		expect(await career.savedItems({ userId: "alice", kind: "fit" })).toHaveLength(1);
		expect(await opportunities()).toMatchObject([{ id }]);
		expect(await related()).toEqual(relationships);
		await expect(api().purge(entry)).rejects.toMatchObject({ code: "CONFLICT" });
		await api().trash({ id });
		const next = await trashRow(id);
		expect(next.trashedAt.getTime()).toBeGreaterThan(entry.trashedAt.getTime());
		await expect(api().restore(entry)).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(api().purge(entry)).rejects.toMatchObject({ code: "CONFLICT" });
		await api().purge(next);
		expect(await raw(id)).toBeUndefined();
		expect(await storage.read(file)).toBeNull();
		expect(await storage.read(privateFile)).toBeNull();
		expect((await pool.query("SELECT id FROM resume WHERE id='resume'")).rows).toHaveLength(1);
		expect((await pool.query("SELECT id FROM resume_version WHERE resume_id='resume'")).rows.length).toBeGreaterThan(0);
		expect((await pool.query("SELECT id FROM cover_letter WHERE id=$1", [letter.id])).rows).toHaveLength(1);
	});

	it("keeps bulk deletion recoverable, owner-scoped and delete-permission protected, including old DELETE aliases", async () => {
		const first = await api().create({ company: "First", role: "Lead" });
		const second = await api().create({ company: "Second", role: "Lead" });
		const foreign = await api("bob").create({ company: "Other account", role: "Lead" });
		await expect(api("alice", ["read", "write"]).trash({ id: first })).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(api("alice", ["read", "write"]).bulkTrash({ ids: [first] })).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		await expect(
			api("alice", undefined, new Headers({ "x-account-id": "bob" })).trash({ id: first }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		expect(await api().bulkDelete({ ids: [first, second, foreign] })).toEqual({ deleted: 2 });
		expect((await api().listTrash({ limit: 1, offset: 1 })).items).toHaveLength(1);
		expect((await api().listTrash({})).total).toBe(2);
		expect((await api("bob").getById({ id: foreign })).id).toBe(foreign);
		const entry = await trashRow(first);
		await expect(api("bob").restore(entry)).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(api("bob").purge(entry)).rejects.toMatchObject({ code: "NOT_FOUND" });
		await api().restore(entry);
		await api().delete({ id: first });
		expect((await raw(first)).trashed_at).toBeInstanceOf(Date);
	});

	it("returns only changed generations and refuses stale Undo, duplicate IDs and foreign rows", async () => {
		const first = await api().create({ company: "One", role: "Lead" });
		const second = await api().create({ company: "Two", role: "Analyst" });
		const foreign = await api("bob").create({ company: "Other", role: "Lead" });
		const [other] = await api("bob").trashSelection({ ids: [foreign] });
		if (!other) throw new Error("Missing Trash generation");
		const ids = [first, second, first, foreign];
		await expect(api("alice", ["read", "write"]).trashSelection({ ids })).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			api("alice", undefined, new Headers({ "x-account-id": "bob" })).trashSelection({ ids }),
		).rejects.toMatchObject({ code: "CONFLICT" });
		await pool.query("UPDATE application SET updated_at=now()+interval '1 day' WHERE id=$1", [first]);
		const before = await raw(first);
		const rows = await api().trashSelection({ ids });
		expect(rows).toHaveLength(2);
		const a = await trashRow(first);
		const b = await trashRow(second);
		expect(rows).toEqual(expect.arrayContaining([a, b]));
		expect(a.trashedAt.getTime()).toBeGreaterThan(before.updated_at.getTime());
		expect((await raw(first)).updated_at).toEqual(a.trashedAt);
		await expect(api("alice", ["delete"]).restoreSelection({ items: rows })).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		await expect(api("alice", ["write"]).purgeSelection({ items: rows })).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(await api().restoreSelection({ items: [a, a, other] })).toBe(1);
		expect(contents(await raw(first))).toEqual(contents(before));
		const [again] = await api().trashSelection({ ids: [first] });
		if (!again) throw new Error("Missing Trash generation");
		expect(again.trashedAt.getTime()).toBeGreaterThan(a.trashedAt.getTime());
		expect(await api().restoreSelection({ items: [a, b, other] })).toBe(1);
		expect(await api().purgeSelection({ items: [a, b, other] })).toBe(0);
		expect(await trashRow(first)).toEqual(again);
		expect((await raw(second)).trashed_at).toBeNull();
		expect(await api().purgeSelection({ items: [again, again, other] })).toBe(1);
		expect(await raw(first)).toBeUndefined();
		expect((await raw(foreign)).trashed_at).toEqual(other.trashedAt);
	});

	it("restores only the first copy of each free posting, including on simultaneous retries", async () => {
		const put = async (company: string, sourceUrl: string) => {
			const id = await api().create({ company, role: "Developer", sourceUrl });
			const [item] = await api().trashSelection({ ids: [id] });
			if (!item) throw new Error("Missing Trash generation");
			return item;
		};
		const url = "https://example.test/jobs/123";
		const older = await put("First", url);
		const newer = await put("Second", url + "?utm_source=mail");
		const other = await put("Third", url + "4");
		const blocked = await put("Fourth", url + "5");
		await api().create({ company: "Tracked", role: "Developer", sourceUrl: url + "5" });
		const input = { items: [newer, older, other, blocked] };
		const counts = await Promise.all([api().restoreSelection(input), api().restoreSelection(input)]);
		expect(counts.sort()).toEqual([0, 2]);
		expect((await raw(newer.id)).trashed_at).toBeNull();
		expect((await raw(other.id)).trashed_at).toBeNull();
		expect(await trashRow(older.id)).toEqual(older);
		expect(await trashRow(blocked.id)).toEqual(blocked);
		await expect(api().restore(older)).rejects.toMatchObject({ code: "CONFLICT" });
	});

	it("refuses a queued stale purge after another transaction restores the application", async () => {
		const id = await api().create({ company: "Concurrent", role: "Lead" });
		await api().trash({ id });
		const entry = await trashRow(id);
		const blocker = await pool.connect();
		await blocker.query("BEGIN");
		await blocker.query('SELECT id FROM "user" WHERE id=$1 FOR NO KEY UPDATE', ["alice"]);
		const [{ pid }] = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows;
		const pending = api()
			.purge(entry)
			.then(
				() => null,
				(error: unknown) => error,
			);
		try {
			await vi.waitFor(async () => {
				const { rows } = await pool.query("SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [
					pid,
				]);
				expect(rows.length).toBeGreaterThan(0);
			});
			await blocker.query(
				"UPDATE application SET trashed_at=NULL, updated_at=updated_at+interval '1 millisecond' WHERE id=$1",
				[id],
			);
			await blocker.query("COMMIT");
			expect(await pending).toMatchObject({ code: "CONFLICT" });
			expect((await api().getById({ id })).id).toBe(id);
		} finally {
			await blocker.query("ROLLBACK");
			blocker.release();
		}
	});

	it.each(["application", "fact", "story"])(
		"refuses a %s write that read before Trash and reaches its owner lock afterwards",
		async (kind) => {
			const id = await api().create({ company: "Concurrent edit", role: "Lead", notes: "Keep this" });
			const career = (await import("../career/service")).careerService;
			const blocker = await pool.connect();
			await blocker.query("BEGIN");
			await blocker.query('SELECT id FROM "user" WHERE id=$1 FOR NO KEY UPDATE', ["alice"]);
			const [{ pid }] = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows;
			const write =
				kind === "application"
					? api().update({ id, notes: "Stale edit" })
					: kind === "fact"
						? career.saveFact("alice", {
								applicationId: id,
								text: "Late fact",
								category: "experience",
								source: { kind: "manual", id: "late", quote: "Late fact" },
							})
						: career.saveStory(
								"alice",
								careerStoryInputSchema.parse({
									applicationId: id,
									title: "Late story",
									situation: "Fictional",
									task: "Late",
									action: "Late",
									result: "Late",
									factIds: [],
								}),
							);
			const pending = write.then(
				() => null,
				(error: unknown) => error,
			);
			try {
				await vi.waitFor(async () => {
					const { rows } = await pool.query("SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [
						pid,
					]);
					expect(rows.length).toBeGreaterThan(0);
				});
				await blocker.query(
					"UPDATE application SET trashed_at=date_trunc('milliseconds',clock_timestamp()) WHERE id=$1",
					[id],
				);
				await blocker.query("COMMIT");
				expect(await pending).toMatchObject({ code: "NOT_FOUND" });
				expect((await raw(id)).notes).toBe("Keep this");
				expect((await raw(id)).trashed_at).toBeInstanceOf(Date);
				expect(await getDb().select().from(tables.careerFact)).toEqual([]);
				expect(await getDb().select().from(tables.careerStory)).toEqual([]);
			} finally {
				await blocker.query("ROLLBACK");
				blocker.release();
			}
		},
	);

	it("preserves shared attachment bytes until the last referencing application is permanently removed", async () => {
		const first = await api().create({ company: "First retained", role: "Lead" });
		const second = await api().create({ company: "Second retained", role: "Lead" });
		const key = "uploads/alice/pictures/shared.pdf";
		await storage.write({ key, data: Buffer.from("%PDF-shared"), contentType: "application/pdf" });
		await pool.query("UPDATE application SET resume_file_url=$1 WHERE id=ANY($2::text[])", [
			`/api/${key}`,
			[first, second],
		]);
		await api().bulkTrash({ ids: [first, second] });
		await api().purge(await trashRow(first));
		expect(await storage.read(key)).not.toBeNull();
		await api().restore(await trashRow(second));
		expect((await api().getById({ id: second })).resumeFileUrl).toBe(`/api/${key}`);
		await api().trash({ id: second });
		await api().purge(await trashRow(second));
		expect(await storage.read(key)).toBeNull();
	});

	it("still unlinks forgotten shared Knowledge from retained stories in Trash", async () => {
		const id = await api().create({ company: "Retained", role: "Lead" });
		await getDb()
			.insert(tables.careerFact)
			.values({
				id: "shared-fact",
				userId: "alice",
				text: "Shared evidence",
				category: "experience",
				sourceKey: "shared",
				source: { kind: "manual", id: "shared", quote: "Shared evidence" },
			});
		await getDb()
			.insert(tables.careerStory)
			.values({
				id: "retained-story",
				userId: "alice",
				applicationId: id,
				data: careerStoryInputSchema.parse({
					title: "Retained",
					situation: "Fictional",
					task: "Retain",
					action: "Record",
					result: "Saved",
					factIds: ["shared-fact"],
				}),
			});
		await api().trash({ id });
		await (await import("../career/service")).careerService.forgetFact("alice", "shared-fact");
		await api().restore(await trashRow(id));
		const story = (await getDb().select().from(tables.careerStory))[0];
		expect(story?.data.factIds).toEqual([]);
	});

	it("Empty Trash deletes only this account's trashed applications", async () => {
		const kept = await api().create({ company: "Fictional Active", role: "Kept" });
		const gone = await api().create({ company: "Fictional Trashed", role: "Gone" });
		const other = await api("bob").create({ company: "Fictional Other", role: "Kept" });
		await api().trash({ id: gone });
		await api("bob").trash({ id: other });
		await expect(api("alice", ["read", "write"]).emptyTrash({})).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(api().emptyTrash({})).resolves.toEqual({ deleted: 1 });
		expect(await raw(gone)).toBeUndefined();
		expect(await raw(kept)).toBeDefined();
		expect((await api("bob").listTrash({})).items.map((row) => row.id)).toEqual([other]);
	});

	it("expires Trash after 30 days, counting applications trashed before the rule from its start date", async () => {
		const { applicationService } = await import("./service");
		const old = await api().create({ company: "Fictional Old", role: "Before the rule" });
		const recent = await api().create({ company: "Fictional Recent", role: "Inside 30 days" });
		await api().trash({ id: old });
		await api().trash({ id: recent });
		await pool.query("UPDATE application SET trashed_at=$2 WHERE id=$1", [old, new Date("2026-01-01T00:00:00Z")]);
		await pool.query("UPDATE application SET trashed_at=$2 WHERE id=$1", [recent, new Date("2027-01-20T00:00:00Z")]);
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			// Inside the grace period nothing goes, however long ago it was trashed.
			vi.setSystemTime(new Date("2026-12-15T00:00:00Z"));
			await applicationService.purgeExpiredTrash();
			expect(await raw(old)).toBeDefined();
			expect((await api().listTrash({})).items.find((row) => row.id === old)?.expiresAt).toEqual(
				new Date("2026-12-31T00:00:00Z"),
			);
			vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));
			await applicationService.purgeExpiredTrash();
			expect(await raw(old)).toBeUndefined();
			expect(await raw(recent)).toBeDefined();
		} finally {
			vi.useRealTimers();
		}
	});
});
