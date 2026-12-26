import type { DbOrTx } from "@reactive-resume/db/client";
import type { ApplicationStatus } from "@reactive-resume/schema/applications/data";
import { ORPCError } from "@orpc/client";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import * as schema from "@reactive-resume/db/schema";
import { lintResumeForAts } from "@reactive-resume/resume/ats";
import { copyCoverLetterStyle } from "@reactive-resume/resume/cover-letter";
import { EMPTY_WORKSPACE, submissionReviewSchema } from "@reactive-resume/schema/career";
import { coverLetterSchema } from "@reactive-resume/schema/cover-letter/data";
import { generateId } from "@reactive-resume/utils/string";
import { writeSentLetters } from "../cover-letters/versions";
import { isLive } from "../documents/live";
import { writeSentResumes } from "../resume/version-history";

// Stages at which an application has been sent.
const SENT_STAGES = new Set<ApplicationStatus>(["applied", "screening", "interview", "offer"]);

/** Whether a stage means the application has already been sent (and so carries a submission record). */
export const isSentStage = (status: ApplicationStatus) => SENT_STAGES.has(status);

type ApplicationRow = typeof schema.application.$inferSelect;

type SubmissionHistory = Pick<
	ApplicationRow,
	"status" | "activity" | "sentResumeVersionId" | "sentCoverLetterVersionId" | "submittedAt"
>;

/**
 * Whether this application has already been submitted at any point in its life. The immediate status alone is not
 * enough: a Closed job may have been Applied earlier, and reopening it must not turn a late-linked draft into a new
 * sent receipt. `submittedAt` is durable (timeline edits cannot remove it); sent versions and a stage entry in a sent
 * stage are fallbacks for rows created before the marker existed. appliedAt is not sound (Saved rows carry a default).
 */
export const hasSubmitted = (row: SubmissionHistory) =>
	row.submittedAt != null ||
	isSentStage(row.status) ||
	Boolean(row.sentResumeVersionId) ||
	Boolean(row.sentCoverLetterVersionId) ||
	row.activity.some((entry) => entry.type === "stage" && isSentStage(entry.stage));

export type FirstSubmission = LinkedApplication &
	Pick<ApplicationRow, "activity" | "resumeFileUrl" | "coverLetterUrl"> & { submittedAt: Date };

/** Capture the current checklist and whether drafts exist inside the upsert. Neither the answers
 * themselves nor the rest of the workspace have to cross the database connection. */
export async function recordSubmissionReviews(client: DbOrTx, userId: string, submissions: FirstSubmission[]) {
	if (!submissions.length) return;
	const workspace = schema.careerWorkspace;
	const pending = submissions.map((row) => {
		const submissionReview = {
			at: row.submittedAt.toISOString(),
			checklist: [],
			documents: Boolean(row.resumeId || row.coverLetterId || row.resumeFileUrl || row.coverLetterUrl),
			answers: false,
			answerVersionId: null,
			stageEntryId:
				row.activity.findLast(
					(entry) => entry.type === "stage" && entry.stage === "applied" && entry.canonicalTransition !== false,
				)?.id ?? null,
		};
		return { applicationId: row.id, userId, data: EMPTY_WORKSPACE, submissionReview };
	});
	const reviews = await client
		.insert(workspace)
		.values(pending)
		.onConflictDoUpdate({
			target: workspace.applicationId,
			set: {
				submissionReview: sql`excluded.submission_review || jsonb_build_object(
					'checklist', coalesce(${workspace.data}->'checklist', '[]'::jsonb),
					'answers', coalesce(jsonb_array_length(${workspace.data}->'answers'), 0) > 0
				)`,
				// A first submission must leave the draft's edit time intact.
				updatedAt: sql`${workspace.updatedAt}`,
			},
			setWhere: sql`${eq(workspace.userId, userId)} and ${isNull(workspace.submissionReview)}`,
		})
		.returning({ checklist: sql<unknown>`${workspace.submissionReview}->'checklist'` });
	// Keep validation of the copied field inside the transaction, including on legacy workspaces.
	for (const review of reviews) submissionReviewSchema.shape.checklist.parse(review.checklist);
}

type LinkedApplication = Pick<ApplicationRow, "id" | "company"> &
	Pick<
		typeof schema.application.$inferInsert,
		"resumeId" | "coverLetterId" | "sentResumeVersionId" | "sentCoverLetterVersionId"
	>;
type Snapshot = Partial<Pick<ApplicationRow, "sentResumeVersionId" | "sentCheckScore" | "sentCoverLetterVersionId">>;

// One selection may include 200 different documents. Keep only a small group of full documents
// in JS at once. Use a consistent lock order even when the selection order differs.
function* batches(ids: Iterable<string>) {
	const ordered = [...ids].sort();
	const size = 8;
	for (let i = 0; i < ordered.length; i += size) yield ordered.slice(i, i + size);
}

/** Group by document, keeping a distinct sent version for every application. */
export async function sentDocuments(client: DbOrTx, userId: string, rows: LinkedApplication[]) {
	const snapshots = new Map<string, Snapshot>();
	const resumes = new Map<string, { id: string; name: string; snapshot: Snapshot }[]>();
	const letters = new Map<string, { id: string; name: string }[]>();
	for (const row of rows) {
		const snapshot: Snapshot = {};
		if (row.resumeId && !row.sentResumeVersionId) {
			const copies = resumes.get(row.resumeId) ?? [];
			snapshot.sentResumeVersionId = generateId();
			copies.push({ id: snapshot.sentResumeVersionId, name: row.company, snapshot });
			resumes.set(row.resumeId, copies);
		}
		if (row.coverLetterId && !row.sentCoverLetterVersionId) {
			const copies = letters.get(row.coverLetterId) ?? [];
			snapshot.sentCoverLetterVersionId = generateId();
			copies.push({ id: snapshot.sentCoverLetterVersionId, name: row.company });
			letters.set(row.coverLetterId, copies);
		}
		snapshots.set(row.id, snapshot);
	}

	const resume = schema.resume;
	const lockedResumes = (ids: string[]) =>
		client
			.select({ id: resume.id, data: resume.data, aiOperationIds: resume.aiOperationIds })
			.from(resume)
			.where(and(inArray(resume.id, ids), eq(resume.userId, userId), isLive(resume)))
			.orderBy(resume.id)
			.for("update");

	for (const ids of batches(resumes.keys())) {
		const records = await lockedResumes(ids);
		if (records.length !== ids.length)
			throw new ORPCError("NOT_FOUND", { message: "The linked resume is unavailable. Restore it before submitting." });
		await writeSentResumes(
			client,
			userId,
			records.map(({ id, data, aiOperationIds }) => {
				const score = lintResumeForAts(data).score;
				const copies = (resumes.get(id) ?? []).map(({ id, name, snapshot }) => {
					snapshot.sentCheckScore = score;
					return { id, name };
				});
				return { documentId: id, data, aiOperationIds, copies };
			}),
		);
	}

	const table = schema.coverLetter;
	for (const ids of batches(letters.keys())) {
		const records = await client
			.select()
			.from(table)
			.where(and(inArray(table.id, ids), eq(table.userId, userId), isLive(table)))
			.orderBy(table.id)
			.for("update");
		if (records.length !== ids.length)
			throw new ORPCError("NOT_FOUND", { message: "The linked letter is unavailable. Restore it before submitting." });
		const parsed = records.map((record) => coverLetterSchema.parse(record));
		const sourceIds = new Set(
			parsed.flatMap((letter) =>
				letter.sourceResumeId && (letter.senderLinked || letter.designLinked) ? [letter.sourceResumeId] : [],
			),
		);
		const sources = sourceIds.size ? await lockedResumes([...sourceIds]) : [];
		await writeSentLetters(
			client,
			userId,
			parsed.map((letter) => {
				const source = sources.find((item) => item.id === letter.sourceResumeId);
				if (source && (letter.senderLinked || letter.designLinked)) {
					const linked = copyCoverLetterStyle(source.data, letter.style.sectionId, letter.style.itemId);
					letter.style = {
						...letter.style,
						...(letter.senderLinked ? { basics: linked.basics, picture: linked.picture } : {}),
						...(letter.designLinked ? { metadata: linked.metadata } : {}),
					};
				}
				return { documentId: letter.id, data: letter, copies: letters.get(letter.id) ?? [] };
			}),
		);
	}
	return snapshots;
}

/**
 * Once an application has been sent (Applied or later), its linked resume is saved as a "sent" version, named after
 * the company, with its Check score at the time, and so is its linked letter. The application keeps pointing at
 * them, so it can open exactly what went out while the documents move on.
 */
export async function recordSentResume(
	row: ApplicationRow,
	client: DbOrTx,
	previouslySubmitted = false,
): Promise<ApplicationRow> {
	if (!SENT_STAGES.has(row.status)) return row;
	const changes: Partial<ApplicationRow> = {};
	const recordedAt = row.submittedAt ?? new Date();
	// The first sent snapshot also fixes the durable lifetime submission marker. Later timeline edits cannot erase it.
	if (!row.submittedAt) changes.submittedAt = recordedAt;

	if (!row.submittedAt && !previouslySubmitted)
		await recordSubmissionReviews(client, row.userId, [{ ...row, submittedAt: recordedAt }]);
	const snapshots = await sentDocuments(client, row.userId, [row]);
	Object.assign(changes, snapshots.get(row.id));
	if (Object.keys(changes).length === 0) return row;
	const [updated] = await client
		.update(schema.application)
		.set(changes)
		.where(eq(schema.application.id, row.id))
		.returning();
	return updated ?? row;
}
