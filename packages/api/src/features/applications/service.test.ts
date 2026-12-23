import type { ApplicationTimelineEntry } from "@reactive-resume/schema/applications/data";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createDefaultOwnedApplicationLanes } from "@reactive-resume/db/application-lanes";
import * as testSchema from "@reactive-resume/db/schema";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";

// Mock the DB layer; the logic under test is the activity-timeline bookkeeping, not SQL.
const dbMock = vi.hoisted(() => ({
	select: vi.fn(),
	insert: vi.fn(),
	update: vi.fn(),
	delete: vi.fn(),
	transaction: vi.fn(),
}));
const writeVersionMock = vi.hoisted(() => vi.fn());
const storageDeleteMock = vi.hoisted(() => vi.fn());
const uploadFileMock = vi.hoisted(() => vi.fn());

vi.mock("@reactive-resume/db/client", () => ({ db: dbMock }));
vi.mock("@reactive-resume/db/schema", () => ({
	user: { id: "owner_id" },
	applicationPipeline: { userId: "pipeline_user_id" },
	applicationLane: { userId: "lane_user_id", position: "lane_position", id: "lane_id" },
	resume: { id: "resume_id", userId: "user_id", trashedAt: "trashed_at" },
	coverLetter: { id: "letter_id", userId: "user_id", archivedAt: "archived_at" },
	application: {
		id: "id",
		userId: "user_id",
		status: "status",
		activity: "activity",
		appliedAt: "applied_at",
		updatedAt: "updated_at",
		resumeFileUrl: "resume_file_url",
		coverLetterUrl: "cover_letter_url",
		postingFileUrl: "posting_file_url",
	},
	careerJob: { userId: "job_user_id", scheduleId: "schedule_id", status: "job_status" },
	agentThread: {
		id: "thread_id",
		userId: "user_id",
		applicationId: "application_id",
		activeRunId: "active_run_id",
	},
	careerWorkspace: { applicationId: "workspace_application_id", userId: "workspace_user_id" },
	careerSchedule: {
		id: "schedule_id",
		userId: "user_id",
		applicationId: "application_id",
		interviewId: "interview_id",
		enabled: "enabled",
	},
}));
vi.mock("drizzle-orm", () => ({
	and: (...a: unknown[]) => a,
	or: (...a: unknown[]) => a,
	arrayContains: (...a: unknown[]) => a,
	count: () => "count",
	isNotNull: (x: unknown) => x,
	desc: (x: unknown) => x,
	eq: (...a: unknown[]) => a,
	inArray: (...a: unknown[]) => a,
	isNull: (x: unknown) => x,
	sql: Object.assign(
		(strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values, mapWith: vi.fn().mockReturnThis() }),
		{
			join: (values: unknown[]) => values,
		},
	),
}));
vi.mock("../resume/version-history", () => ({ writeSentResumes: writeVersionMock }));
vi.mock("../cover-letters/versions", () => ({ writeSentLetters: vi.fn() }));
vi.mock("../cover-letters/service", () => ({ linkLetterToApplication: vi.fn() }));
vi.mock("../storage/service", () => ({
	getStorageService: () => ({ delete: storageDeleteMock }),
	uploadFile: uploadFileMock,
}));

const { applicationService } = await import("./service");

const existing = {
	id: "app-1",
	userId: "user-1",
	company: "Stripe",
	role: "Engineer",
	status: "saved" as const,
	laneId: "application-lane:user-1:saved",
	closedReason: null,
	tags: [],
	contacts: [],
	activity: [{ id: "e0", type: "stage" as const, stage: "saved" as const, at: new Date("2026-07-01T12:00:00.000Z") }],
	appliedAt: new Date("2026-07-01T12:00:00.000Z"),
	createdAt: new Date("2026-07-01T12:00:00.000Z"),
	updatedAt: new Date("2026-07-01T12:00:00.000Z"),
	resumeFileUrl: "http://localhost:3000/api/uploads/user-1/pictures/resume.pdf",
	coverLetterUrl: "/api/uploads/user-1/pictures/cover.pdf",
};

// Awaitable directly, or after `.for("update")` for the reads that lock their row.
const createSelectChain = (rows: unknown[]) => ({
	from: () => ({
		where: () =>
			Object.assign(Promise.resolve(rows), {
				for: () => Promise.resolve(rows),
				orderBy: () => ({ for: () => Promise.resolve(rows) }),
			}),
	}),
});

const setSelectResults = (...results: unknown[][]) => {
	dbMock.select.mockReset();
	for (const rows of results) {
		dbMock.select.mockReturnValueOnce(createSelectChain(rows));
	}
	dbMock.select.mockReturnValue(createSelectChain([]));
};

beforeEach(() => {
	dbMock.insert.mockReset();
	dbMock.update.mockReset();
	dbMock.update.mockReturnValue({
		set: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
	});
	dbMock.delete.mockReset();
	dbMock.transaction.mockReset();
	dbMock.transaction.mockImplementation((callback) =>
		callback({
			...dbMock,
			insert: (table: unknown) =>
				table === testSchema.careerWorkspace
					? { values: () => ({ onConflictDoUpdate: () => ({ returning: () => Promise.resolve([]) }) }) }
					: table === testSchema.applicationLane || table === testSchema.applicationPipeline
						? { values: () => ({ onConflictDoNothing: () => Promise.resolve() }) }
						: dbMock.insert(table),
			select: (...args: unknown[]) => ({
				from: (table: unknown) => {
					if (table === testSchema.applicationPipeline) {
						const rows = createDefaultOwnedApplicationLanes("user-1").map((lane) => ({ revision: 0, lane }));
						return { innerJoin: () => ({ where: () => ({ orderBy: () => Promise.resolve(rows) }) }) };
					}
					if (table === testSchema.careerWorkspace) return { where: () => Promise.resolve([]) };
					if (table === testSchema.applicationLane)
						return { where: () => ({ orderBy: () => Promise.resolve(createDefaultOwnedApplicationLanes("user-1")) }) };
					return dbMock.select(...args).from(table);
				},
			}),
		}),
	);
	writeVersionMock.mockReset();
	writeVersionMock.mockResolvedValue(undefined);
	storageDeleteMock.mockReset();
	uploadFileMock.mockReset();
	storageDeleteMock.mockResolvedValue(true);
	uploadFileMock.mockResolvedValue({
		url: "/api/uploads/user-1/pictures/new.pdf",
		key: "uploads/user-1/pictures/new.pdf",
	});
	setSelectResults([{ ...existing }]);
});

describe("applicationService.create", () => {
	it("seeds an initial stage timeline entry with the chosen date", async () => {
		const values = vi.fn(() => ({ returning: () => Promise.resolve([]) }));
		dbMock.insert.mockReturnValue({ values });

		await applicationService.create({
			userId: "user-1",
			company: "Stripe",
			role: "Engineer",
			status: "applied",
			stageEnteredAt: "2026-07-10",
		} as never);

		const [[inserted]] = values.mock.calls as unknown as [[{ activity: { type: string; stage: string; at: Date }[] }]];
		expect(inserted.activity).toHaveLength(1);
		expect(inserted.activity.at(0)).toMatchObject({ type: "stage", stage: "applied" });
		expect(inserted.activity.at(0)?.at.toISOString()).toBe("2026-07-10T12:00:00.000Z");
	});
});

describe("applicationService.update", () => {
	beforeEach(() => setSelectResults([existing], [{ id: "user-1" }], [existing]));
	const captureSet = () => {
		const set = vi.fn(() => ({ where: () => ({ returning: () => Promise.resolve([{ ...existing }]) }) }));
		dbMock.update.mockReturnValue({ set });
		return set;
	};

	it("appends a typed stage timeline entry when the status changes", async () => {
		const set = captureSet();
		await applicationService.update({ id: "app-1", userId: "user-1", status: "applied" });

		const [[arg]] = set.mock.calls as unknown as [[{ activity: ApplicationTimelineEntry[] }]];
		expect(arg.activity.at(-1)).toMatchObject({ type: "stage", stage: "applied" });
	});

	it("checks linked resume ownership before updating", async () => {
		setSelectResults([existing], [{ total: 0 }]);
		await expect(
			applicationService.update({ id: "app-1", userId: "user-1", resumeId: "resume-1" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(dbMock.update).not.toHaveBeenCalled();
	});

	it("keeps a reason when closing, and clears it and the archive flag on any other stage", async () => {
		setSelectResults([existing], [{ id: "user-1" }], [existing], [existing], [{ id: "user-1" }], [existing]);
		const set = captureSet();
		await applicationService.update({ id: "app-1", userId: "user-1", status: "closed", closedReason: "withdrew" });
		await applicationService.update({ id: "app-1", userId: "user-1", status: "applied" });

		const [[closing], [reopening]] = set.mock.calls as unknown as [
			[Record<string, unknown>],
			[Record<string, unknown>],
		];
		expect(closing).toMatchObject({ status: "closed", closedReason: "withdrew" });
		expect(reopening).toMatchObject({ status: "applied", closedReason: null });
	});
});

describe("applicationService sent resume", () => {
	beforeEach(() => setSelectResults([existing], [{ id: "user-1" }], [existing]));
	const sentRow = {
		...existing,
		status: "applied" as const,
		laneId: "application-lane:user-1:applied",
		resumeId: "resume-1",
		sentResumeVersionId: null,
	};

	it.each(["resume", "coverLetter"] as const)(
		"retains recorded submitted %s linkage when preparing another document",
		async (kind) => {
			setSelectResults([
				{
					...sentRow,
					sentResumeVersionId: "sent-resume",
					coverLetterId: "letter-1",
					sentCoverLetterVersionId: "sent-letter",
				},
			]);
			await expect(
				applicationService.update({
					id: "app-1",
					userId: "user-1",
					...(kind === "resume" ? { resumeId: "resume-2" } : { coverLetterId: "letter-2" }),
				}),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(dbMock.update).not.toHaveBeenCalled();
		},
	);

	it.each(["stage", "resume"] as const)(
		"saves the sent version and score when the %s is linked at Applied",
		async (field) => {
			const data = structuredClone((await import("@reactive-resume/schema/resume/default")).defaultResumeData);
			setSelectResults(
				[existing],
				...(field === "resume" ? [[{ total: 1 }]] : []),
				[{ id: "user-1" }],
				[existing],
				[{ id: "resume-1", data }],
			);
			const setSent = vi.fn(() => ({ where: () => ({ returning: () => Promise.resolve([{ ...sentRow }]) }) }));
			dbMock.update.mockReturnValueOnce({
				set: vi.fn(() => ({ where: () => ({ returning: () => Promise.resolve([sentRow]) }) })),
			});
			dbMock.update.mockReturnValueOnce({ set: setSent });

			await applicationService.update({
				id: "app-1",
				userId: "user-1",
				...(field === "stage" ? { status: "applied" as const } : { resumeId: "resume-1" }),
			});

			expect(writeVersionMock).toHaveBeenCalledWith(expect.anything(), "user-1", [
				expect.objectContaining({ documentId: "resume-1", data, copies: [{ name: "Stripe", id: expect.any(String) }] }),
			]);
			expect(setSent).toHaveBeenCalledWith({
				submittedAt: expect.any(Date),
				sentResumeVersionId: writeVersionMock.mock.calls[0]?.[2][0].copies[0].id,
				sentCheckScore: expect.any(Number),
			});
		},
	);

	it.each([{ notes: "Private interview note" }, { role: "Senior Engineer" }])(
		"does not record linked drafts as submitted during metadata edits: %j",
		async (fields) => {
			const data = structuredClone((await import("@reactive-resume/schema/resume/default")).defaultResumeData);
			setSelectResults([sentRow], [{ id: "user-1" }], [sentRow], [{ id: "resume-1", data }]);
			dbMock.update.mockReturnValue({
				set: () => ({ where: () => ({ returning: () => Promise.resolve([sentRow]) }) }),
			});

			const result = await applicationService.update({ id: sentRow.id, userId: sentRow.userId, ...fields });

			expect(writeVersionMock).not.toHaveBeenCalled();
			expect(result.sentResumeVersionId).toBeNull();
		},
	);

	it("does not record linked drafts as submitted when bulk-adding tags", async () => {
		const data = structuredClone((await import("@reactive-resume/schema/resume/default")).defaultResumeData);
		setSelectResults([{ id: "user-1" }], [{ ...sentRow, tags: [] }], [{ id: "resume-1", data }]);
		const write = vi.fn().mockResolvedValue(undefined);
		dbMock.update.mockReturnValue({ set: () => ({ from: () => ({ where: write }) }) });

		await applicationService.bulkUpdate({ userId: sentRow.userId, ids: [sentRow.id], addTags: ["priority"] });

		expect(write).toHaveBeenCalledTimes(1);
		expect(writeVersionMock).not.toHaveBeenCalled();
	});

	it("saves it once, and not before the application is sent", async () => {
		setSelectResults([existing], [{ id: "user-1" }], [existing], [existing], [{ id: "user-1" }], [existing]);
		const set = vi.fn(() => ({
			where: () => ({ returning: () => Promise.resolve([{ ...sentRow, sentResumeVersionId: "v0" }]) }),
		}));
		dbMock.update.mockReturnValue({ set });
		await applicationService.update({ id: "app-1", userId: "user-1", notes: "again" });

		dbMock.update.mockReturnValue({
			set: vi.fn(() => ({ where: () => ({ returning: () => Promise.resolve([{ ...sentRow, status: "saved" }]) }) })),
		});
		await applicationService.update({ id: "app-1", userId: "user-1", status: "saved" });

		expect(writeVersionMock).not.toHaveBeenCalled();
	});
});

describe("applicationService timeline entries", () => {
	const captureSet = (returning = [{ ...existing }]) => {
		const set = vi.fn(() => ({ where: () => ({ returning: () => Promise.resolve(returning) }) }));
		dbMock.update.mockReturnValue({ set });
		return set;
	};

	it("adds dated note timeline entries", async () => {
		const set = captureSet();

		await applicationService.addNote({
			id: "app-1",
			userId: "user-1",
			text: "Recruiter replied",
			date: "2026-07-12",
		} as never);

		const [[arg]] = set.mock.calls as unknown as [[{ activity: { values: unknown[] } }]];
		const value = arg.activity.values.find((item) => typeof item === "string" && item.includes('"type":"note"'));
		const [entry] = JSON.parse(String(value)) as [{ type: string; text: string; at: string }];
		expect(entry).toMatchObject({ type: "note", text: "Recruiter replied" });
		expect(new Date(entry.at).toISOString()).toBe("2026-07-12T12:00:00.000Z");
	});

	it("rejects invalid calendar dates instead of letting Date overflow", async () => {
		await expect(
			applicationService.addNote({
				id: "app-1",
				userId: "user-1",
				text: "Impossible date",
				date: "2026-99-99",
			} as never),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	it("normalizes JSONB date strings when editing timeline dates", async () => {
		const activity = [
			{ id: "stage-1", type: "stage" as const, stage: "saved" as const, at: "2026-07-01T09:30:00.000Z" },
		];
		setSelectResults([{ ...existing, activity }]);
		const set = captureSet();

		await (
			applicationService as unknown as {
				updateTimelineEntry: (input: { id: string; userId: string; entryId: string; date: string }) => Promise<unknown>;
			}
		).updateTimelineEntry({
			id: "app-1",
			userId: "user-1",
			entryId: "stage-1",
			date: "2026-07-05",
		});

		const [[arg]] = set.mock.calls as unknown as [[{ activity: { id: string; at: Date }[] }]];
		expect(arg.activity.find((entry) => entry.id === "stage-1")?.at.toISOString()).toBe("2026-07-05T09:30:00.000Z");
	});

	it("blocks moving the current-stage anchor older than another stage", async () => {
		setSelectResults([
			{
				...existing,
				status: "screening",
				activity: [
					{
						id: "stage-1",
						type: "stage" as const,
						stage: "applied" as const,
						at: new Date("2026-07-03T12:00:00.000Z"),
					},
					{
						id: "stage-2",
						type: "stage" as const,
						stage: "screening" as const,
						at: new Date("2026-07-04T12:00:00.000Z"),
					},
				],
			},
		]);

		await expect(
			(
				applicationService as unknown as {
					updateTimelineEntry: (input: {
						id: string;
						userId: string;
						entryId: string;
						date: string;
					}) => Promise<unknown>;
				}
			).updateTimelineEntry({ id: "app-1", userId: "user-1", entryId: "stage-2", date: "2026-07-01" }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	it("blocks deleting the current-stage anchor", async () => {
		setSelectResults([
			{
				...existing,
				status: "screening",
				activity: [
					{
						id: "stage-1",
						type: "stage" as const,
						stage: "applied" as const,
						at: new Date("2026-07-01T12:00:00.000Z"),
					},
					{
						id: "stage-2",
						type: "stage" as const,
						stage: "screening" as const,
						at: new Date("2026-07-03T12:00:00.000Z"),
					},
				],
			},
		]);

		await expect(
			(
				applicationService as unknown as {
					deleteTimelineEntry: (input: { id: string; userId: string; entryId: string }) => Promise<unknown>;
				}
			).deleteTimelineEntry({ id: "app-1", userId: "user-1", entryId: "stage-2" }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(dbMock.transaction).toHaveBeenCalled();
	});
});

describe("applicationService.attachDocument", () => {
	it("rejects non-PDF documents before upload", async () => {
		await expect(
			applicationService.attachDocument({
				canDeleteAttachments: true,
				id: "app-1",
				userId: "user-1",
				kind: "cover-letter",
				file: new File(["text"], "cover.txt", { type: "text/plain" }),
			}),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });

		expect(uploadFileMock).not.toHaveBeenCalled();
	});

	it("attaches the original posting PDF under the posting fields", async () => {
		const updated = {
			...existing,
			postingFileUrl: "/api/uploads/user-1/pictures/new.pdf",
			postingFileName: "posting.pdf",
		};
		setSelectResults([{ ...existing }], [{ id: "user-1" }], [{ ...existing }], [updated]);
		const set = vi.fn(() => ({ where: () => ({ returning: () => Promise.resolve([updated]) }) }));
		dbMock.update.mockReturnValue({ set });

		const result = await applicationService.attachDocument({
			canDeleteAttachments: true,
			id: "app-1",
			userId: "user-1",
			kind: "posting",
			file: new File(["%PDF"], "posting.pdf", { type: "application/pdf" }),
		});

		const [[fields]] = set.mock.calls as unknown as [[Record<string, unknown>]];
		expect(fields).toMatchObject({
			postingFileUrl: "/api/uploads/user-1/pictures/new.pdf",
			postingFileName: "posting.pdf",
		});
		expect(result).toMatchObject({ postingFileUrl: updated.postingFileUrl });
		expect(storageDeleteMock).not.toHaveBeenCalled();
	});

	it("does not delete the replaced upload when another application still references it", async () => {
		const updated = { ...existing, resumeFileUrl: "/api/uploads/user-1/pictures/new.pdf" };
		setSelectResults(
			[{ ...existing }],
			[{ id: "user-1" }],
			[{ ...existing }],
			[
				updated,
				{
					id: "app-2",
					resumeFileUrl: existing.resumeFileUrl,
					coverLetterUrl: null,
				},
			],
		);
		const set = vi.fn(() => ({ where: () => ({ returning: () => Promise.resolve([updated]) }) }));
		dbMock.update.mockReturnValue({ set });

		await applicationService.attachDocument({
			canDeleteAttachments: true,
			id: "app-1",
			userId: "user-1",
			kind: "resume",
			file: new File(["%PDF"], "sent-resume.pdf", { type: "application/pdf" }),
		});

		expect(storageDeleteMock).not.toHaveBeenCalledWith("uploads/user-1/pictures/resume.pdf");
	});
});

describe("applicationService.bulkDelete", () => {
	it("retains uploaded attachments and coaching when applications move to Trash", async () => {
		setSelectResults(
			[{ id: "user-1" }],
			[
				{ ...existing, id: "app-1" },
				{
					...existing,
					id: "app-2",
					resumeFileUrl: "http://localhost:3000/api/uploads/user-2/pictures/ignored.pdf",
					coverLetterUrl: null,
				},
			],
			[{ id: "coach-1", runId: null }],
		);
		const trashedAt = new Date();
		dbMock.update.mockReturnValueOnce({
			set: () => ({
				where: () => ({
					returning: () =>
						Promise.resolve([
							{ id: "app-1", trashedAt },
							{ id: "app-2", trashedAt },
						]),
				}),
			}),
		});

		const result = await applicationService.bulkDelete({ userId: "user-1", ids: ["app-1", "app-2"] });

		expect(result).toEqual({ deleted: 2 });
		expect(storageDeleteMock).not.toHaveBeenCalled();
		expect(dbMock.delete).not.toHaveBeenCalled();
	});

	it("never deletes a folder or non-PDF that an edited document URL points at", async () => {
		const { deleteApplicationAttachments } = await import("./trash");
		setSelectResults([]);
		await deleteApplicationAttachments("user-1", [
			{ ...existing, resumeFileUrl: "/api/uploads/user-1", coverLetterUrl: "/api/uploads/user-1/agent/coach-1" },
			{ ...existing, resumeFileUrl: "/uploads/user-1/pictures", coverLetterUrl: null },
			{ ...existing, resumeFileUrl: "/api/uploads/user-1/pictures/a/b.pdf", coverLetterUrl: null },
			{ ...existing, resumeFileUrl: "/api/uploads/user-1/pictures/photo.jpeg", coverLetterUrl: null },
		]);
		expect(storageDeleteMock).not.toHaveBeenCalled();
	});
});

describe("applicationService interviews", () => {
	const captureSet = (returning = [{ ...existing }]) => {
		const set = vi.fn(() => ({ where: () => ({ returning: () => Promise.resolve(returning) }) }));
		dbMock.update.mockReturnValueOnce({ set });
		return set;
	};

	const interview = {
		id: "int-1",
		type: "interview" as const,
		kind: "screening" as const,
		at: new Date("2026-10-01T15:00:00.000Z"),
		durationMinutes: 30,
		location: "Zoom",
		notes: "Recruiter call",
	};

	it("updates only the provided interview fields", async () => {
		setSelectResults([{ ...existing, activity: [...existing.activity, interview] }]);
		const set = captureSet();

		await applicationService.updateInterview({
			id: "app-1",
			userId: "user-1",
			entryId: "int-1",
			at: "2026-10-02T16:00:00.000Z",
			kind: "technical",
			location: undefined,
		});

		const [[arg]] = set.mock.calls as unknown as [[{ activity: (typeof interview)[] }]];
		expect(arg.activity.find((entry) => entry.id === "int-1")).toEqual({
			...interview,
			kind: "technical",
			at: new Date("2026-10-02T16:00:00.000Z"),
		});
		expect(dbMock.transaction).toHaveBeenCalled();
	});
});

describe("application attachment lifecycle", () => {
	const pdf = (name: string) => new File(["%PDF-1.4"], name, { type: "application/pdf" });
	const newUrl = "/api/uploads/user-1/pictures/new.pdf";
	const newKey = "uploads/user-1/pictures/new.pdf";

	function storedApplication(shared = false, fail = false, overrides: Record<string, unknown> = {}) {
		let row: Record<string, unknown> = { ...existing, ...overrides };
		dbMock.select.mockReset();
		dbMock.select.mockImplementation((columns?: { total?: string }) =>
			columns?.total
				? createSelectChain([{ total: 1 }])
				: {
						from: (table: unknown) =>
							table === testSchema.resume
								? createSelectChain([{ id: "resume-1", data: structuredClone(defaultResumeData) }]).from()
								: {
										where: () =>
											Object.assign(Promise.resolve([row, ...(shared ? [{ ...existing, id: "app-2" }] : [])]), {
												for: () => Promise.resolve([row]),
											}),
									},
					},
		);
		const save = (fields: Record<string, unknown>) => ({
			returning: async () => {
				if (fail) throw new Error("save failed");
				row = { ...row, ...fields };
				return [row];
			},
		});
		dbMock.insert.mockImplementation(() => ({ values: save }));
		dbMock.update.mockImplementation(() => ({
			set: (fields: Record<string, unknown>) => ({ where: () => save(fields) }),
		}));
		return () => row;
	}

	it.each(["create", "update"] as const)("%s rolls back uploads after a failed record write", async (operation) => {
		const row = storedApplication(false, true);
		await expect(
			applicationService[operation]({
				userId: "user-1",
				id: "app-1",
				company: "Stripe",
				role: "Engineer",
				resumeFile: pdf("new.pdf"),
				...(operation === "update" ? { canDeleteAttachments: true } : {}),
			}),
		).rejects.toThrow("save failed");
		expect(uploadFileMock).toHaveBeenCalledOnce();
		expect(storageDeleteMock).toHaveBeenCalledExactlyOnceWith(newKey);
		expect(row().resumeFileUrl).toBe(existing.resumeFileUrl);
	});

	it("cleans the first upload when the second fails, without starting a record write", async () => {
		storedApplication();
		// Let the first file succeed, then reject the second.
		uploadFileMock
			.mockReset()
			.mockResolvedValueOnce({ url: newUrl, key: newKey })
			.mockRejectedValueOnce(new Error("upload failed"));
		await expect(
			applicationService.create({
				userId: "user-1",
				company: "Stripe",
				role: "Engineer",
				resumeFile: pdf("new.pdf"),
				coverLetterFile: pdf("cover.pdf"),
			}),
		).rejects.toThrow("upload failed");
		expect(dbMock.insert).not.toHaveBeenCalled();
		expect(storageDeleteMock).toHaveBeenCalledExactlyOnceWith(newKey);
	});

	it.each([false, true])(
		"replacement deletes old storage only after save, with shared reference=%s",
		async (shared) => {
			const row = storedApplication(shared);
			storageDeleteMock.mockImplementation(async (key: string) => {
				expect(row().resumeFileUrl).toBe(newUrl);
				expect(key).toBe("uploads/user-1/pictures/resume.pdf");
				return true;
			});
			await applicationService.update({
				id: "app-1",
				userId: "user-1",
				resumeFile: pdf("new.pdf"),
				canDeleteAttachments: true,
			});
			expect(row().resumeFileUrl).toBe(newUrl);
			expect(row().resumeFileName).toBe("new.pdf");
			expect(row()).not.toHaveProperty("resumeFile");
			expect(storageDeleteMock).toHaveBeenCalledTimes(shared ? 0 : 1);
		},
	);

	it("does not roll back a committed attachment if recording its sent version fails", async () => {
		const row = storedApplication();
		writeVersionMock.mockRejectedValueOnce(new Error("snapshot failed"));
		await expect(
			applicationService.update({
				id: "app-1",
				userId: "user-1",
				status: "applied",
				resumeId: "resume-1",
				canDeleteAttachments: true,
				resumeFile: pdf("new.pdf"),
			}),
		).rejects.toThrow("snapshot failed");
		expect(row().resumeFileUrl).toBe(newUrl);
		expect(storageDeleteMock).not.toHaveBeenCalledWith(newKey);
	});

	it.each([
		{ resumeFileUrl: null },
		{ coverLetterUrl: null },
		{ resumeFile: pdf("replacement.pdf") },
		{ coverLetterFile: pdf("replacement.pdf") },
	])("requires delete permission before replacing or clearing an attachment: %s", async (fields) => {
		const row = storedApplication();
		await expect(applicationService.update({ id: "app-1", userId: "user-1", ...fields })).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
		expect(row().resumeFileUrl).toBe(existing.resumeFileUrl);
		expect(row().coverLetterUrl).toBe(existing.coverLetterUrl);
		expect(uploadFileMock).not.toHaveBeenCalled();
		expect(storageDeleteMock).not.toHaveBeenCalled();
		expect(dbMock.update).not.toHaveBeenCalled();
	});

	it("removal commits before deleting the old file", async () => {
		const row = storedApplication();
		storageDeleteMock.mockImplementation(async () => {
			expect(row().resumeFileUrl).toBeNull();
			return true;
		});
		await applicationService.removeDocument({ id: "app-1", userId: "user-1", kind: "resume" });
		expect(row().resumeFileUrl).toBeNull();
		expect(storageDeleteMock).toHaveBeenCalledExactlyOnceWith("uploads/user-1/pictures/resume.pdf");
	});

	it("requires delete permission before replacing or clearing the attached posting", async () => {
		const row = storedApplication(false, false, {
			postingFileUrl: "/api/uploads/user-1/pictures/posting.pdf",
			postingFileName: "posting.pdf",
		});
		await expect(
			applicationService.update({ id: "app-1", userId: "user-1", postingFileUrl: null, postingFileName: null }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			applicationService.update({
				id: "app-1",
				userId: "user-1",
				postingFile: pdf("replacement.pdf"),
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(row().postingFileUrl).toBe("/api/uploads/user-1/pictures/posting.pdf");
		expect(uploadFileMock).not.toHaveBeenCalled();
		expect(storageDeleteMock).not.toHaveBeenCalled();
	});

	it("removes the attached posting PDF and deletes only its file", async () => {
		const row = storedApplication(false, false, {
			postingFileUrl: "/api/uploads/user-1/pictures/posting.pdf",
			postingFileName: "posting.pdf",
		});
		await applicationService.removeDocument({ id: "app-1", userId: "user-1", kind: "posting" });
		expect(row().postingFileUrl).toBeNull();
		expect(row().postingFileName).toBeNull();
		expect(storageDeleteMock).toHaveBeenCalledExactlyOnceWith("uploads/user-1/pictures/posting.pdf");
	});
});

describe("applicationService.importMany", () => {
	it("rejects another account's cover letter before inserting anything", async () => {
		setSelectResults([{ id: "user-1" }], [{ total: 0 }]);
		await expect(
			applicationService.importMany({
				userId: "user-1",
				items: [{ company: "Stripe", role: "Engineer", coverLetterId: "someone-elses-letter" }],
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(dbMock.insert).not.toHaveBeenCalled();
	});

	it("reads each type of linked document once and compares incoming URLs to one set of tracked postings", async () => {
		setSelectResults(
			[{ id: "user-1" }],
			[{ total: 2 }],
			[{ total: 1 }],
			[{ sourceUrl: "https://jobs.example.test/3?utm_medium=email" }],
		);
		await expect(
			applicationService.importMany({
				userId: "user-1",
				items: [1, 2, 3].map((n) => ({
					company: "Company",
					role: "Engineer",
					resumeId: "resume-" + (n % 2),
					coverLetterId: "letter",
					sourceUrl: "https://jobs.example.test/" + n,
				})),
			}),
		).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("already tracked") });
		expect(dbMock.select).toHaveBeenCalledTimes(4);
		expect(dbMock.insert).not.toHaveBeenCalled();
	});

	it("saves the sent version for rows imported at Applied or later", async () => {
		const data = structuredClone((await import("@reactive-resume/schema/resume/default")).defaultResumeData);
		setSelectResults([{ id: "user-1" }], [{ total: 1 }], [{ id: "resume-1", data }]);
		const values = vi.fn().mockResolvedValue(undefined);
		dbMock.insert.mockReturnValue({ values });

		await expect(
			applicationService.importMany({
				userId: "user-1",
				items: [{ company: "Stripe", role: "Engineer", status: "applied", resumeId: "resume-1" }],
			}),
		).resolves.toEqual({ imported: 1 });

		expect(writeVersionMock).toHaveBeenCalledWith(expect.anything(), "user-1", [
			expect.objectContaining({ documentId: "resume-1", data, copies: [{ name: "Stripe", id: expect.any(String) }] }),
		]);
		expect(values).toHaveBeenCalledWith([
			expect.objectContaining({
				submittedAt: expect.any(Date),
				sentResumeVersionId: writeVersionMock.mock.calls[0]?.[2][0].copies[0].id,
				sentCheckScore: expect.any(Number),
			}),
		]);
		expect(dbMock.update).not.toHaveBeenCalled();
	});
});
