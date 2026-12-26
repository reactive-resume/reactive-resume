import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { copyCoverLetterStyle } from "@reactive-resume/resume/cover-letter";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";

const mocks = vi.hoisted(() => ({
	select: vi.fn(),
	predicates: [] as unknown[],
	getResume: vi.fn(),
	readAiUsage: vi.fn(),
	exportCareer: vi.fn(),
	getApplicationProfile: vi.fn(),
	getPipeline: vi.fn(),
}));
vi.mock("@reactive-resume/db/client", () => ({ db: { select: mocks.select } }));
vi.mock("@reactive-resume/db/schema", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@reactive-resume/db/schema")>();
	return {
		...actual,
		user: { id: "user.id" },
		resume: { userId: "resume.userId" },
		coverLetter: { id: "coverLetter.id", userId: "coverLetter.userId", archivedAt: "coverLetter.archivedAt" },
		application: { userId: "application.userId" },
		aiContentReport: { userId: "aiContentReport.userId" },
		resumeVersion: { userId: "resumeVersion.userId" },
		coverLetterVersion: { userId: "coverLetterVersion.userId" },
		aiRequest: { userId: "aiRequest.userId" },
		resumeWritingReview: { userId: "resumeWritingReview.userId" },
	};
});
vi.mock("drizzle-orm", async (importOriginal) => {
	const actual = await importOriginal<typeof import("drizzle-orm")>();
	return {
		...actual,
		and: (...clauses: unknown[]) => ({ and: clauses }),
		eq: (column: unknown, value: unknown) => ({ column, value }),
		inArray: (column: unknown, values: unknown[]) => ({ inArray: [column, values] }),
		isNull: (column: unknown) => ({ isNull: column }),
	};
});
vi.mock("@reactive-resume/env/server", () => ({ env: {} }));
vi.mock("@reactive-resume/auth/config", () => ({ isCustomOAuthProviderEnabled: () => false }));
vi.mock("../storage/service", () => ({ getStorageService: vi.fn() }));
vi.mock("../ai/usage", () => ({ assertAiOperations: vi.fn(), readAiUsage: mocks.readAiUsage }));
vi.mock("../resume/service", () => ({ resumeService: { getById: mocks.getResume } }));
vi.mock("../applications/lanes", () => ({ applicationLaneService: { get: mocks.getPipeline } }));
vi.mock("../career/service", () => ({ careerService: { exportData: mocks.exportCareer } }));
vi.mock("../application-profile/service", () => ({ applicationProfileService: { get: mocks.getApplicationProfile } }));
vi.mock("../feedback/service", () => ({
	feedbackService: { exportData: vi.fn().mockResolvedValue({ links: [], comments: [], events: [] }) },
}));
const { authService } = await import("./service");

function excludesArchived(predicate: unknown): boolean {
	if (!predicate || typeof predicate !== "object") return false;
	if ("isNull" in predicate && predicate.isNull === "coverLetter.archivedAt") return true;
	if ("and" in predicate && Array.isArray(predicate.and)) return predicate.and.some(excludesArchived);
	return false;
}

function requestedLetterId(predicate: unknown): string | undefined {
	if (!predicate || typeof predicate !== "object") return undefined;
	if (
		"column" in predicate &&
		"value" in predicate &&
		predicate.column === "coverLetter.id" &&
		typeof predicate.value === "string"
	)
		return predicate.value;
	if ("and" in predicate && Array.isArray(predicate.and)) {
		for (const clause of predicate.and) {
			const id = requestedLetterId(clause);
			if (id) return id;
		}
	}
	return undefined;
}

describe("account backup", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.predicates.length = 0;
		mocks.readAiUsage.mockResolvedValue([]);
		mocks.getPipeline.mockResolvedValue({ revision: 0, lanes: [] });
		mocks.getApplicationProfile.mockResolvedValue({
			data: { email: "private@example.test" },
			reviewedAt: "2030-01-01T00:00:00.000Z",
			revision: "profile-revision",
		});
	});

	it.each([false, true])(
		"includes owned letters, applications and career data alongside resumes (linked: %s)",
		async (linked) => {
			const letter = {
				id: "letter",
				name: "Saved",
				recipient: "",
				content: "<p>Body</p>",
				style: copyCoverLetterStyle(defaultResumeData),
				layout: "freeform" as const,
				recipientName: "",
				recipientCompany: "",
				letterDate: null,
				senderLinked: linked,
				designLinked: linked,
				isLocked: false,
				sourceResumeId: linked ? "resume" : null,
				sourceApplicationId: null,
				revision: 1,
				archivedAt: null,
				createdAt: new Date(),
				updatedAt: new Date(),
			};
			const archivedLetter = {
				...structuredClone(letter),
				id: "archived-letter",
				name: "Archived",
				archivedAt: new Date("2026-04-01T00:00:00.000Z"),
			};
			const linkedResume = structuredClone(defaultResumeData);
			linkedResume.basics.name = "Current sender";
			linkedResume.metadata.template = "gengar";
			mocks.getResume.mockResolvedValue({ id: "resume", data: linkedResume });

			const expectedStyle = structuredClone(letter.style);
			if (linked) {
				expectedStyle.basics.name = "Current sender";
				expectedStyle.metadata.template = "gengar";
			}
			const career = {
				facts: [
					{
						id: "fact",
						text: "I led a warehouse migration.",
						source: { kind: "manual", id: "career-note", quote: "I led a warehouse migration." },
					},
				],
				artifacts: [
					{
						id: "brief",
						data: { kind: "brief", markdown: "Discuss the warehouse migration." },
						evidence: { factIds: ["fact"], sources: [] },
					},
				],
				transcripts: [{ id: "transcript", original: "I lead the migration.", edited: "I led the migration." }],
			};
			mocks.exportCareer.mockResolvedValue(career);
			const aiRequests = [{ id: "request", operationId: "operation", action: "writing-review", model: "model" }];
			const writingReviews = [{ resumeId: "resume", aiOperationId: "operation", inputText: "Owned wording" }];
			const application = { id: "application", userId: "owner", company: "Lumen", role: "Designer" };
			const storedLetters = [letter, archivedLetter];
			const tableRows = new Map<unknown, unknown[]>([
				["user.id", [{ id: "owner", name: "Owner" }]],
				["resume.userId", [{ id: "resume", data: defaultResumeData }]],
				["application.userId", [application]],
				[
					"resumeVersion.userId",
					[
						{
							id: "approved-resume-version",
							userId: "owner",
							resumeId: "resume",
							kind: "named",
							data: defaultResumeData,
						},
					],
				],
				[
					"coverLetterVersion.userId",
					[{ id: "approved-letter-version", userId: "owner", coverLetterId: "letter", kind: "named", data: letter }],
				],
				["aiContentReport.userId", [{ id: "report", userId: "owner", content: "Reported output" }]],
				["aiRequest.userId", aiRequests],
				["resumeWritingReview.userId", writingReviews],
			]);
			mocks.select.mockImplementation(() => ({
				from: (table: { id?: string; userId?: string }) => ({
					where: (predicate: unknown) => {
						mocks.predicates.push(predicate);
						if (table.userId === "coverLetter.userId") {
							const id = requestedLetterId(predicate);
							let rows = excludesArchived(predicate)
								? storedLetters.filter((item) => item.archivedAt === null)
								: storedLetters;
							if (id) rows = rows.filter((item) => item.id === id);
							return Promise.resolve(rows);
						}
						return Promise.resolve(tableRows.get(table.userId ?? table.id) ?? []);
					},
				}),
			}));
			const exported = await authService.exportData({ userId: "owner" });
			expect(exported).toMatchObject({
				coverLetters: [
					{ id: "letter", style: expectedStyle },
					{ id: "archived-letter", style: expectedStyle },
				],
				resumes: [{ id: "resume" }],
			});
			// Applications come along, without the owner's id.
			expect(exported.applications).toEqual([{ id: "application", company: "Lumen", role: "Designer" }]);
			expect(mocks.predicates).toContainEqual({ column: "coverLetter.userId", value: "owner" });
			expect(mocks.exportCareer).toHaveBeenCalledExactlyOnceWith("owner");
			expect(exported.career).toEqual({ ...career, aiRequests, writingReviews });
			expect(mocks.predicates).toContainEqual({ column: "aiRequest.userId", value: "owner" });
			expect(mocks.predicates).toContainEqual({ column: "resumeWritingReview.userId", value: "owner" });
			expect(mocks.getApplicationProfile).toHaveBeenCalledExactlyOnceWith("owner");
			expect(exported.applicationProfile).toMatchObject({
				data: { email: "private@example.test" },
				revision: "profile-revision",
			});
			expect(exported.applicationPipeline).toEqual({ revision: 0, lanes: [] });
			expect(exported.documentVersions).toMatchObject({
				resumes: [{ id: "approved-resume-version", resumeId: "resume" }],
				letters: [{ id: "approved-letter-version", coverLetterId: "letter" }],
			});
			expect(exported.documentVersions.resumes[0]).not.toHaveProperty("userId");
			expect(mocks.predicates).toContainEqual({ column: "resumeVersion.userId", value: "owner" });
			expect(mocks.predicates).toContainEqual({ column: "coverLetterVersion.userId", value: "owner" });
			expect(mocks.getPipeline).toHaveBeenCalledExactlyOnceWith("owner");
			expect(exported.aiContentReports).toEqual([{ id: "report", userId: "owner", content: "Reported output" }]);
			expect(mocks.predicates).toContainEqual({ column: "aiContentReport.userId", value: "owner" });
		},
	);

	it("keeps stored style when an archived linked letter points at an archived resume", async () => {
		const archivedLetter = {
			id: "archived-letter",
			name: "Archived",
			recipient: "",
			content: "<p>Body</p>",
			style: copyCoverLetterStyle(defaultResumeData),
			layout: "freeform" as const,
			recipientName: "",
			recipientCompany: "",
			letterDate: null,
			senderLinked: true,
			designLinked: true,
			isLocked: false,
			sourceResumeId: "archived-resume",
			sourceApplicationId: null,
			revision: 1,
			archivedAt: new Date("2026-04-01T00:00:00.000Z"),
			createdAt: new Date(),
			updatedAt: new Date(),
		};
		mocks.getResume.mockRejectedValue(new Error("NOT_FOUND"));
		mocks.exportCareer.mockResolvedValue({ facts: [], artifacts: [], transcripts: [] });
		mocks.select.mockImplementation(() => ({
			from: (table: { id?: string; userId?: string }) => ({
				where: (predicate: unknown) => {
					if (table.id === "user.id") return Promise.resolve([{ id: "owner", name: "Owner" }]);
					if (table.userId === "coverLetter.userId")
						return Promise.resolve(excludesArchived(predicate) ? [] : [archivedLetter]);
					return Promise.resolve([]);
				},
			}),
		}));

		const exported = await authService.exportData({ userId: "owner" });

		expect(exported.coverLetters).toHaveLength(1);
		expect(exported.coverLetters[0]).toMatchObject({ id: "archived-letter", style: archivedLetter.style });
	});
});
