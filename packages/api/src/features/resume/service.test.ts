import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { DateFormatChoice } from "@reactive-resume/schema/resume/dates";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { withSavedMetadata } from "@reactive-resume/schema/resume/data";
import { setDateFormat, syncResumeDates } from "@reactive-resume/schema/resume/dates";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";

// The DB layer and side-effecting helpers are mocked; the branching in service.ts is what's under test.

const dbMock = vi.hoisted(() => ({
	select: vi.fn(),
	transaction: vi.fn(),
	update: vi.fn(),
}));
const proposalApplicationsMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../agent/proposal-applications", () => ({
	saveProposalApplications: proposalApplicationsMock,
	assertCurrentClientWrite: vi.fn(async () => undefined),
	CurrentClientRequired: class extends Error {},
}));
const compareMock = vi.hoisted(() => vi.fn());
const publishResumeUpdatedMock = vi.hoisted(() => vi.fn());
const grantResumeAccessMock = vi.hoisted(() => vi.fn());

vi.mock("../../middleware/rate-limit", async (original) => ({
	...(await original<typeof import("../../middleware/rate-limit")>()),
	consumeResumePasswordLimit: vi.fn(async () => true),
}));

vi.mock("../cover-letters/embedded", () => ({ adoptEmbeddedLetters: vi.fn(async () => undefined) }));
vi.mock("@reactive-resume/db/client", () => ({ db: dbMock }));
vi.mock("@reactive-resume/db/schema", () => ({
	resume: {
		id: "id",
		userId: "user_id",
		slug: "slug",
		name: "name",
		tags: "tags",
		data: "data",
		isPublic: "is_public",
		showDownloadButtons: "show_download_buttons",
		isLocked: "is_locked",
		password: "password",
		trashedAt: "trashed_at",
		archivedAt: "archived_at",
		updatedAt: "updated_at",
		createdAt: "created_at",
	},
	resumeStatistics: {
		resumeId: "resume_id",
		views: "views",
		downloads: "downloads",
		lastViewedAt: "last_viewed_at",
		lastDownloadedAt: "last_downloaded_at",
	},
	resumeStatisticsDaily: {
		resumeId: "resume_id",
		date: "date",
		views: "views",
		downloads: "downloads",
	},
	resumeVersion: {
		id: "id",
		resumeId: "resume_id",
		userId: "user_id",
		data: "data",
		createdAt: "created_at",
	},
	user: { id: "id", username: "username" },
}));
vi.mock("drizzle-orm", () => ({
	and: (...a: unknown[]) => a,
	arrayContains: (...a: unknown[]) => a,
	asc: (x: unknown) => x,
	desc: (x: unknown) => x,
	eq: (...a: unknown[]) => a,
	gte: (...a: unknown[]) => a,
	isNotNull: (...a: unknown[]) => a,
	isNull: (...a: unknown[]) => a,
	notInArray: (...a: unknown[]) => a,
	or: (...a: unknown[]) => a,
	sql: Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }), {
		join: (values: unknown[]) => values,
	}),
}));
// Live means neither in Trash nor in Archive; the marker keeps the flattened where clauses readable.
vi.mock("../documents/live", async (original) => ({
	...(await original<typeof import("../documents/live")>()),
	isLive: (table: { trashedAt: string; archivedAt: string }) => [table.trashedAt, table.archivedAt],
}));
vi.mock("bcryptjs", () => ({ hash: vi.fn(async () => "hashed-password"), compare: compareMock }));
vi.mock("./events", () => ({ publishResumeUpdated: publishResumeUpdatedMock }));
vi.mock("./access", () => ({
	grantResumeAccess: grantResumeAccessMock,
	hasResumeAccess: vi.fn(),
}));
vi.mock("../storage/service", () => ({
	getStorageService: () => ({ delete: vi.fn() }),
}));
const cleanupMock = vi.hoisted(() => ({
	enqueueStorageCleanup: vi.fn(),
	runStorageCleanup: vi.fn(async () => ({ completed: 0, missing: 0, failed: 0, partial: 0, abandoned: 0 })),
	reportStorageCleanupSummary: vi.fn(),
}));
vi.mock("../storage/cleanup", () => cleanupMock);
// Version history and slugs have their own tests; here they only need to be called at the right moments.
const versionHistoryMock = vi.hoisted(() => ({
	writeVersion: vi.fn(),
	saveSessionVersion: vi.fn(),
	getVersion: vi.fn(),
	listVersions: vi.fn(),
	renameVersion: vi.fn(),
	deleteVersion: vi.fn(),
}));
vi.mock("./version-history", () => versionHistoryMock);
const recordSlugChangeMock = vi.hoisted(() => vi.fn());
// The lookup by username and slug; its query is tested against real SQL in public-pdf.test.ts.
const findResumeMock = vi.hoisted(() => vi.fn());
const followNameWithSlugMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./slugs", () => ({
	checkSlug: vi.fn(),
	DEFAULT_SLUG_STEM: "resume",
	findFreeSlug: vi.fn(async () => "generated-slug"),
	followNameWithSlug: followNameWithSlugMock,
	findResume: findResumeMock,
	recordSlugChange: recordSlugChangeMock,
}));

const { resumeService } = await import("./service");
const { parseStoredResumeData } = await import("./resume-data-validation");

// A `db.update(...).set(...).where(...).returning(...)` chain that resolves to `rows`.
const createUpdateChain = (rows: unknown[]) => {
	const returning = vi.fn(() => Promise.resolve(rows));
	const where = vi.fn((_condition?: unknown) => ({ returning }));
	const set = vi.fn((_input: unknown) => ({ where }));
	return { chain: { set }, set, where, returning };
};

// A `db.select(...).from(...).where(...)` chain that resolves to `rows`.
const createSelectChain = (rows: unknown[]) => ({
	from: () => ({ where: () => Promise.resolve(rows) }),
});

const createLockedSelectChain = (rows: unknown[]) => {
	const forUpdate = vi.fn(() => Promise.resolve(rows));
	return {
		chain: { from: () => ({ where: () => ({ for: forUpdate }) }) },
		forUpdate,
	};
};

const createSemanticResumeData = (): ResumeData => {
	const data: ResumeData = structuredClone(defaultResumeData);
	data.metadata.stylesheet = {
		mode: "semantic",
		source: { languageVersion: 1, text: "@version 1;\n" },
	};
	return data;
};

const createResumeRow = (data: ResumeData, updatedAt = new Date()) => ({
	id: "r1",
	name: "Resume",
	slug: "resume",
	tags: [],
	data,
	aiOperationIds: [],
	isPublic: false,
	isLocked: false,
	updatedAt,
	hasPassword: false,
});

const createRestoreHarness = (currentData: ResumeData, restoredData: ResumeData) => {
	const currentRow = createResumeRow(currentData);
	dbMock.select.mockReturnValueOnce(createSelectChain([currentRow]));
	versionHistoryMock.getVersion.mockImplementationOnce(async () => ({
		data: parseStoredResumeData(restoredData),
		aiOperationIds: [],
	}));

	const lockedSelect = createLockedSelectChain([
		{
			data: currentData,
			isLocked: false,
			updatedAt: currentRow.updatedAt,
		},
	]);
	let persistedData: ResumeData | undefined;
	const returning = vi.fn(() =>
		Promise.resolve([createResumeRow(persistedData ?? restoredData, new Date("2026-01-02T00:00:00Z"))]),
	);
	const where = vi.fn(() => ({ returning }));
	const set = vi.fn((values: { data: ResumeData }) => {
		persistedData = values.data;
		return { where };
	});
	dbMock.transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) =>
		callback({ select: () => lockedSelect.chain, update: () => ({ set }) }),
	);
};

beforeEach(() => {
	dbMock.select.mockReset();
	proposalApplicationsMock.mockClear();
	dbMock.transaction.mockReset();
	dbMock.update.mockReset();
	compareMock.mockReset();
	publishResumeUpdatedMock.mockReset();
	grantResumeAccessMock.mockReset();
	for (const mock of Object.values(versionHistoryMock)) mock.mockReset();
	for (const mock of Object.values(cleanupMock)) mock.mockReset();
	cleanupMock.runStorageCleanup.mockResolvedValue({ completed: 0, missing: 0, failed: 0, partial: 0, abandoned: 0 });
	versionHistoryMock.writeVersion.mockResolvedValue({ id: "v" });
	versionHistoryMock.saveSessionVersion.mockResolvedValue(undefined);
	recordSlugChangeMock.mockReset();
	findResumeMock.mockReset();
	publishResumeUpdatedMock.mockResolvedValue(undefined);
});

describe("versions.restore", () => {
	it("saves the current state as Before restore first, then marks the restore", async () => {
		const currentData = createSemanticResumeData();
		const restoredData = createSemanticResumeData();
		restoredData.basics.name = "Restored";
		createRestoreHarness(currentData, restoredData);

		await resumeService.versions.restore({ resumeId: "r1", versionId: "v1", userId: "u1" });

		expect(versionHistoryMock.writeVersion.mock.calls.map(([, input]) => input.kind)).toEqual([
			"before-restore",
			"restored",
		]);
		expect(versionHistoryMock.writeVersion.mock.calls[0]?.[1].data).toEqual(currentData);
		expect(versionHistoryMock.saveSessionVersion).not.toHaveBeenCalled();
	});

	it("restores a version saved before the web page's custom CSS without the current stylesheet", async () => {
		const currentData = createSemanticResumeData();
		currentData.metadata.web = { showCredit: true, css: ".rr{}" };
		const restoredData = createSemanticResumeData();
		restoredData.metadata.web = { showCredit: false };
		createRestoreHarness(currentData, restoredData);

		const restored = await resumeService.versions.restore({ resumeId: "r1", versionId: "v1", userId: "u1" });

		expect(restored.data.metadata.web).toEqual({ showCredit: false, css: "" });
	});
});

describe("create", () => {
	it.each(["", "Invalid Slug@123!", "a".repeat(65)])(
		"rejects invalid explicit slug %s before persistence",
		async (slug) => {
			await expect(
				resumeService.create({ userId: "u1", name: "Resume", slug, tags: [], locale: "en-US" }),
			).rejects.toMatchObject({ code: "INVALID_SLUG", status: 400 });
			expect(dbMock.transaction).not.toHaveBeenCalled();
		},
	);
});

describe("update", () => {
	const updateHarness = (existing: { slug: string; updatedAt?: Date; data?: ResumeData }) => {
		const row = { ...createResumeRow(existing.data ?? defaultResumeData, existing.updatedAt), slug: existing.slug };
		const select = createLockedSelectChain([row]);
		const update = createUpdateChain([row]);
		const tx = { select: () => select.chain, update: () => update.chain };
		dbMock.transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => callback(tx));
		return { tx, update };
	};

	it.each(["stale", "current", "omitted"] as const)(
		"guards full saves against overwriting a newer version: %s timestamp",
		async (version) => {
			const updatedAt = new Date("2026-10-17T10:00:00.123Z");
			const { update } = updateHarness({ slug: "resume", updatedAt });
			const input = {
				id: "r1",
				userId: "u1",
				name: "Saved",
				...(version === "omitted"
					? {}
					: { expectedUpdatedAt: version === "stale" ? new Date(updatedAt.getTime() - 1) : updatedAt }),
			};

			if (version === "stale") {
				await expect(resumeService.update(input)).rejects.toMatchObject({
					code: "RESUME_VERSION_CONFLICT",
					status: 409,
					data: { updatedAt: "2026-10-17T10:00:00.123Z" },
				});
				expect(update.set).not.toHaveBeenCalled();
				expect(publishResumeUpdatedMock).not.toHaveBeenCalled();
			} else {
				await expect(resumeService.update(input)).resolves.toMatchObject({ id: "r1" });
				expect(update.set).toHaveBeenCalledWith({ name: "Saved", autoName: false });
				expect(followNameWithSlugMock).toHaveBeenCalledWith(expect.anything(), {
					userId: "u1",
					resumeId: "r1",
					name: "Saved",
				});
				expect(update.where).toHaveBeenCalledWith(
					expect.arrayContaining([
						["trashed_at", "archived_at"],
						["is_locked", false],
					]),
				);
			}
		},
	);

	it("sends metadata-only Undo decisions through the same version-guarded transaction", async () => {
		const updatedAt = new Date("2026-10-17T10:00:00.123Z");
		const { tx, update } = updateHarness({ slug: "resume", updatedAt });
		await resumeService.update({
			id: "r1",
			userId: "u1",
			expectedUpdatedAt: updatedAt,
			proposalApplications: { edit: false },
		});
		expect(update.set).toHaveBeenCalledWith({ updatedAt: expect.any(Date) });
		expect(proposalApplicationsMock).toHaveBeenCalledWith(tx, {
			userId: "u1",
			document: { kind: "resume", id: "r1" },
			applications: { edit: false },
			conflict: expect.any(Function),
		});
	});

	it("keeps the web page's saved CSS when an older app's save leaves it out, and clears it on an empty string", async () => {
		const saved = {
			...defaultResumeData,
			metadata: { ...defaultResumeData.metadata, web: { showCredit: true, css: ".rr{}" } },
		};
		const olderApp = { ...defaultResumeData, metadata: { ...defaultResumeData.metadata, web: { showCredit: false } } };

		const kept = updateHarness({ slug: "resume", data: saved });
		await resumeService.update({ id: "r1", userId: "u1", data: olderApp });
		expect(kept.update.set).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					metadata: expect.objectContaining({ web: { showCredit: false, css: ".rr{}" } }),
				}),
			}),
		);

		const cleared = updateHarness({ slug: "resume", data: saved });
		const clearing = { ...olderApp, metadata: { ...olderApp.metadata, web: { showCredit: false, css: "" } } };
		await resumeService.update({ id: "r1", userId: "u1", data: clearing });
		expect(cleared.update.set).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					metadata: expect.objectContaining({ web: { showCredit: false, css: "" } }),
				}),
			}),
		);
	});

	it("keeps the saved download file name when an older app's save leaves it out, and clears it on an empty string", async () => {
		const saved = { ...defaultResumeData, metadata: { ...defaultResumeData.metadata, fileName: "Jordan-Acme" } };
		const fileNameOf = (set: ReturnType<typeof updateHarness>["update"]["set"]) =>
			(set.mock.calls[0]?.[0] as { data?: ResumeData } | undefined)?.data?.metadata.fileName;

		const kept = updateHarness({ slug: "resume", data: saved });
		await resumeService.update({ id: "r1", userId: "u1", data: defaultResumeData });
		expect(fileNameOf(kept.update.set)).toBe("Jordan-Acme");

		const cleared = updateHarness({ slug: "resume", data: saved });
		const clearing = { ...defaultResumeData, metadata: { ...defaultResumeData.metadata, fileName: "" } };
		await resumeService.update({ id: "r1", userId: "u1", data: clearing });
		expect(fileNameOf(cleared.update.set)).toBe("");
	});

	it("keeps saved company descriptions when an older app's save leaves them out, and clears them on an empty string", async () => {
		const withDescription = (companyDescription?: string): ResumeData => {
			const data = structuredClone(defaultResumeData);
			const item = {
				id: "studio",
				hidden: false,
				company: "Kettle",
				position: "Designer",
				location: "",
				period: "",
				website: { url: "", label: "", inlineLink: false },
				description: "",
				roles: [],
				...(companyDescription === undefined ? {} : { companyDescription }),
			};
			data.sections.experience.items = [item];
			data.customSections = [
				{ ...data.sections.experience, id: "more", type: "experience", items: [{ ...item, id: "custom" }] },
			];
			return data;
		};
		const descriptionsOf = (set: ReturnType<typeof updateHarness>["update"]["set"]) => {
			const data = (set.mock.calls[0]?.[0] as { data?: ResumeData } | undefined)?.data;
			return [...(data?.sections.experience.items ?? []), ...(data?.customSections[0]?.items ?? [])].map(
				(item) => (item as { companyDescription?: string }).companyDescription,
			);
		};

		const kept = updateHarness({ slug: "resume", data: withDescription("Design studio") });
		await resumeService.update({ id: "r1", userId: "u1", data: withDescription() });
		expect(descriptionsOf(kept.update.set)).toEqual(["Design studio", "Design studio"]);

		const cleared = updateHarness({ slug: "resume", data: withDescription("Design studio") });
		await resumeService.update({ id: "r1", userId: "u1", data: withDescription("") });
		expect(descriptionsOf(cleared.update.set)).toEqual(["", ""]);
	});

	describe("compact dates (03/22)", () => {
		const withDates = (choice: DateFormatChoice): ResumeData => {
			const data = parseStoredResumeData(structuredClone(sampleResumeData));
			setDateFormat(data.metadata.page, choice);
			syncResumeDates(data);
			return data;
		};
		const save = async (saved: ResumeData, data: ResumeData) => {
			const { update } = updateHarness({ slug: "resume", data: saved });
			await resumeService.update({ id: "r1", userId: "u1", data });
			const written = (update.set.mock.calls[0]?.[0] as { data?: ResumeData } | undefined)?.data;
			if (!written) throw new Error("Nothing was saved.");
			return { page: written.metadata.page, entry: written.sections.experience.items[0] };
		};
		const saved = withDates("compact");
		const entry = saved.sections.experience.items[0];

		it("stay when an older app's save leaves the setting out, with the text printed to match", async () => {
			// What an older app sends: it drops the field it doesn't know and prints plain numeric dates.
			const olderApp = withDates("numeric");
			const written = await save(saved, olderApp);
			expect(olderApp.sections.experience.items[0]?.period).toMatch(/^\d\d\/\d{4}/);
			expect(written.page).toMatchObject({ dateFormat: "numeric", shortYear: true });
			expect(written.entry).toMatchObject({ period: entry?.period, dates: entry?.dates });
			expect(written.entry?.period).toMatch(/^\d\d\/\d\d /);
		});

		it.each(["short", "numeric"] as const)("turn off when a current app switches to %s dates", async (choice) => {
			const written = await save(saved, withSavedMetadata(withDates(choice)));
			expect(written.page.dateFormat).toBe(choice);
			expect(written.page).not.toHaveProperty("shortYear");
			expect(written.entry).toMatchObject({
				period: withDates(choice).sections.experience.items[0]?.period,
				dates: entry?.dates,
			});
		});

		it("turn off when an older app switches to another format", async () => {
			expect((await save(saved, withDates("long"))).page).not.toHaveProperty("shortYear");
		});

		it("turn on from a current app, and leave resumes that don't use them without the field", async () => {
			expect((await save(withDates("numeric"), withSavedMetadata(saved))).page.shortYear).toBe(true);
			const numeric = await save(withDates("numeric"), withSavedMetadata(withDates("numeric")));
			expect(numeric.page).not.toHaveProperty("shortYear");
		});
	});

	it("restores a version saved before the download file name without the current name", async () => {
		const currentData = createSemanticResumeData();
		currentData.metadata.fileName = "Jordan-Acme";
		createRestoreHarness(currentData, createSemanticResumeData());

		const restored = await resumeService.versions.restore({ resumeId: "r1", versionId: "v1", userId: "u1" });

		expect(restored.data.metadata.fileName).toBe("");
	});

	it("keeps the old address as a redirect when the slug changes", async () => {
		const { tx, update } = updateHarness({ slug: "old-address" });

		await resumeService.update({ id: "r1", userId: "u1", slug: "new-address" });

		expect(recordSlugChangeMock).toHaveBeenCalledWith(tx, {
			userId: "u1",
			resumeId: "r1",
			from: "old-address",
			to: "new-address",
		});
		// An address chosen by hand stops following the name.
		expect(update.set).toHaveBeenCalledWith({ slug: "new-address", autoSlug: false });
	});

	it.each(["Legacy_Slug", "a".repeat(70)])(
		"rejects invalid new addresses but accepts unchanged legacy %s",
		async (legacySlug) => {
			updateHarness({ slug: legacySlug });
			await expect(resumeService.update({ id: "r1", userId: "u1", slug: "Not Valid" })).rejects.toMatchObject({
				code: "INVALID_SLUG",
				status: 400,
			});

			updateHarness({ slug: "old-slug" });
			await expect(resumeService.update({ id: "r1", userId: "u1", slug: "a".repeat(65) })).rejects.toMatchObject({
				code: "INVALID_SLUG",
				status: 400,
			});

			const { update } = updateHarness({ slug: legacySlug });
			await resumeService.update({ id: "r1", userId: "u1", name: "Renamed", slug: legacySlug });
			// A name typed by hand also ends automatic naming.
			expect(update.set).toHaveBeenCalledWith({ name: "Renamed", autoName: false, slug: legacySlug, autoSlug: false });
			// The given address wins over following the new name.
			expect(followNameWithSlugMock).not.toHaveBeenCalled();
			expect(recordSlugChangeMock).not.toHaveBeenCalled();
		},
	);

	it("rejects an update without any fields before opening a transaction", async () => {
		await expect(resumeService.update({ id: "r1", userId: "u1" })).rejects.toMatchObject({
			code: "BAD_REQUEST",
			status: 400,
			message: "Provide at least one field to update.",
		});
		await expect(
			resumeService.update({
				id: "r1",
				userId: "u1",
				expectedUpdatedAt: new Date(),
				sessionId: "session-1",
				proposalSafety: "v1",
				proposalApplications: {},
			}),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			status: 400,
			message: "Provide at least one field to update.",
		});
		expect(dbMock.transaction).not.toHaveBeenCalled();
		expect(publishResumeUpdatedMock).not.toHaveBeenCalled();
	});

	it("throws RESUME_LOCKED when the pre-read reports the resume is locked", async () => {
		const select = createLockedSelectChain([{ data: defaultResumeData, isLocked: true, updatedAt: new Date() }]);
		dbMock.transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) =>
			callback({ select: () => select.chain }),
		);

		await expect(resumeService.update({ id: "r1", userId: "u1", name: "New" })).rejects.toMatchObject({
			code: "RESUME_LOCKED",
			status: 403,
		});
		expect(select.forUpdate).toHaveBeenCalledWith("update");
	});

	it("does not update a resume in Trash", async () => {
		const selectWhere = vi.fn((_condition: unknown) => ({ for: vi.fn(() => Promise.resolve([])) }));
		const update = createUpdateChain([]);
		const tx = { select: () => ({ from: () => ({ where: selectWhere }) }), update: () => update.chain };
		dbMock.transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => callback(tx));

		await expect(resumeService.update({ id: "r1", userId: "u1", name: "Updated" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(selectWhere.mock.calls[0]?.[0]).toContainEqual(["trashed_at", "archived_at"]);
		expect(update.set).not.toHaveBeenCalled();
	});
});

describe("patch", () => {
	const createPatchTx = (existing: { data: ResumeData; isLocked: boolean; updatedAt: Date }) => {
		const lockedSelect = createLockedSelectChain([existing]);
		const row = createResumeRow(existing.data, existing.updatedAt);
		const update = createUpdateChain([row]);
		update.returning.mockImplementation(() => {
			const written = update.set.mock.calls.at(-1)?.[0] as { data: ResumeData };
			return Promise.resolve([{ ...row, data: written.data }]);
		});
		const versionSelect = {
			from: () => ({ where: () => ({ orderBy: () => ({ limit: () => [] }) }) }),
		};
		const tx = {
			select: vi.fn().mockReturnValueOnce(lockedSelect.chain).mockReturnValueOnce(versionSelect),
			update: vi.fn(() => update.chain),
			insert: vi.fn(() => ({ values: vi.fn(() => Promise.resolve()) })),
			delete: vi.fn(() => ({ where: vi.fn(() => Promise.resolve()) })),
		};

		return { tx, update };
	};

	it.each([["/metadata/page/marginX", 500]] as const)(
		"rejects an invalid patch at %s atomically",
		async (path, value) => {
			const data = structuredClone(defaultResumeData);
			data.metadata.page.marginX = 40;
			const before = structuredClone(data);
			const { tx, update } = createPatchTx({ data, isLocked: false, updatedAt: new Date() });
			await expect(
				resumeService.patchInTransaction(tx as never, {
					id: "r1",
					userId: "u1",
					operations: [
						{ op: "replace", path: "/basics/name", value: "Must not persist" },
						{ op: "replace", path, value },
					],
				}),
			).rejects.toMatchObject({ code: "INVALID_PATCH_OPERATIONS", status: 400 });
			expect(update.set).not.toHaveBeenCalled();
			expect(tx.insert).not.toHaveBeenCalled();
			expect(data).toEqual(before);
		},
	);

	it("drops the two-digit year setting when a patch moves to another date format", async () => {
		const data = parseStoredResumeData(structuredClone(sampleResumeData));
		setDateFormat(data.metadata.page, "compact");
		const { tx, update } = createPatchTx({ data, isLocked: false, updatedAt: new Date() });

		await resumeService.patchInTransaction(tx as never, {
			id: "r1",
			userId: "u1",
			operations: [{ op: "replace", path: "/metadata/page/dateFormat", value: "long" }],
		});

		const written = update.set.mock.calls[0]?.[0] as { data: ResumeData };
		expect(written.data.metadata.page.dateFormat).toBe("long");
		expect(written.data.metadata.page).not.toHaveProperty("shortYear");
	});

	it("normalizes stored legacy data before validating newly submitted patch values", async () => {
		const data = structuredClone(defaultResumeData);
		data.metadata.page.marginX = 500;
		const { tx, update } = createPatchTx({ data, isLocked: false, updatedAt: new Date() });
		await resumeService.patchInTransaction(tx as never, {
			id: "r1",
			userId: "u1",
			operations: [{ op: "replace", path: "/basics/name", value: "Ada" }],
		});
		expect(update.set).toHaveBeenCalledWith({
			data: expect.objectContaining({
				basics: expect.objectContaining({ name: "Ada" }),
				metadata: expect.objectContaining({ page: expect.objectContaining({ marginX: 14 }) }),
			}),
		});
		expect(update.where).toHaveBeenCalledWith(
			expect.arrayContaining([
				["trashed_at", "archived_at"],
				["is_locked", false],
			]),
		);
	});

	it.each([
		{
			name: "path",
			operation: { op: "add" as const, path: "/metadata/~2stylesheet", value: "invalid escape" },
		},
		{
			name: "from",
			operation: {
				op: "copy" as const,
				from: "/metadata/notes~",
				path: "/metadata/notes",
			},
		},
	])("rejects malformed JSON Pointer escapes in $name before applying", async ({ operation }) => {
		const data = createSemanticResumeData();
		const { tx, update } = createPatchTx({
			data,
			isLocked: false,
			updatedAt: new Date(),
		});

		const error = await resumeService
			.patchInTransaction(tx as never, {
				id: "r1",
				userId: "u1",
				operations: [operation],
			})
			.catch((caught: unknown) => caught);

		expect(error).toMatchObject({
			code: "INVALID_PATCH_OPERATIONS",
			message: expect.stringContaining("valid JSON Pointer"),
		});
		expect((error as { data: unknown }).data).toEqual({ index: 0, operation });
		expect(update.set).not.toHaveBeenCalled();
	});

	it("does not patch a resume in Trash", async () => {
		const selectWhere = vi.fn((_condition: unknown) => ({ for: vi.fn(() => Promise.resolve([])) }));
		const tx = {
			select: vi.fn(() => ({ from: () => ({ where: selectWhere }) })),
			update: vi.fn(),
		};

		await expect(
			resumeService.patchInTransaction(tx as never, {
				id: "r1",
				userId: "u1",
				operations: [{ op: "replace", path: "/basics/name", value: "Ada" }],
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(selectWhere.mock.calls[0]?.[0]).toContainEqual(["trashed_at", "archived_at"]);
		expect(tx.update).not.toHaveBeenCalled();
	});
});

describe("verifyPassword", () => {
	it("charges aliases and username casing to the canonical resume before password work", async () => {
		const { consumeResumePasswordLimit } = await import("../../middleware/rate-limit");
		findResumeMock.mockResolvedValue({ id: "canonical", password: "hash" });
		compareMock.mockResolvedValue(false);
		for (const [username, slug] of [
			["ada", "current"],
			["ADA", "historical"],
		]) {
			await expect(
				resumeService.verifyPassword({
					username: username ?? "",
					slug: slug ?? "",
					password: "wrong",
					trustedClient: "trusted-client",
				}),
			).rejects.toMatchObject({ code: "INVALID_PASSWORD" });
			expect(consumeResumePasswordLimit).toHaveBeenLastCalledWith({
				resumeId: "canonical",
				trustedClient: "trusted-client",
			});
		}
		vi.mocked(consumeResumePasswordLimit).mockResolvedValueOnce(false);
		compareMock.mockClear();
		await expect(
			resumeService.verifyPassword({ username: "Ada", slug: "current", password: "wrong" }),
		).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
		expect(compareMock).not.toHaveBeenCalled();
	});

	it("throws INVALID_PASSWORD when bcrypt.compare returns false", async () => {
		findResumeMock.mockResolvedValueOnce({ id: "r1", password: "hash" });
		compareMock.mockResolvedValueOnce(false);

		await expect(
			resumeService.verifyPassword({ slug: "s", username: "u", password: "p", responseHeaders: new Headers() }),
		).rejects.toMatchObject({ code: "INVALID_PASSWORD" });
		expect(grantResumeAccessMock).not.toHaveBeenCalled();
	});

	it("checks a password even when no shared resume matches, so timing doesn't reveal which exist", async () => {
		compareMock.mockResolvedValueOnce(true);

		await expect(
			resumeService.verifyPassword({ slug: "s", username: "u", password: "p", responseHeaders: new Headers() }),
		).rejects.toMatchObject({ code: "INVALID_PASSWORD" });
		expect(compareMock).toHaveBeenCalledOnce();
		expect(grantResumeAccessMock).not.toHaveBeenCalled();
	});
});

describe("delete", () => {
	const runTransaction = (tx: unknown) => {
		dbMock.transaction.mockImplementationOnce(async (cb: (tx: unknown) => Promise<unknown>) => cb(tx));
	};

	it("throws RESUME_LOCKED when the row is locked", async () => {
		runTransaction({
			select: vi
				.fn()
				.mockReturnValueOnce(createLockedSelectChain([{ id: "u1" }]).chain)
				.mockReturnValueOnce(createSelectChain([{ isLocked: true }])),
		});

		await expect(resumeService.delete({ id: "r1", userId: "u1" })).rejects.toMatchObject({
			code: "RESUME_LOCKED",
			status: 403,
		});
	});

	it("allows permanently deleting a resume that is in Trash", async () => {
		const deleteWhere = vi.fn((_condition?: unknown) => Promise.resolve());
		const selectWhere = vi.fn((_condition?: unknown) => Promise.resolve([{ isLocked: false }]));
		runTransaction({
			select: vi
				.fn()
				.mockReturnValueOnce(createLockedSelectChain([{ id: "u1" }]).chain)
				.mockReturnValueOnce({ from: () => ({ where: selectWhere }) }),
			delete: () => ({ where: deleteWhere }),
		});

		await expect(resumeService.delete({ id: "r1", userId: "u1" })).resolves.toBeUndefined();
		expect(selectWhere).toHaveBeenCalledTimes(1);
		expect(selectWhere.mock.calls[0]?.[0]).not.toContainEqual(["trashed_at", "archived_at"]);
		expect(deleteWhere).toHaveBeenCalledTimes(1);
		expect(deleteWhere.mock.calls[0]?.[0]).not.toContainEqual(["trashed_at", "archived_at"]);
		expect(cleanupMock.enqueueStorageCleanup).toHaveBeenCalledWith(expect.anything(), "u1", [
			"uploads/u1/screenshots/r1",
			"uploads/u1/pdfs/r1",
		]);
		expect(cleanupMock.runStorageCleanup).toHaveBeenCalledWith({
			storageKeys: ["uploads/u1/screenshots/r1", "uploads/u1/pdfs/r1"],
			limit: 2,
		});
	});
});

// Lock, password and linked-application writes read the row under a lock, check its version, then write.
const fieldWrite = (existing: unknown[], written: unknown[] = []) => {
	const select = createLockedSelectChain(existing);
	const update = createUpdateChain(written);
	const selectWhere = vi.fn((_condition: unknown) => ({ for: select.forUpdate }));
	dbMock.transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) =>
		callback({ select: () => ({ from: () => ({ where: selectWhere }) }), update: () => update.chain }),
	);
	return { update, selectWhere };
};
const revision = new Date("2026-01-01T00:00:00Z");

describe.each([
	{
		name: "setPassword",
		run: (expectedUpdatedAt?: Date) =>
			resumeService.setPassword({ id: "r1", userId: "u1", password: "newPassword123", expectedUpdatedAt }),
		written: { password: "hashed-password" },
		refusesLocked: true,
	},
	{
		name: "removePassword",
		run: (expectedUpdatedAt?: Date) => resumeService.removePassword({ id: "r1", userId: "u1", expectedUpdatedAt }),
		written: { password: null },
		refusesLocked: true,
	},
	{
		name: "setLocked",
		run: (expectedUpdatedAt?: Date) =>
			resumeService.setLocked({ id: "r1", userId: "u1", isLocked: true, expectedUpdatedAt }),
		written: { isLocked: true },
		refusesLocked: false,
	},
])("$name", ({ run, written, refusesLocked }) => {
	it("writes the field and answers with the accepted revision", async () => {
		const row = createResumeRow(defaultResumeData, new Date("2026-01-02T00:00:00Z"));
		const { update } = fieldWrite([{ isLocked: false, updatedAt: revision }], [row]);

		await expect(run(revision)).resolves.toMatchObject({ id: "r1", updatedAt: row.updatedAt });
		expect(update.set).toHaveBeenCalledWith(expect.objectContaining(written));
		// A revision later than the one it builds on, even in the same millisecond.
		const set = update.set.mock.calls[0]?.[0] as { updatedAt: Date };
		expect(set.updatedAt.getTime()).toBeGreaterThan(revision.getTime());
		expect(publishResumeUpdatedMock).toHaveBeenCalledWith(
			expect.objectContaining({ resumeId: "r1", updatedAt: row.updatedAt.toISOString() }),
		);
	});

	it("refuses a revision the caller hasn't seen", async () => {
		const { update } = fieldWrite([{ isLocked: false, updatedAt: new Date("2026-01-03T00:00:00Z") }]);

		await expect(run(revision)).rejects.toMatchObject({ code: "RESUME_VERSION_CONFLICT" });
		expect(update.set).not.toHaveBeenCalled();
	});

	it("writes a revision later than the current one even when the clock hasn't moved on", async () => {
		const future = new Date(Date.now() + 60_000);
		const { update } = fieldWrite([{ isLocked: false, updatedAt: future }], [createResumeRow(defaultResumeData)]);

		await run(future);
		const set = update.set.mock.calls[0]?.[0] as { updatedAt: Date };
		expect(set.updatedAt.getTime()).toBe(future.getTime() + 1);
	});

	it("writes without a version check when the caller sends none", async () => {
		const row = createResumeRow(defaultResumeData);
		const { update } = fieldWrite([{ isLocked: false, updatedAt: new Date("2026-01-03T00:00:00Z") }], [row]);

		await expect(run()).resolves.toMatchObject({ id: "r1" });
		expect(update.set).toHaveBeenCalledWith(expect.objectContaining(written));
	});

	it(`${refusesLocked ? "refuses" : "allows"} a locked resume`, async () => {
		const row = createResumeRow(defaultResumeData);
		fieldWrite([{ isLocked: true, updatedAt: revision }], [row]);

		if (refusesLocked) await expect(run()).rejects.toMatchObject({ code: "RESUME_LOCKED" });
		else await expect(run()).resolves.toMatchObject({ id: "r1" });
	});

	it("does not write to a resume in Trash", async () => {
		const { update, selectWhere } = fieldWrite([]);

		await expect(run()).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(selectWhere).toHaveBeenCalledWith(expect.arrayContaining([["trashed_at", "archived_at"]]));
		expect(update.set).not.toHaveBeenCalled();
	});
});

describe("getBySlug", () => {
	it.each(["u1", "other-user"])("password gate exempts only the owner (%s)", async (currentUserId) => {
		findResumeMock.mockResolvedValueOnce({
			...createResumeRow(defaultResumeData),
			userId: "u1",
			isPublic: true,
			hasPassword: true,
			passwordHash: "hash",
		});
		const request = resumeService.getBySlug({
			username: "owner",
			slug: "resume",
			currentUserId,
			requestHeaders: new Headers(),
		});
		if (currentUserId === "u1") await expect(request).resolves.toMatchObject({ id: "r1" });
		else await expect(request).rejects.toMatchObject({ code: "NEED_PASSWORD", status: 401 });
	});

	it("hides a private resume from an anonymous visitor", async () => {
		const row = {
			...createResumeRow(defaultResumeData),
			userId: "u1",
			isPublic: false,
			hasPassword: false,
			passwordHash: null,
		};
		findResumeMock.mockResolvedValue(row);
		await expect(
			resumeService.getBySlug({
				username: "owner",
				slug: "resume",
				requestHeaders: new Headers(),
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("statistics.recordDownload", () => {
	it("lets the owner download a password-protected resume without an unlock cookie", async () => {
		findResumeMock.mockResolvedValueOnce({ id: "r1", userId: "u1", isPublic: true, passwordHash: "hash" });
		await expect(
			resumeService.statistics.recordDownload({
				username: "owner",
				slug: "resume",
				currentUserId: "u1",
				requestHeaders: new Headers(),
			}),
		).resolves.toBe(true);
	});

	it("requires password when downloading via renamed slug", async () => {
		findResumeMock.mockResolvedValueOnce({ id: "r1", userId: "u1", isPublic: true, passwordHash: "hash" });
		await expect(
			resumeService.statistics.recordDownload({
				username: "owner",
				slug: "old-slug",
				requestHeaders: new Headers(),
			}),
		).rejects.toMatchObject({
			code: "NEED_PASSWORD",
			data: { username: "owner", slug: "old-slug" },
		});
	});

	it("throws NOT_FOUND when renamed slug redirect has expired or does not exist", async () => {
		await expect(
			resumeService.statistics.recordDownload({
				username: "owner",
				slug: "expired-slug",
				requestHeaders: new Headers(),
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("statistics.getById", () => {
	it("does not look in Trash for the resume", async () => {
		const where = vi.fn((_condition: unknown) => Promise.resolve([]));
		dbMock.select.mockReturnValueOnce({ from: () => ({ rightJoin: () => ({ where }) }) });

		await expect(resumeService.statistics.getById({ id: "r1", userId: "u1" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(where.mock.calls[0]?.[0]).toContainEqual(["trashed_at", "archived_at"]);
	});
});

describe("statistics.getDailySeries", () => {
	it("does not look in Trash for the resume", async () => {
		const where = vi.fn((_condition: unknown) => Promise.resolve([]));
		dbMock.select.mockReturnValueOnce({ from: () => ({ where }) });

		await expect(resumeService.statistics.getDailySeries({ id: "r1", userId: "u1" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(where.mock.calls[0]?.[0]).toContainEqual(["trashed_at", "archived_at"]);
	});
});

describe("tags.list", () => {
	it("does not include tags from resumes in Trash", async () => {
		const where = vi.fn((_condition: unknown) => Promise.resolve([{ tags: ["tag1", "tag2"] }]));
		dbMock.select.mockReturnValueOnce({ from: () => ({ where }) });

		const result = await resumeService.tags.list({ userId: "u1" });
		expect(result).toEqual(["tag1", "tag2"]);
		expect(where.mock.calls[0]?.[0]).toContainEqual(["trashed_at", "archived_at"]);
	});
});

describe("getById", () => {
	it("reads a resume in Trash so its thumbnail can render, but not an archived one", async () => {
		const where = vi.fn((_condition: unknown) => Promise.resolve([]));
		dbMock.select.mockReturnValueOnce({ from: () => ({ where }) });

		await expect(resumeService.getById({ id: "r1", userId: "u1" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		expect(where.mock.calls[0]?.[0]).not.toContainEqual(["trashed_at", "archived_at"]);
		expect(where.mock.calls[0]?.[0]).toContainEqual(["archived_at"]);
		expect(where.mock.calls[0]?.[0]).toContainEqual(["id", "r1"]);
		expect(where.mock.calls[0]?.[0]).toContainEqual(["user_id", "u1"]);
	});
});
