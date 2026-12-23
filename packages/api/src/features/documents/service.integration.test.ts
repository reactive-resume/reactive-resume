import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as tables from "@reactive-resume/db/schema";
import { copyCoverLetterStyle } from "@reactive-resume/resume/cover-letter";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { truncateCascade } from "../../test-database";
import { createPublicResumePdf } from "../resume/public-pdf";
import { runStorageCleanup } from "../storage/cleanup";

const fixture = vi.hoisted(() => ({
	db: undefined as ReturnType<typeof drizzle> | undefined,
	storageKeys: new Set<string>(),
	failPrefixes: new Set<string>(),
	partialPrefixes: new Set<string>(),
	uploadHold: null as { started: () => void; promise: Promise<void> } | null,
	holds: new Map<
		string,
		{ promise: Promise<void>; release: () => void; started: Promise<void>; resolveStarted: () => void }
	>(),
}));

vi.mock("@reactive-resume/db/client", () => ({
	get db() {
		return fixture.db;
	},
}));
vi.mock("../storage/service", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../storage/service")>();
	actual.configureStorageService({
		list: async (prefix: string) => {
			const root = prefix.replace(/\/$/, "");
			return [...fixture.storageKeys].filter((key) => key === root || key.startsWith(`${root}/`));
		},
		read: async (key: string) =>
			fixture.storageKeys.has(key) ? { data: new Uint8Array(), size: 0, lastModified: new Date() } : null,
		write: async ({ key }: { key: string }) => {
			const hold = fixture.uploadHold;
			fixture.uploadHold = null;
			if (hold) {
				hold.started();
				await hold.promise;
			}
			fixture.storageKeys.add(key);
		},
		delete: async (prefix: string) => {
			const hold = fixture.holds.get(prefix);
			if (hold) {
				fixture.holds.delete(prefix);
				hold.resolveStarted();
				await hold.promise;
			}
			if (fixture.failPrefixes.has(prefix)) throw new Error("storage unavailable");
			const keys = [...fixture.storageKeys].filter((key) => key === prefix || key.startsWith(`${prefix}/`));
			if (fixture.partialPrefixes.has(prefix) && keys.length > 1) {
				for (const key of keys.slice(1)) fixture.storageKeys.delete(key);
				return true;
			}
			for (const key of keys) fixture.storageKeys.delete(key);
			return keys.length > 0;
		},
		healthcheck: async () => ({ status: "healthy", type: "local", message: "Synthetic storage" }),
	});
	return actual;
});
vi.mock("../resume/events", () => ({ publishResumeUpdated: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@reactive-resume/auth/config", () => ({
	auth: { $context: Promise.resolve({ secretConfig: { key: "synthetic-test-key" } }) },
	isCustomOAuthProviderEnabled: () => false,
}));
const renderPdf = vi.hoisted(() => vi.fn());
vi.mock("@reactive-resume/pdf/server", () => ({ createResumePdfFile: renderPdf }));
vi.mock("../resume/public-render-rate-limit", () => ({ publicRenderRateLimiter: { consume: vi.fn() } }));

function getDb() {
	if (!fixture.db) throw new Error("Test database is not initialized.");
	return fixture.db;
}

const databaseUrl = process.env.INTEGRATIONS_TEST_DATABASE_URL ?? process.env.COVER_LETTER_TEST_DATABASE_URL;

// Real PostgreSQL, opt-in only. Every table and FK comes from shipped migrations in a unique schema, so this can run
// beside the other database suites without seeing their rows.
describe.skipIf(!databaseUrl)("Trash batch operations", () => {
	let service: typeof import("./service").documentsService;
	let admin: Pool;
	let pool: Pool;
	const schemaName = `documents_test_${randomUUID().replaceAll("-", "")}`;

	beforeAll(async () => {
		admin = new Pool({ connectionString: databaseUrl });
		await admin.query(`CREATE SCHEMA ${schemaName}`);
		pool = new Pool({
			connectionString: databaseUrl,
			max: 4,
			application_name: schemaName,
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
			await pool.query((await readFile(file, "utf8")).replaceAll('"public".', ""));
		}
		service = (await import("./service")).documentsService;
	}, 30_000);

	afterAll(async () => {
		await pool?.end();
		await admin?.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
		await admin?.end();
	});

	const trashedAt = () => new Date(Date.now() - 60_000);
	const style = () => copyCoverLetterStyle(defaultResumeData);
	const resumeFiles = (userId: string, resumeId: string) => [
		`uploads/${userId}/screenshots/${resumeId}/preview.png`,
		`uploads/${userId}/pdfs/${resumeId}/public-cache.pdf`,
	];
	const putResumeFiles = (userId: string, resumeId: string) => {
		for (const key of resumeFiles(userId, resumeId)) fixture.storageKeys.add(key);
	};

	async function seed() {
		await truncateCascade(pool, ["released_username", "storage_cleanup_job", "user"]);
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
					id: "alice-active",
					userId: "alice",
					name: "Active",
					slug: "active",
					data: structuredClone(defaultResumeData),
				},
				{
					id: "alice-trashed-1",
					userId: "alice",
					name: "Trashed one",
					slug: "trashed-one",
					trashedAt: trashedAt(),
					data: structuredClone(defaultResumeData),
				},
				{
					id: "alice-trashed-2",
					userId: "alice",
					name: "Trashed two",
					slug: "trashed-two",
					trashedAt: trashedAt(),
					data: structuredClone(defaultResumeData),
				},
				{
					id: "bob-trashed",
					userId: "bob",
					name: "Bob trash",
					slug: "bob-trash",
					trashedAt: trashedAt(),
					data: structuredClone(defaultResumeData),
				},
			]);
		await getDb()
			.insert(tables.coverLetter)
			.values([
				{
					id: "alice-letter",
					userId: "alice",
					name: "Letter",
					style: style(),
					trashedAt: trashedAt(),
				},
				{
					id: "bob-letter",
					userId: "bob",
					name: "Bob letter",
					style: style(),
					trashedAt: trashedAt(),
				},
			]);
	}

	beforeEach(async () => {
		fixture.storageKeys.clear();
		fixture.failPrefixes.clear();
		fixture.partialPrefixes.clear();
		fixture.holds.clear();
		fixture.uploadHold = null;
		await seed();
	});

	it("prunes age and count limits per kind and document while keeping permanent checkpoints", async () => {
		const { resumeService } = await import("../resume/service");
		await pool.query(`
			insert into resume_version (id, resume_id, user_id, kind, data, created_at)
			select kind || n, 'alice-active', 'alice', kind, '{}',
				now() - n * interval '1 second' - (case when kind = 'before-restore' then interval '120 days' else interval '0' end)
			from unnest(array['auto', 'before-restore']) as kinds(kind) cross join generate_series(1, 501) as seq(n);
			insert into resume_version (id, resume_id, user_id, kind, data, created_at)
			select 'old-' || kind, 'alice-active', 'alice', kind, '{}', now() - interval '120 days'
			from unnest(array['auto', 'ai', 'restored', 'sent', 'named', 'created', 'import']) as kinds(kind);
			insert into resume_version (id, resume_id, user_id, kind, data, created_at) values
			  ('recent-ai', 'alice-active', 'alice', 'ai', '{}', now()),
			  ('other', 'alice-trashed-1', 'alice', 'auto', '{}', now() - interval '120 days'),
			  ('foreign', 'bob-trashed', 'bob', 'auto', '{}', now() - interval '120 days');
		`);
		const saved = await resumeService.versions.create({ userId: "alice", resumeId: "alice-active", name: "Latest" });
		const versions = await getDb().select({ id: tables.resumeVersion.id }).from(tables.resumeVersion);
		const expected = new Set([
			saved.id,
			"recent-ai",
			"other",
			"foreign",
			"old-sent",
			"old-named",
			"old-created",
			"old-import",
		]);
		for (let n = 1; n <= 500; n++) {
			expected.add(`auto${n}`);
			expected.add(`before-restore${n}`);
		}
		expect(new Set(versions.map((row) => row.id))).toEqual(expected);
	});

	it("counts only the owner's trashed applications in the sidebar and preserves public document totals", async () => {
		await getDb()
			.insert(tables.application)
			.values([
				{ id: "a1", userId: "alice", company: "Arc", role: "Developer", trashedAt: new Date() },
				{ id: "a2", userId: "alice", company: "Ray", role: "Developer" },
				{ id: "b1", userId: "bob", company: "Arc", role: "Developer", trashedAt: new Date() },
			]);
		const counts = { resume: 1, letter: 0, trash: 3, archive: 0 };
		expect(await service.counts({ userId: "alice" })).toEqual(counts);
		expect(await service.navigationCounts({ userId: "alice" })).toEqual({ ...counts, trashedApplications: 1 });
		expect(await service.navigationCounts({ userId: "empty" })).toEqual({
			resume: 0,
			letter: 0,
			trash: 0,
			archive: 0,
			trashedApplications: 0,
		});
	});

	it("batches thumbnail reads by request, owner and table without reusing a previous result", async () => {
		const { resumeService } = await import("../resume/service");
		const { coverLetterService } = await import("../cover-letters/service");
		const batch = {};
		const read = (id: string, userId = "alice") => resumeService.getById({ id, userId, batch });
		const select = vi.spyOn(getDb(), "select");
		try {
			const results = await Promise.allSettled([
				read("alice-trashed-2"),
				read("alice-active"),
				read("alice-active"),
				read("missing"),
				read("bob-trashed"),
				read("bob-trashed", "bob"),
				coverLetterService.getById({ id: "alice-letter", userId: "alice", batch }),
				coverLetterService.getById({ id: "bob-letter", userId: "alice", batch }),
				resumeService.getById({ id: "alice-active", userId: "alice", batch: {} }),
			]);
			expect(select).toHaveBeenCalledTimes(4);
			expect(results.map((entry) => (entry.status === "fulfilled" ? entry.value.id : entry.reason.code))).toEqual([
				"alice-trashed-2",
				"alice-active",
				"alice-active",
				"NOT_FOUND",
				"NOT_FOUND",
				"bob-trashed",
				"alice-letter",
				"NOT_FOUND",
				"alice-active",
			]);
			await service.archive({ userId: "alice", type: "resume", id: "alice-active" });
			await expect(read("alice-active")).rejects.toMatchObject({ code: "NOT_FOUND" });
		} finally {
			select.mockRestore();
		}
	});

	it("uses the editor's ownership and archive rules for lightweight stream revisions", async () => {
		const { resumeService } = await import("../resume/service");
		const input = { id: "alice-active", userId: "alice" };
		expect(await resumeService.getRevision(input)).toEqual((await resumeService.getById(input)).updatedAt);
		await expect(resumeService.getRevision({ ...input, userId: "bob" })).rejects.toMatchObject({ code: "NOT_FOUND" });
		// Trash still displays a thumbnail. Its owner can read the underlying document.
		const trashed = { ...input, id: "alice-trashed-1" };
		expect(await resumeService.getRevision(trashed)).toEqual((await resumeService.getById(trashed)).updatedAt);
		await service.archive({ ...input, type: "resume" });
		await expect(resumeService.getRevision(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("lists submission hints without private job notes and keeps prepared links reversible", async () => {
		const { applicationService } = await import("../applications/service");
		const { coverLetterService } = await import("../cover-letters/service");
		const letter = await coverLetterService.create({ userId: "alice", name: "Prepared" });
		const id = await applicationService.create({
			userId: "alice",
			role: "Engineer",
			company: "Fictional",
			notes: "private memo",
			jobDescription: "private posting",
		});
		await service.linkApplication({ userId: "alice", type: "letter", id: letter.id, applicationId: id });
		expect(await applicationService.getById({ userId: "alice", id })).toMatchObject({
			coverLetterId: letter.id,
			sentCoverLetterVersionId: null,
		});
		expect(await coverLetterService.getById({ userId: "alice", id: letter.id })).toMatchObject({
			sourceApplicationId: id,
		});
		const summary = (await applicationService.listSummary({ userId: "alice" })).items.find((item) => item.id === id);
		expect(summary).toMatchObject({
			coverLetterId: letter.id,
			sentCoverLetterVersionId: null,
			sentResumeVersionId: null,
		});
		expect(summary).not.toHaveProperty("notes");
		expect(summary).not.toHaveProperty("jobDescription");
		await service.linkApplication({ userId: "alice", type: "letter", id: letter.id, applicationId: null });
		expect(await applicationService.getById({ userId: "alice", id })).toMatchObject({ coverLetterId: null });
		await service.linkApplication({ userId: "alice", type: "letter", id: letter.id, applicationId: id });
		await applicationService.update({ userId: "alice", id, status: "applied" });
		const sent = (await applicationService.listSummary({ userId: "alice" })).items.find((item) => item.id === id);
		expect(sent?.sentCoverLetterVersionId).toEqual(expect.any(String));
		const rows = await pool.query("SELECT cover_letter_id, sent_cover_letter_version_id FROM application WHERE id=$1", [
			id,
		]);
		expect(rows.rows[0]).toEqual({
			cover_letter_id: letter.id,
			sent_cover_letter_version_id: sent?.sentCoverLetterVersionId,
		});
		expect((await applicationService.listSummary({ userId: "bob" })).items).toEqual([]);
	});

	it("restores only the selected loaded documents that are still in this account's Trash", async () => {
		const result = await service.restoreMany({
			userId: "alice",
			documents: [
				{ type: "resume", id: "alice-trashed-1" },
				{ type: "resume", id: "alice-active" },
				{ type: "resume", id: "bob-trashed" },
				{ type: "letter", id: "alice-letter" },
			],
		});

		expect(result).toEqual({ restored: 2 });
		const rows = await getDb()
			.select({ id: tables.resume.id, trashedAt: tables.resume.trashedAt })
			.from(tables.resume)
			.where(eq(tables.resume.userId, "alice"));
		expect(rows.find((row) => row.id === "alice-trashed-1")?.trashedAt).toBeNull();
		expect(rows.find((row) => row.id === "alice-active")?.trashedAt).toBeNull();
		const [bob] = await getDb()
			.select({ trashedAt: tables.resume.trashedAt })
			.from(tables.resume)
			.where(eq(tables.resume.id, "bob-trashed"));
		expect(bob?.trashedAt).not.toBeNull();
		const [letter] = await getDb()
			.select({ trashedAt: tables.coverLetter.trashedAt })
			.from(tables.coverLetter)
			.where(eq(tables.coverLetter.id, "alice-letter"));
		expect(letter?.trashedAt).toBeNull();
	});

	it("archives without expiry, hides archived documents from the library and brings them back", async () => {
		const filters = { type: "all" as const, q: "", tags: [] as string[], public: false, sort: "edited" as const };
		const ids = async (view: { trashed: boolean; archived: boolean }) =>
			(await service.list({ userId: "alice", ...filters, ...view })).items.map(({ id }) => id).sort();
		await getDb().update(tables.resume).set({ isLocked: true }).where(eq(tables.resume.id, "alice-active"));

		// Locked documents can be archived; documents in Trash can't.
		expect(await service.archive({ userId: "alice", type: "resume", id: "alice-active" })).toEqual({ archived: true });
		await expect(service.archive({ userId: "alice", type: "resume", id: "alice-trashed-1" })).rejects.toThrow(
			"Restore the document from Trash first.",
		);
		expect(await ids({ trashed: false, archived: false })).toEqual([]);
		expect(await ids({ trashed: false, archived: true })).toEqual(["alice-active"]);
		expect(await ids({ trashed: true, archived: false })).not.toContain("alice-active");
		expect(await service.counts({ userId: "alice" })).toMatchObject({ resume: 0, letter: 0, archive: 1 });

		// Opening an archived document by ID reads as not found, for resumes and letters alike.
		const { resumeService } = await import("../resume/service");
		await expect(resumeService.getById({ userId: "alice", id: "alice-active" })).rejects.toThrow();
		await getDb().update(tables.coverLetter).set({ trashedAt: null }).where(eq(tables.coverLetter.id, "alice-letter"));
		await service.archive({ userId: "alice", type: "letter", id: "alice-letter" });
		const { coverLetterService } = await import("../cover-letters/service");
		await expect(coverLetterService.getById({ userId: "alice", id: "alice-letter" })).rejects.toThrow();
		// Archived documents take no renames or tags until they're unarchived.
		await expect(
			service.rename({ userId: "alice", type: "letter", id: "alice-letter", name: "Renamed" }),
		).rejects.toThrow("This document is archived. Unarchive it first.");
		await expect(service.setTags({ userId: "alice", type: "letter", id: "alice-letter", tags: ["x"] })).rejects.toThrow(
			"This document is archived. Unarchive it first.",
		);
		await service.unarchive({ userId: "alice", type: "letter", id: "alice-letter" });
		await expect(coverLetterService.getById({ userId: "alice", id: "alice-letter" })).resolves.toMatchObject({
			id: "alice-letter",
		});

		// Another account can't unarchive it, and archiving twice changes nothing and says so.
		await expect(service.unarchive({ userId: "bob", type: "resume", id: "alice-active" })).rejects.toThrow();
		expect(await service.archive({ userId: "alice", type: "resume", id: "alice-active" })).toEqual({
			archived: false,
		});

		await service.unarchive({ userId: "alice", type: "resume", id: "alice-active" });
		// The letter came back to the library above, with the resume now.
		expect(await ids({ trashed: false, archived: false })).toEqual(["alice-active", "alice-letter"]);
		expect(await service.counts({ userId: "alice" })).toMatchObject({ resume: 1, letter: 1, archive: 0 });
	});

	it("passes the primary role on from an archived primary when another resume is published", async () => {
		await getDb().update(tables.resume).set({ isPrimary: true }).where(eq(tables.resume.id, "alice-active"));
		await service.archive({ userId: "alice", type: "resume", id: "alice-active" });
		await getDb()
			.insert(tables.resume)
			.values({
				id: "alice-other",
				userId: "alice",
				name: "Other",
				slug: "other",
				data: structuredClone(defaultResumeData),
			});
		const { resumeService } = await import("../resume/service");
		await resumeService.update({ id: "alice-other", userId: "alice", isPublic: true });
		const rows = await getDb()
			.select({ id: tables.resume.id, isPrimary: tables.resume.isPrimary })
			.from(tables.resume)
			.where(eq(tables.resume.userId, "alice"));
		expect(rows.filter((row) => row.isPrimary).map((row) => row.id)).toEqual(["alice-other"]);
	});

	it("edits tags in place, preserving concurrent additions and skipping ineligible documents", async () => {
		const db = getDb();
		const resume = { type: "resume" as const, id: "alice-active" };
		const letter = { type: "letter" as const, id: "alice-letter" };
		await db
			.update(tables.resume)
			.set({ tags: ["other tab", "shared", "remove"] })
			.where(eq(tables.resume.id, resume.id));
		await db
			.update(tables.resume)
			.set({ trashedAt: null, archivedAt: new Date() })
			.where(eq(tables.resume.id, "alice-trashed-2"));
		await db.update(tables.coverLetter).set({ trashedAt: null, revision: 5, tags: ["remove", "letter"] });
		const selection = {
			userId: "alice",
			documents: [
				resume,
				letter,
				resume,
				...["alice-trashed-1", "alice-trashed-2", "missing"].map((id) => ({ ...resume, id })),
				{ ...letter, id: "bob-letter" },
			],
		};
		const added = ["shared", 'Café, "東京"', "{web}", "shared"];
		expect(await service.editTags({ ...selection, added, removed: ["remove"] })).toEqual({ updated: 2 });
		const resumes = await db.select().from(tables.resume);
		expect(resumes.find((row) => row.id === resume.id)?.tags).toEqual(["other tab", ...added.slice(0, 3)]);
		expect(resumes.filter((row) => row.id !== resume.id).every((row) => row.tags.length === 0)).toBe(true);
		const letters = await db.select().from(tables.coverLetter);
		expect(letters.find((row) => row.id === letter.id)).toMatchObject({
			revision: 6,
			tags: ["letter", ...added.slice(0, 3)],
		});
		expect(letters.find((row) => row.id === "bob-letter")).toMatchObject({ revision: 5, tags: ["remove", "letter"] });
		await db.update(tables.resume).set({ isLocked: true }).where(eq(tables.resume.id, resume.id));
		const full = Array.from({ length: 20 }, (_, i) => String(i));
		await db.update(tables.coverLetter).set({ tags: full }).where(eq(tables.coverLetter.id, letter.id));
		expect(await service.editTags({ ...selection, added: ["overflow"], removed: [] })).toEqual({ updated: 0 });
		expect(await service.editTags({ ...selection, added: [], removed: ["0"] })).toEqual({ updated: 1 });
		const [row] = await db.select().from(tables.coverLetter).where(eq(tables.coverLetter.id, letter.id));
		expect(row).toMatchObject({ revision: 7, tags: full.slice(1) });
	});

	it("locks a selection once, advances both revisions and trashes only unlocked, owned documents", async () => {
		const db = getDb();
		const revision = new Date(Date.now() + 1000);
		await db.update(tables.resume).set({ updatedAt: revision }).where(eq(tables.resume.id, "alice-active"));
		await db.update(tables.coverLetter).set({ trashedAt: null, revision: 3 });
		const resume = { type: "resume" as const, id: "alice-active" };
		const letter = { type: "letter" as const, id: "alice-letter" };
		const selection = {
			userId: "alice",
			documents: [resume, letter, resume, { ...resume, id: "alice-trashed-1" }, { ...letter, id: "bob-letter" }],
		};
		const { publishResumeUpdated } = await import("../resume/events");
		const published = vi.mocked(publishResumeUpdated);
		published.mockClear();
		const result = await service.setLockedMany({ ...selection, isLocked: true });
		expect(result.documents).toEqual([resume, letter]);
		expect((await service.setLockedMany({ ...selection, isLocked: true })).documents).toEqual([]);
		expect((await service.trashMany(selection)).documents).toEqual([]);
		const [current] = await db.select().from(tables.resume).where(eq(tables.resume.id, resume.id));
		expect(current?.isLocked).toBe(true);
		expect(current?.updatedAt.getTime()).toBeGreaterThan(revision.getTime());
		expect(published).toHaveBeenCalledOnce();
		expect(published.mock.calls[0]?.[0]).toEqual([
			{
				type: "resume.updated",
				userId: "alice",
				resumeId: resume.id,
				mutation: "lock",
				updatedAt: current?.updatedAt.toISOString(),
			},
		]);
		const letters = await db.select().from(tables.coverLetter);
		expect(letters.find((item) => item.id === letter.id)).toMatchObject({ isLocked: true, revision: 4 });
		expect(letters.find((item) => item.id === "bob-letter")).toMatchObject({ isLocked: false, revision: 3 });
		await service.setLockedMany({ ...selection, documents: [letter], isLocked: false });
		expect((await service.trashMany(selection)).documents).toEqual([letter]);
		expect((await service.trashMany(selection)).documents).toEqual([]);
		expect(published).toHaveBeenCalledOnce();
		await service.setLockedMany({ ...selection, documents: [resume], isLocked: false });
		expect((await service.trashMany(selection)).documents).toEqual([resume]);
		expect((await service.restoreMany({ userId: "alice", documents: [resume, letter] })).restored).toBe(2);
	});

	it("archives and unarchives selected documents in batches, skipping Trash and other accounts", async () => {
		await getDb().update(tables.coverLetter).set({ trashedAt: null }).where(eq(tables.coverLetter.id, "alice-letter"));
		const archived = await service.archiveMany({
			userId: "alice",
			documents: [
				{ type: "resume", id: "alice-active" },
				{ type: "resume", id: "alice-trashed-1" },
				{ type: "resume", id: "bob-trashed" },
				{ type: "letter", id: "alice-letter" },
				{ type: "letter", id: "bob-letter" },
			],
		});
		// The answer names what this request archived, so Undo puts back only those.
		expect(archived).toEqual({
			archived: 2,
			documents: [
				{ type: "resume", id: "alice-active" },
				{ type: "letter", id: "alice-letter" },
			],
		});
		const again = await service.archiveMany({
			userId: "alice",
			documents: [{ type: "resume", id: "alice-active" }],
		});
		expect(again).toEqual({ archived: 0, documents: [] });
		const [letter] = await getDb()
			.select({ archivedAt: tables.coverLetter.archivedAt, revision: tables.coverLetter.revision })
			.from(tables.coverLetter)
			.where(eq(tables.coverLetter.id, "alice-letter"));
		expect(letter?.archivedAt).not.toBeNull();
		expect(letter?.revision).toBe(2);
		const [trashed] = await getDb()
			.select({ archivedAt: tables.resume.archivedAt })
			.from(tables.resume)
			.where(eq(tables.resume.id, "alice-trashed-1"));
		expect(trashed?.archivedAt).toBeNull();

		// Trash takes a document out of Archive, so restoring it brings it back to the library.
		await service.trash({ userId: "alice", type: "letter", id: "alice-letter" });
		const [moved] = await getDb()
			.select({ archivedAt: tables.coverLetter.archivedAt, trashedAt: tables.coverLetter.trashedAt })
			.from(tables.coverLetter)
			.where(eq(tables.coverLetter.id, "alice-letter"));
		expect(moved?.archivedAt).toBeNull();
		expect(moved?.trashedAt).not.toBeNull();

		const unarchived = await service.unarchiveMany({
			userId: "alice",
			documents: [
				{ type: "resume", id: "alice-active" },
				{ type: "letter", id: "alice-letter" },
			],
		});
		expect(unarchived).toEqual({ unarchived: 1 });
	});

	it("permanently deletes selected Trash documents, preserves active ones, and keeps submitted history rows", async () => {
		await getDb()
			.insert(tables.resumeVersion)
			.values({
				id: "sent-version",
				resumeId: "alice-trashed-1",
				userId: "alice",
				kind: "sent",
				data: structuredClone(defaultResumeData),
			});
		await getDb().insert(tables.application).values({
			id: "submitted",
			userId: "alice",
			company: "Orbital",
			role: "Engineer",
			status: "applied",
			resumeId: "alice-trashed-1",
			sentResumeVersionId: "sent-version",
			sentCheckScore: 82,
		});
		await getDb().insert(tables.application).values({
			id: "active-job",
			userId: "alice",
			company: "Lumen",
			role: "Designer",
			resumeId: "alice-active",
		});
		putResumeFiles("alice", "alice-trashed-1");

		const result = await service.purgeMany({
			userId: "alice",
			documents: [
				{ type: "resume", id: "alice-trashed-1" },
				{ type: "resume", id: "alice-active" },
				{ type: "resume", id: "bob-trashed" },
				{ type: "letter", id: "alice-letter" },
			],
		});

		expect(result).toEqual({ deleted: 2, skipped: 2 });
		const [active] = await getDb().select().from(tables.resume).where(eq(tables.resume.id, "alice-active"));
		expect(active).toBeDefined();
		const [foreign] = await getDb().select().from(tables.resume).where(eq(tables.resume.id, "bob-trashed"));
		expect(foreign).toBeDefined();
		expect(await getDb().select().from(tables.resume).where(eq(tables.resume.id, "alice-trashed-1"))).toHaveLength(0);
		expect(
			await getDb().select().from(tables.coverLetter).where(eq(tables.coverLetter.id, "alice-letter")),
		).toHaveLength(0);

		const [submitted] = await getDb().select().from(tables.application).where(eq(tables.application.id, "submitted"));
		expect(submitted).toMatchObject({ resumeId: null, sentResumeVersionId: null, sentCheckScore: 82 });
		const [activeJob] = await getDb().select().from(tables.application).where(eq(tables.application.id, "active-job"));
		expect(activeJob?.resumeId).toBe("alice-active");
		expect(
			await getDb().select().from(tables.resumeVersion).where(eq(tables.resumeVersion.id, "sent-version")),
		).toHaveLength(0);
		expect(fixture.storageKeys.size).toBe(0);
	});

	it("keeps durable cleanup work when storage fails, then removes the private cache on retry", async () => {
		putResumeFiles("alice", "alice-trashed-1");
		fixture.failPrefixes.add("uploads/alice/screenshots/alice-trashed-1");
		fixture.failPrefixes.add("uploads/alice/pdfs/alice-trashed-1");

		const result = await service.purgeMany({
			userId: "alice",
			documents: [{ type: "resume", id: "alice-trashed-1" }],
		});

		expect(result).toEqual({ deleted: 1, skipped: 0 });
		expect(await getDb().select().from(tables.resume).where(eq(tables.resume.id, "alice-trashed-1"))).toHaveLength(0);
		expect(fixture.storageKeys.size).toBe(2);
		const failedJobs = await getDb()
			.select()
			.from(tables.storageCleanupJob)
			.where(eq(tables.storageCleanupJob.ownerId, "alice"));
		expect(failedJobs).toHaveLength(2);
		expect(failedJobs.every((job) => job.status === "pending" && job.lastError)).toBe(true);

		await getDb()
			.update(tables.storageCleanupJob)
			.set({ nextAttemptAt: new Date(0) })
			.where(eq(tables.storageCleanupJob.ownerId, "alice"));
		fixture.failPrefixes.clear();
		const summary = await runStorageCleanup({ ownerId: "alice", limit: 10 });

		expect(summary).toMatchObject({ completed: 2, failed: 0, partial: 0 });
		expect(fixture.storageKeys.size).toBe(0);
		expect(
			await getDb().select().from(tables.storageCleanupJob).where(eq(tables.storageCleanupJob.ownerId, "alice")),
		).toHaveLength(0);
	});

	it("retries only the objects left by a partial storage delete", async () => {
		putResumeFiles("alice", "alice-trashed-1");
		fixture.storageKeys.add("uploads/alice/pdfs/alice-trashed-1/older.pdf");
		fixture.partialPrefixes.add("uploads/alice/pdfs/alice-trashed-1");

		await service.purgeMany({ userId: "alice", documents: [{ type: "resume", id: "alice-trashed-1" }] });

		const [job] = await getDb()
			.select()
			.from(tables.storageCleanupJob)
			.where(eq(tables.storageCleanupJob.ownerId, "alice"));
		expect(job).toMatchObject({ status: "pending" });
		expect(job?.lastError).toContain("Partial storage delete");
		expect(fixture.storageKeys).toEqual(new Set(["uploads/alice/pdfs/alice-trashed-1/public-cache.pdf"]));

		await getDb()
			.update(tables.storageCleanupJob)
			.set({ nextAttemptAt: new Date(0) });
		fixture.partialPrefixes.clear();
		await runStorageCleanup({ ownerId: "alice", limit: 10 });

		expect(fixture.storageKeys.size).toBe(0);
		expect(
			await getDb().select().from(tables.storageCleanupJob).where(eq(tables.storageCleanupJob.ownerId, "alice")),
		).toHaveLength(0);
	});

	it("lets two cleanup workers share the queue without deleting a prefix twice", async () => {
		putResumeFiles("alice", "alice-trashed-1");
		fixture.failPrefixes.add("uploads/alice/screenshots/alice-trashed-1");
		fixture.failPrefixes.add("uploads/alice/pdfs/alice-trashed-1");
		await service.purgeMany({ userId: "alice", documents: [{ type: "resume", id: "alice-trashed-1" }] });
		await getDb()
			.update(tables.storageCleanupJob)
			.set({ nextAttemptAt: new Date(0) })
			.where(eq(tables.storageCleanupJob.ownerId, "alice"));
		fixture.failPrefixes.clear();

		const [first, second] = await Promise.all([
			runStorageCleanup({ ownerId: "alice", limit: 10 }),
			runStorageCleanup({ ownerId: "alice", limit: 10 }),
		]);

		expect(first.completed + second.completed + first.missing + second.missing).toBe(2);
		expect(fixture.storageKeys.size).toBe(0);
	});

	it("fences a stale worker so it cannot revive the newer worker's abandoned decision", async () => {
		const storageKey = "uploads/alice/pdfs/stale-cache.pdf";
		fixture.storageKeys.add(storageKey);
		const release = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		fixture.holds.set(storageKey, {
			promise: release.promise,
			release: release.resolve,
			started: started.promise,
			resolveStarted: started.resolve,
		});
		await getDb()
			.insert(tables.storageCleanupJob)
			.values({
				id: "stale-job",
				ownerId: "alice",
				storageKey,
				attempts: 6,
				nextAttemptAt: new Date(0),
			});

		const workerA = runStorageCleanup({ ownerId: "alice", limit: 1 });
		await started.promise;
		const [claimedByA] = await getDb()
			.select()
			.from(tables.storageCleanupJob)
			.where(eq(tables.storageCleanupJob.id, "stale-job"));
		expect(claimedByA).toMatchObject({ attempts: 7, status: "pending" });
		expect(claimedByA?.claimToken).toBeTruthy();

		await getDb()
			.update(tables.storageCleanupJob)
			.set({ nextAttemptAt: new Date(0) })
			.where(eq(tables.storageCleanupJob.id, "stale-job"));
		fixture.failPrefixes.add(storageKey);
		const workerB = await runStorageCleanup({ ownerId: "alice", limit: 1 });
		expect(workerB.abandoned).toBe(1);

		release.resolve();
		await workerA;
		const [after] = await getDb()
			.select()
			.from(tables.storageCleanupJob)
			.where(eq(tables.storageCleanupJob.id, "stale-job"));
		expect(after).toMatchObject({ attempts: 8, status: "abandoned", claimToken: null });
		expect(after?.lastError).toContain("storage unavailable");
	});

	it("survives actual account deletion and removes the account prefix after storage recovers", async () => {
		putResumeFiles("alice", "alice-trashed-1");
		fixture.failPrefixes.add("uploads/alice/screenshots/alice-trashed-1");
		fixture.failPrefixes.add("uploads/alice/pdfs/alice-trashed-1");
		await service.purgeMany({ userId: "alice", documents: [{ type: "resume", id: "alice-trashed-1" }] });
		expect(
			await getDb().select().from(tables.storageCleanupJob).where(eq(tables.storageCleanupJob.ownerId, "alice")),
		).toHaveLength(2);

		fixture.failPrefixes.add("uploads/alice");
		const { authService } = await import("../auth/service");
		await authService.deleteAccount({ userId: "alice" });

		expect(await getDb().select().from(tables.user).where(eq(tables.user.id, "alice"))).toHaveLength(0);
		const jobs = await getDb()
			.select()
			.from(tables.storageCleanupJob)
			.where(eq(tables.storageCleanupJob.ownerId, "alice"));
		expect(jobs).toHaveLength(1);
		expect(jobs[0]).toMatchObject({ storageKey: "uploads/alice", status: "pending" });
		expect(fixture.storageKeys.size).toBe(2);

		fixture.failPrefixes.clear();
		await getDb()
			.update(tables.storageCleanupJob)
			.set({ nextAttemptAt: new Date(0) })
			.where(eq(tables.storageCleanupJob.ownerId, "alice"));
		const summary = await runStorageCleanup({ ownerId: "alice", limit: 10 });
		expect(summary.completed).toBe(1);
		expect(fixture.storageKeys.size).toBe(0);
		expect(
			await getDb().select().from(tables.storageCleanupJob).where(eq(tables.storageCleanupJob.ownerId, "alice")),
		).toHaveLength(0);
	});

	it("holds account deletion behind an authorized upload and refuses publication after the owner is gone", async () => {
		const { uploadFile } = await import("../storage/service");
		const { authService } = await import("../auth/service");
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		fixture.uploadHold = { started: started.resolve, promise: release.promise };
		const upload = uploadFile({ userId: "alice", data: new Uint8Array([1]), contentType: "application/pdf" });
		await started.promise;
		const deletion = authService.deleteAccount({ userId: "alice" });
		try {
			await vi.waitFor(
				async () => {
					const { rows } = await admin.query(
						"SELECT count(*)::int AS count FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'",
						[schemaName],
					);
					expect(rows[0]?.count).toBeGreaterThan(0);
				},
				{ timeout: 2_000 },
			);
		} finally {
			release.resolve();
			await Promise.allSettled([upload, deletion]);
		}
		await Promise.all([upload, deletion]);
		expect(await getDb().select().from(tables.user).where(eq(tables.user.id, "alice"))).toHaveLength(0);
		expect(fixture.storageKeys.size).toBe(0);
		expect(await getDb().select().from(tables.storageCleanupJob)).toHaveLength(0);
		await expect(
			uploadFile({ userId: "alice", data: new Uint8Array([2]), contentType: "application/pdf" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(fixture.storageKeys.size).toBe(0);
	});

	it("does not copy pending or abandoned erasure prefixes when guest work changes owners", async () => {
		const { migrateUserStorage } = await import("../storage/service");
		const { linkAnonymousAccount, setAccountLinkHook } =
			await vi.importActual<typeof import("@reactive-resume/auth/config")>("@reactive-resume/auth/config");
		putResumeFiles("alice", "alice-trashed-1");
		const sibling = "uploads/alice/pdfs/alice-trashed-10/keep.pdf";
		const picture = "uploads/alice/pictures/profile.jpg";
		fixture.storageKeys.add(sibling);
		fixture.storageKeys.add(picture);
		for (const prefix of ["uploads/alice/screenshots/alice-trashed-1", "uploads/alice/pdfs/alice-trashed-1"])
			fixture.failPrefixes.add(prefix);
		await service.purgeMany({ userId: "alice", documents: [{ type: "resume", id: "alice-trashed-1" }] });
		await getDb()
			.update(tables.storageCleanupJob)
			.set({ status: "abandoned" })
			.where(eq(tables.storageCleanupJob.storageKey, "uploads/alice/pdfs/alice-trashed-1"));
		setAccountLinkHook(async ({ fromUserId, toUserId, excludedStoragePrefixes }) =>
			migrateUserStorage(fromUserId, toUserId, excludedStoragePrefixes),
		);
		try {
			await linkAnonymousAccount({ fromUserId: "alice", toUserId: "bob" });
		} finally {
			setAccountLinkHook();
		}
		await getDb().delete(tables.user).where(eq(tables.user.id, "alice"));
		fixture.failPrefixes.clear();
		await runStorageCleanup({ ownerId: "alice", limit: 10 });
		expect([...fixture.storageKeys]).toEqual(
			expect.arrayContaining([sibling.replace("/alice/", "/bob/"), picture.replace("/alice/", "/bob/")]),
		);
		expect([...fixture.storageKeys].some((key) => key.includes("/alice-trashed-1/"))).toBe(false);
		expect([...fixture.storageKeys].some((key) => key.startsWith("uploads/alice/"))).toBe(false);
		expect(await getDb().select().from(tables.storageCleanupJob)).toHaveLength(0);
	});

	it("stops automatic retries after the bounded attempt count and keeps the failure visible", async () => {
		putResumeFiles("alice", "alice-trashed-1");
		fixture.failPrefixes.add("uploads/alice/screenshots/alice-trashed-1");
		fixture.failPrefixes.add("uploads/alice/pdfs/alice-trashed-1");
		await service.purgeMany({ userId: "alice", documents: [{ type: "resume", id: "alice-trashed-1" }] });

		for (let attempt = 2; attempt <= 8; attempt += 1) {
			await getDb()
				.update(tables.storageCleanupJob)
				.set({ nextAttemptAt: new Date(0) });
			await runStorageCleanup({ ownerId: "alice", limit: 10 });
		}

		const abandoned = await getDb()
			.select()
			.from(tables.storageCleanupJob)
			.where(eq(tables.storageCleanupJob.ownerId, "alice"));
		expect(abandoned).toHaveLength(2);
		expect(abandoned.every((job) => job.status === "abandoned" && job.attempts === 8 && job.lastError)).toBe(true);

		fixture.failPrefixes.clear();
		await getDb()
			.update(tables.storageCleanupJob)
			.set({ nextAttemptAt: new Date(0) });
		await runStorageCleanup({ ownerId: "alice", limit: 10 });
		expect(fixture.storageKeys.size).toBe(2);
		expect(
			await getDb().select().from(tables.storageCleanupJob).where(eq(tables.storageCleanupJob.ownerId, "alice")),
		).toHaveLength(2);
	});

	it("treats a missing prefix as already cleaned, without leaving a retry job", async () => {
		await service.purgeMany({ userId: "alice", documents: [{ type: "resume", id: "alice-trashed-1" }] });

		expect(
			await getDb().select().from(tables.storageCleanupJob).where(eq(tables.storageCleanupJob.ownerId, "alice")),
		).toHaveLength(0);
	});

	it("does not let an in-flight public PDF render recreate a prefix after deletion", async () => {
		await getDb()
			.update(tables.resume)
			.set({ isPublic: true, slug: "public-resume" })
			.where(eq(tables.resume.id, "alice-active"));
		fixture.storageKeys.add("uploads/alice/pdfs/alice-active/public-old.pdf");
		fixture.storageKeys.add("uploads/alice/pdfs/alice-active/v2/pdf-old.pdf");
		const rendered = Promise.withResolvers<void>();
		const finishRender = Promise.withResolvers<void>();
		renderPdf.mockImplementationOnce(async () => {
			rendered.resolve();
			await finishRender.promise;
			return new File(["%PDF"], "resume.pdf", { type: "application/pdf" });
		});

		const pdf = createPublicResumePdf({
			username: `${schemaName}-alice`,
			slug: "public-resume",
			requestHeaders: new Headers(),
			trustedClient: "127.0.0.1",
		});
		await rendered.promise;
		try {
			await service.trash({ userId: "alice", type: "resume", id: "alice-active" });
			// Make the Trash timestamp strictly older than the purge cutoff, even on a fast database.
			await getDb().update(tables.resume).set({ trashedAt: trashedAt() }).where(eq(tables.resume.id, "alice-active"));
			const purged = await service.purgeMany({ userId: "alice", documents: [{ type: "resume", id: "alice-active" }] });
			expect(purged).toEqual({ deleted: 1, skipped: 0 });
		} finally {
			finishRender.resolve();
		}
		const result = await pdf;

		expect(await result.body?.text()).toBe("%PDF");
		expect([...fixture.storageKeys]).toHaveLength(0);
		expect(
			await getDb().select().from(tables.storageCleanupJob).where(eq(tables.storageCleanupJob.ownerId, "alice")),
		).toHaveLength(0);
	});

	it("empties every one of this account's trashed documents without loading their IDs on the client", async () => {
		await getDb()
			.insert(tables.resume)
			.values(
				Array.from({ length: 12 }, (_, index) => ({
					id: `alice-bulk-${index}`,
					userId: "alice",
					name: `Bulk ${index}`,
					slug: `bulk-${index}`,
					trashedAt: trashedAt(),
					data: structuredClone(defaultResumeData),
				})),
			);

		const result = await service.emptyTrash({ userId: "alice" });

		expect(result.deleted).toBe(15);
		const aliceTrash = await getDb()
			.select({ id: tables.resume.id })
			.from(tables.resume)
			.where(eq(tables.resume.userId, "alice"));
		expect(aliceTrash.map((row) => row.id)).toEqual(["alice-active"]);
		const bobTrash = await getDb().select().from(tables.resume).where(eq(tables.resume.userId, "bob"));
		expect(bobTrash.map((row) => row.id)).toEqual(["bob-trashed"]);
		const bobLetters = await getDb().select().from(tables.coverLetter).where(eq(tables.coverLetter.userId, "bob"));
		expect(bobLetters.map((row) => row.id)).toEqual(["bob-letter"]);
	});

	it("keeps large Empty Trash work bounded after the immediate cleanup pass", async () => {
		await getDb()
			.insert(tables.resume)
			.values(
				Array.from({ length: 150 }, (_, index) => ({
					id: `alice-scale-${index}`,
					userId: "alice",
					name: `Scale ${index}`,
					slug: `scale-${index}`,
					trashedAt: trashedAt(),
					data: structuredClone(defaultResumeData),
				})),
			);

		const result = await service.emptyTrash({ userId: "alice" });
		expect(result.deleted).toBe(153);
		const remaining = await getDb()
			.select()
			.from(tables.storageCleanupJob)
			.where(eq(tables.storageCleanupJob.ownerId, "alice"));
		expect(remaining).toHaveLength(104);
		expect(remaining.every((job) => job.status === "pending")).toBe(true);

		const summary = await runStorageCleanup({ ownerId: "alice", limit: 200 });
		expect(summary.missing).toBe(104);
		expect(
			await getDb().select().from(tables.storageCleanupJob).where(eq(tables.storageCleanupJob.ownerId, "alice")),
		).toHaveLength(0);
	}, 30_000);

	it("skips a selected document restored or purged by another request instead of failing the batch", async () => {
		await service.restoreMany({ userId: "alice", documents: [{ type: "resume", id: "alice-trashed-2" }] });
		await service.purgeMany({ userId: "alice", documents: [{ type: "resume", id: "alice-trashed-1" }] });

		const result = await service.purgeMany({
			userId: "alice",
			documents: [
				{ type: "resume", id: "alice-trashed-1" },
				{ type: "resume", id: "alice-trashed-2" },
			],
		});

		expect(result).toEqual({ deleted: 0, skipped: 2 });
		const [restored] = await getDb().select().from(tables.resume).where(eq(tables.resume.id, "alice-trashed-2"));
		expect(restored).toBeDefined();
	});
	it("keeps Last edited on content edits while every change still moves updatedAt and the save fence", async () => {
		await seed();
		const db = getDb();
		const alice = (ref: { type: "resume" | "letter"; id: string }) => ({ ...ref, userId: "alice" });
		const resumeRef = alice({ type: "resume", id: "alice-active" });
		const letterRef = alice({ type: "letter", id: "alice-letter" });
		await service.restore(letterRef);
		const past = new Date("2026-01-01T00:00:00Z");
		await db.update(tables.resume).set({ editedAt: past, updatedAt: past }).where(eq(tables.resume.id, "alice-active"));
		await db
			.update(tables.coverLetter)
			.set({ editedAt: past, updatedAt: past })
			.where(eq(tables.coverLetter.id, "alice-letter"));
		const read = async () => {
			const [resume] = await db.select().from(tables.resume).where(eq(tables.resume.id, "alice-active"));
			const [letter] = await db.select().from(tables.coverLetter).where(eq(tables.coverLetter.id, "alice-letter"));
			if (!resume || !letter) throw new Error("Seeded documents are missing.");
			return { resume, letter };
		};

		// Details: tags, rename, lock and unlock, Trash and restore, and the share switch.
		await service.setTags({ ...resumeRef, tags: ["design"] });
		await service.setTags({ ...letterRef, tags: ["design"] });
		await service.rename({ ...resumeRef, name: "Renamed" });
		await service.rename({ ...letterRef, name: "Renamed letter" });
		await service.setLocked({ ...resumeRef, isLocked: true });
		await service.setLocked({ ...resumeRef, isLocked: false });
		await service.setLocked({ ...letterRef, isLocked: true });
		await service.setLocked({ ...letterRef, isLocked: false });
		await service.trash(resumeRef);
		await service.restore(resumeRef);
		await db.update(tables.resume).set({ isPublic: true }).where(eq(tables.resume.id, "alice-active"));
		const details = await read();
		expect(details.resume.editedAt).toEqual(past);
		expect(details.letter.editedAt).toEqual(past);
		// updatedAt still moves, so a save from before these changes is still refused.
		expect(details.resume.updatedAt.getTime()).toBeGreaterThan(past.getTime());
		expect(details.letter.updatedAt.getTime()).toBeGreaterThan(past.getTime());
		const { resumeService } = await import("../resume/service");
		await expect(
			resumeService.update({ id: "alice-active", userId: "alice", name: "Stale", expectedUpdatedAt: past }),
		).rejects.toMatchObject({ code: "RESUME_VERSION_CONFLICT" });

		const listed = await service.list({
			userId: "alice",
			trashed: false,
			archived: false,
			type: "all",
			q: "",
			tags: [],
			public: false,
			sort: "edited",
		});
		expect(listed.items.find((row) => row.id === "alice-active")?.editedAt).toEqual(past);

		// Content: the resume's data, and the letter's text or recipient.
		const data = structuredClone(details.resume.data);
		data.basics.headline = "Staff engineer";
		await db.update(tables.resume).set({ data }).where(eq(tables.resume.id, "alice-active"));
		await db
			.update(tables.coverLetter)
			.set({ recipientCompany: "Northwind Labs" })
			.where(eq(tables.coverLetter.id, "alice-letter"));
		const content = await read();
		expect(content.resume.editedAt?.getTime()).toBeGreaterThan(past.getTime());
		expect(content.letter.editedAt?.getTime()).toBeGreaterThan(past.getTime());
		const after = await service.list({
			userId: "alice",
			trashed: false,
			archived: false,
			type: "letter",
			q: "",
			tags: [],
			public: false,
			sort: "edited",
		});
		expect(after.items[0]).toMatchObject({ id: "alice-letter", recipient: "Northwind Labs" });
		expect(after.items[0]?.editedAt).toEqual(content.letter.editedAt);
	}, 30_000);
	it("tells an open editor when the library renames, tags, trashes or restores a resume", async () => {
		await seed();
		const { publishResumeUpdated } = await import("../resume/events");
		const published = vi.mocked(publishResumeUpdated);
		const resumeRef = { userId: "alice", type: "resume" as const, id: "alice-active" };
		const revision = async () => {
			const [row] = await getDb()
				.select({ updatedAt: tables.resume.updatedAt })
				.from(tables.resume)
				.where(eq(tables.resume.id, "alice-active"));
			if (!row) throw new Error("Seeded resume is missing.");
			return row.updatedAt.toISOString();
		};
		const writes = [
			() => service.rename({ ...resumeRef, name: "Renamed" }),
			() => service.setTags({ ...resumeRef, tags: ["design"] }),
			() => service.trash(resumeRef),
			() => service.restore(resumeRef),
		];

		for (const write of writes) {
			published.mockClear();
			await write();
			// One event per write, carrying the revision the write left, as the editor's own saves publish.
			expect(published).toHaveBeenCalledTimes(1);
			expect(published).toHaveBeenCalledWith({
				type: "resume.updated",
				resumeId: "alice-active",
				userId: "alice",
				updatedAt: await revision(),
				mutation: "update",
			});
		}

		published.mockClear();
		await service.restoreMany({
			userId: "alice",
			documents: [
				{ type: "resume", id: "alice-trashed-1" },
				{ type: "letter", id: "alice-letter" },
			],
		});
		expect(published.mock.calls.flatMap(([events]) => events).map((event) => event.resumeId)).toEqual([
			"alice-trashed-1",
		]);

		// Letters have no update stream.
		published.mockClear();
		await service.rename({ userId: "alice", type: "letter", id: "alice-letter", name: "Renamed letter" });
		expect(published).not.toHaveBeenCalled();
	});
	it("sends a renamed account's old public links to its new username for 30 days, and only its own", async () => {
		await seed();
		const oldUsername = `${schemaName}-alice`;
		const newUsername = `${schemaName}-alice-new`;
		const db = getDb();
		await db.update(tables.resume).set({ isPublic: true }).where(eq(tables.resume.id, "alice-active"));
		await db
			.update(tables.user)
			.set({ username: newUsername, displayUsername: newUsername })
			.where(eq(tables.user.id, "alice"));
		const { loadPublicWebPage } = await import("../resume/web-page");
		const visit = (match: { username: string; slug: string } | { username: string; primary: true }) =>
			loadPublicWebPage({ match, requestHeaders: new Headers(), trustedClient: "test" });

		await expect(visit({ username: oldUsername, slug: "active" })).resolves.toEqual({
			status: "moved",
			username: newUsername,
			slug: "active",
			isPrimary: false,
			movedBy: "username",
		});
		await expect(visit({ username: oldUsername.toUpperCase(), slug: "active" })).resolves.toMatchObject({
			status: "moved",
		});
		// Another account never answers for a name it didn't release.
		await expect(visit({ username: `${schemaName}-bob`, slug: "active" })).resolves.toEqual({ status: "unavailable" });

		// The primary resume's short link moves to the new short link.
		await db.update(tables.resume).set({ isPrimary: true }).where(eq(tables.resume.id, "alice-active"));
		await expect(visit({ username: oldUsername, primary: true })).resolves.toEqual({
			status: "moved",
			username: newUsername,
			slug: "active",
			isPrimary: true,
			movedBy: "username",
		});

		// After 30 days the name is free for anyone, so the old links stop resolving to this account.
		await pool.query("UPDATE released_username SET released_at = now() - interval '31 days' WHERE username = $1", [
			oldUsername,
		]);
		await expect(visit({ username: oldUsername, slug: "active" })).resolves.toEqual({ status: "unavailable" });
	}, 30_000);
	it("names a second import of the same person apart from the first, ignoring Trash and other accounts", async () => {
		await seed();
		const { findFreeResumeName } = await import("../resume/slugs");
		const db = getDb();
		const add = (id: string, userId: string, name: string) =>
			db.insert(tables.resume).values({ id, userId, name, slug: id, data: structuredClone(defaultResumeData) });

		await expect(findFreeResumeName("alice", "Morgan Chen", "Engineering lead")).resolves.toBe("Morgan Chen");
		await add("first", "alice", "Morgan Chen");
		await add("bobs", "bob", "Morgan Chen — Engineering lead");
		await expect(findFreeResumeName("alice", "morgan chen", "Engineering lead")).resolves.toBe(
			"morgan chen — Engineering lead",
		);
		await add("second", "alice", "Morgan Chen — Engineering lead");
		await expect(findFreeResumeName("alice", "Morgan Chen", "Engineering lead")).resolves.toBe(
			"Morgan Chen — Engineering lead (2)",
		);
		await expect(findFreeResumeName("alice", "Morgan Chen")).resolves.toBe("Morgan Chen (2)");
		// A resume in Trash doesn't hold its name.
		await expect(findFreeResumeName("alice", "Trashed one")).resolves.toBe("Trashed one");
	}, 30_000);
});
