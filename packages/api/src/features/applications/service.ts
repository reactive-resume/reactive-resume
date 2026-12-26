import type { ApplicationDocumentKind, EditableFields } from "../../dto/application";
import type { DbOrTx } from "@reactive-resume/db/client";
import type {
	AiMetadata,
	ApplicationClosedReason,
	ApplicationStatus,
	ApplicationTimelineEntry,
	InterviewDetails,
} from "@reactive-resume/schema/applications/data";
import type { SQL } from "drizzle-orm";
import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/client";
import { and, arrayContains, count, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as schema from "@reactive-resume/db/schema";
import { latestStageEntryId } from "@reactive-resume/schema/applications/data";
import { SUBMITTED_DOCUMENT_LOCKED } from "@reactive-resume/schema/applications/errors";
import { isDateOnlyFollowUp } from "@reactive-resume/schema/applications/follow-up";
import { applicationNavigation } from "@reactive-resume/schema/applications/navigation";
import { generateId } from "@reactive-resume/utils/string";
import { prepareRunAt } from "../career/scheduling";
import { linkLetterToApplication } from "../cover-letters/service";
import { readableByOwner } from "../documents/live";
import { isRetriedCreate, lockUser, recordCreateRequest } from "../documents/ownership";
import { uploadFile } from "../storage/service";
import { activeApplications } from "./access";
import { bulkUpdate } from "./bulk";
import { assertUntrackedPosting, findTrackedPosting, importPostingCheck } from "./duplicates";
import { insertFollowUps, syncFollowUp } from "./follow-up";
import { applicationTransitionValues, ensureApplicationPipeline } from "./lanes";
import { hasSubmitted, isSentStage, recordSentResume, sentDocuments } from "./submissions";
import { applicationTrash, deleteApplicationAttachments } from "./trash";

/**
 * Saves a new application inside the caller's transaction, under the user's lock: Add application, and Copy for a job
 * when the job is saved with its copy. Returns its ID. With a client-chosen ID, `request` is what the client asked for:
 * a retry of the same request returns the application without saving again, and any other use of the ID is refused.
 */
export async function insertApplication(
	tx: DbOrTx,
	input: {
		userId: string;
		id?: string | undefined;
		request?: unknown;
		fields: EditableFields & { company: string; role: string };
		stage?: {
			status?: ApplicationStatus | undefined;
			laneId?: string | undefined;
			closedReason?: ApplicationClosedReason | null | undefined;
		};
		at?: Date;
	},
) {
	const id = input.id ?? generateId();
	const created = input.id ? { table: "application" as const, id, userId: input.userId, request: input.request } : null;
	await lockUser(tx, input.userId);
	if (created && (await isRetriedCreate(tx, created))) return id;
	await assertUntrackedPosting(tx, input.userId, input.fields.sourceUrl);
	const { values } = await applicationTransitionValues(tx, input.userId, input.stage ?? {}, undefined, input.at);
	const [row] = await tx
		.insert(schema.application)
		.values({
			id,
			userId: input.userId,
			...input.fields,
			followUpDateOnly:
				input.fields.followUpDateOnly ??
				isDateOnlyFollowUp({
					followUpAt: input.fields.followUpAt ?? null,
					followUpDateOnly: input.fields.followUpDateOnly,
				}),
			...values,
		})
		.returning();
	if (created) await recordCreateRequest(tx, created);
	if (row) {
		await recordSentResume(row, tx);
		if (row.coverLetterId)
			await linkLetterToApplication(tx, { userId: input.userId, letterId: row.coverLetterId, applicationId: row.id });
		if (row.followUpAt) await syncFollowUp(tx, row);
	}
	return id;
}

function timelineDate(value: Date | string): Date {
	return value instanceof Date ? value : new Date(value);
}

function atFromDateString(date: string, existing?: Date | string): Date {
	const [year, month, day] = date.split("-").map(Number);
	if (!year || !month || !day) throw new ORPCError("BAD_REQUEST", { message: "Enter the date as YYYY-MM-DD." });

	const existingDate = existing ? timelineDate(existing) : undefined;

	const parsed = new Date(
		Date.UTC(
			year,
			month - 1,
			day,
			existingDate?.getUTCHours() ?? 12,
			existingDate?.getUTCMinutes() ?? 0,
			existingDate?.getUTCSeconds() ?? 0,
			existingDate?.getUTCMilliseconds() ?? 0,
		),
	);
	if (timelineDay(parsed) !== date) throw new ORPCError("BAD_REQUEST", { message: "Enter the date as YYYY-MM-DD." });

	return parsed;
}

function noteEntry(text: string, date?: string): Extract<ApplicationTimelineEntry, { type: "note" }> {
	return { id: generateId(), type: "note", text, at: date ? atFromDateString(date) : new Date() };
}

function interviewAt(value: string): Date {
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime()))
		throw new ORPCError("BAD_REQUEST", { message: "Enter a valid interview date and time." });
	return parsed;
}

function interviewEntry(at: string, details: InterviewDetails): ApplicationTimelineEntry {
	return { id: generateId(), type: "interview", at: interviewAt(at), ...details };
}

function timelineDay(value: Date | string) {
	return timelineDate(value).toISOString().slice(0, 10);
}

function sortTimeline(activity: ApplicationTimelineEntry[]): ApplicationTimelineEntry[] {
	if (activity.length < 2) return activity;
	return [...activity].sort(
		(a, b) =>
			new Date(b.at).getTime() - new Date(a.at).getTime() ||
			(b.type === "stage" ? (b.writeSequence ?? 0) : 0) - (a.type === "stage" ? (a.writeSequence ?? 0) : 0),
	);
}

/** Lane-only transitions also anchor the current stage. Retirement preserves the last event's identity. */
function currentStageAnchor(activity: ApplicationTimelineEntry[], status: ApplicationStatus) {
	const id = latestStageEntryId(activity);
	return (
		activity.find((entry) => entry.id === id && entry.type === "stage" && entry.stage === status) ??
		sortTimeline(activity).find((entry) => entry.type === "stage" && entry.stage === status)
	);
}

function assertCurrentStageAnchorLatest(
	activity: ApplicationTimelineEntry[],
	status: ApplicationStatus,
	anchorId?: string,
) {
	// Capture identity before editing dates; re-resolving after a date edit could select another lane's event.
	const anchor = anchorId ? activity.find((entry) => entry.id === anchorId) : currentStageAnchor(activity, status);
	if (!anchor)
		throw new ORPCError("BAD_REQUEST", {
			message: "This application's timeline is missing its current stage. Reload the application and try again.",
		});
	if (anchor.type === "stage" && anchor.dateUnknown) return;
	const anchorDay = timelineDay(anchor.at);
	if (activity.some((entry) => entry.type === "stage" && !entry.dateUnknown && timelineDay(entry.at) > anchorDay)) {
		throw new ORPCError("BAD_REQUEST", { message: "Choose a current stage date on or after the other stage dates." });
	}
}

function appliedAtFromTimeline(activity: ApplicationTimelineEntry[], fallback: Date): Date {
	const sorted = sortTimeline(activity).filter(
		(entry) => entry.type !== "stage" || entry.canonicalTransition !== false,
	);
	const applied = sorted.find((entry) => entry.type === "stage" && entry.stage === "applied");
	const fallbackEntry = sorted.at(-1);
	return applied ? timelineDate(applied.at) : fallbackEntry ? timelineDate(fallbackEntry.at) : fallback;
}

// All reads/writes filter on userId — the single ownership guard every route funnels through.
async function requireOwned(id: string, userId: string) {
	const [row] = await db
		.select()
		.from(schema.application)
		.where(and(eq(schema.application.id, id), activeApplications(userId)));
	if (!row) throw new ORPCError("NOT_FOUND");
	return row;
}

export async function assertApplicationVersion(
	reader: DbOrTx,
	userId: string,
	expected: { id: string; updatedAt: Date },
) {
	const [current] = await reader
		.select({ updatedAt: schema.application.updatedAt })
		.from(schema.application)
		.where(and(eq(schema.application.id, expected.id), activeApplications(userId)))
		.for("share");
	if (!current) throw new ORPCError("NOT_FOUND");
	if (current.updatedAt.getTime() !== expected.updatedAt.getTime())
		throw new ORPCError("CONFLICT", { message: "The application changed. Review it and try again." });
}

/** Use the same visibility as a full document read. Avoid loading contents, linked styles and AI usage to check IDs. */
async function assertLinkedDocuments(
	reader: DbOrTx,
	userId: string,
	items: Pick<EditableFields, "resumeId" | "coverLetterId">[],
) {
	for (const key of ["resumeId", "coverLetterId"] as const) {
		const ids = [...new Set(items.map((item) => item[key]).filter((id): id is string => !!id))];
		if (ids.length === 0) continue;
		const table = key === "resumeId" ? schema.resume : schema.coverLetter;
		const [row] = await reader
			.select({ total: count() })
			.from(table)
			.where(readableByOwner(table, userId, ids));
		if (row?.total !== ids.length) throw new ORPCError("NOT_FOUND");
	}
}

type ApplicationRow = typeof schema.application.$inferSelect;

/**
 * A rescheduled round moves its briefings with it (24h, 2h or the morning before the new time); a removed round pauses
 * them and says so in Today. Either way, work already queued for the old time is canceled.
 */
async function followInterviewSchedules(
	tx: DbOrTx,
	userId: string,
	applicationId: string,
	interviewId: string,
	at: Date | null,
) {
	const schedules = await tx
		.select()
		.from(schema.careerSchedule)
		.where(
			and(
				eq(schema.careerSchedule.userId, userId),
				eq(schema.careerSchedule.applicationId, applicationId),
				eq(schema.careerSchedule.interviewId, interviewId),
			),
		)
		.orderBy(schema.careerSchedule.id)
		.for("update");
	if (!schedules.length) return;
	await tx
		.update(schema.careerJob)
		.set({ status: "canceled", lease: null, leaseUntil: null })
		.where(
			and(
				eq(schema.careerJob.userId, userId),
				inArray(
					schema.careerJob.scheduleId,
					schedules.map((row) => row.id),
				),
				inArray(schema.careerJob.status, ["queued", "running"]),
			),
		);
	const now = Date.now();
	for (const schedule of schedules) {
		const nextRunAt = at
			? prepareRunAt(at, (schedule.lead ?? "24h") as "24h" | "2h" | "morning", schedule.timezone)
			: null;
		await tx
			.update(schema.careerSchedule)
			.set(
				nextRunAt
					? {
							nextRunAt,
							lastQueuedAt: null,
							// As when a schedule is saved: a lead that has already passed never becomes an immediate paid run.
							...(nextRunAt.getTime() <= now ? { enabled: false } : {}),
						}
					: { enabled: false },
			)
			.where(eq(schema.careerSchedule.id, schedule.id));
	}
	if (at || !schedules.some((schedule) => schedule.enabled)) return;
	await tx.insert(schema.careerNotification).values({
		userId,
		applicationId,
		key: `interview-removed:${generateId()}`,
		notice: { type: "briefing-paused" },
		url: `/dashboard/career?schedule=${encodeURIComponent(schedules[0]?.id ?? "")}`,
	});
}

function documentFields(kind: ApplicationDocumentKind) {
	return kind === "resume"
		? ({
				file: "resumeFile",
				url: "resumeFileUrl",
				name: "resumeFileName",
			} as const)
		: kind === "posting"
			? ({
					file: "postingFile",
					url: "postingFileUrl",
					name: "postingFileName",
				} as const)
			: ({
					file: "coverLetterFile",
					url: "coverLetterUrl",
					name: "coverLetterName",
				} as const);
}

type UploadedDocumentFields = Pick<
	EditableFields,
	"resumeFileUrl" | "resumeFileName" | "coverLetterUrl" | "coverLetterName" | "postingFileUrl" | "postingFileName"
>;

type DocumentFiles = {
	resumeFile?: File | undefined;
	coverLetterFile?: File | undefined;
	postingFile?: File | undefined;
};

// One request owns the uploads and record write; browser dismissal cannot strand an upload.
async function withDocumentFiles<T>(
	userId: string,
	files: DocumentFiles,
	save: (fields: UploadedDocumentFields) => Promise<T>,
) {
	const uploadedFields: UploadedDocumentFields = {};
	try {
		// ponytail: at most three sequential uploads; use allSettled if measured latency warrants concurrency.
		for (const kind of ["resume", "cover-letter", "posting"] as const) {
			const fields = documentFields(kind);
			const file = files[fields.file];
			if (!file) continue;
			if (file.type !== "application/pdf") {
				throw new ORPCError("BAD_REQUEST", { message: "Attach a PDF file." });
			}
			const uploaded = await uploadFile({
				userId,
				data: new Uint8Array(await file.arrayBuffer()),
				contentType: file.type,
			});
			uploadedFields[fields.url] = uploaded.url;
			// Native pickers can hand over a nameless Blob; keep a useful filename in that case.
			uploadedFields[fields.name] = file.name && file.name !== "blob" ? file.name : `${kind}.pdf`;
		}
		return await save(uploadedFields);
	} catch (error) {
		// The record may already have committed before later work failed. Never delete referenced files.
		await deleteApplicationAttachments(userId, [uploadedFields]).catch(() => {});
		throw error;
	}
}

// Hash the stored snapshot before display sorting; a timestamp alone can collide within one millisecond.
const applicationReplyVersion = (row: ApplicationRow) => createHash("sha256").update(JSON.stringify(row)).digest("hex");
const applicationContactsVersion = (row: Pick<ApplicationRow, "contacts">) =>
	createHash("sha256").update(JSON.stringify(row.contacts)).digest("hex");
function applicationView(row: ApplicationRow) {
	const { userId: _userId, ...item } = row;
	return {
		...item,
		activity: sortTimeline(item.activity),
		replyVersion: applicationReplyVersion(row),
		contactsVersion: applicationContactsVersion(row),
	};
}

const navigationColumns = {
	id: schema.application.id,
	status: schema.application.status,
	appliedAt: schema.application.appliedAt,
	followUpAt: schema.application.followUpAt,
	followUpDateOnly: schema.application.followUpDateOnly,
	resumeId: schema.application.resumeId,
	coverLetterId: schema.application.coverLetterId,
	sentResumeVersionId: schema.application.sentResumeVersionId,
	sentCoverLetterVersionId: schema.application.sentCoverLetterVersionId,
};

const choiceColumns = {
	id: schema.application.id,
	company: schema.application.company,
	role: schema.application.role,
	status: schema.application.status,
	resumeId: schema.application.resumeId,
	coverLetterId: schema.application.coverLetterId,
	sentCoverLetterVersionId: schema.application.sentCoverLetterVersionId,
};

const applicationSummarySelect = {
	...navigationColumns,
	company: schema.application.company,
	role: schema.application.role,
	location: schema.application.location,
	salary: schema.application.salary,
	closedReason: schema.application.closedReason,
	resumeFileUrl: schema.application.resumeFileUrl,
	coverLetterUrl: schema.application.coverLetterUrl,
	source: schema.application.source,
	tags: schema.application.tags,
	sourceUrl: schema.application.sourceUrl,
	matchScore: schema.application.matchScore,
	followUpNote: schema.application.followUpNote,
	contacts: schema.application.contacts,
	activity: sql<ApplicationTimelineEntry[]>`(select coalesce(jsonb_agg(case when entry->>'type' = 'note'
		then entry || '{"text":"Followed up"}'::jsonb else entry end), '[]'::jsonb)
		from jsonb_path_query(${schema.application.activity},
		'$[*] ? (@.type == "stage" || @.type == "interview" || (@.type == "note" && exists(@.followedUp)))') as entry)`.mapWith(
		sortTimeline,
	),
	createdAt: schema.application.createdAt,
	updatedAt: schema.application.updatedAt,
	laneId: schema.application.laneId,
};

/** Saved and closed jobs without a reminder only supply interview labels. For a lone
 * Applied event at the recorded submission time, the legacy appliedAt fallback gives
 * the identical stage, sent and reply dates. Keep unknown dates and later moves. */
function agendaTimeline(job: AgendaRow) {
	const { activity, status, followUpAt, appliedAt } = job;
	if (!activity.length) return activity;
	if ((status === "saved" || status === "closed") && !followUpAt) {
		return activity.filter((entry) => entry.type === "interview");
	}
	const entry = activity[0];
	if (
		status === "applied" &&
		activity.length === 1 &&
		entry?.type === "stage" &&
		entry.stage === status &&
		!entry.dateUnknown &&
		new Date(entry.at).getTime() === appliedAt.getTime()
	) {
		return [];
	}
	return activity;
}

type AgendaRow = Pick<
	ApplicationRow,
	keyof typeof navigationColumns | "company" | "role" | "closedReason" | "followUpNote" | "activity"
> &
	Partial<Pick<ApplicationRow, "location" | "salary" | "laneId">>;

/** Most job rows have neither a reminder note nor sent documents. Omit these keys
 * when empty. Keep an explicit false for exact reminders, including UTC midnight. */
function agendaItem(job: AgendaRow) {
	return {
		id: job.id,
		company: job.company,
		role: job.role,
		status: job.status,
		...(job.closedReason !== null && { closedReason: job.closedReason }),
		// Every agenda row has this timestamp. Only sent and attention rows need a Date in the sidebar.
		appliedAt: job.appliedAt.getTime(),
		activity: agendaTimeline(job),
		...(job.followUpAt !== null && { followUpAt: job.followUpAt, followUpDateOnly: job.followUpDateOnly }),
		...(job.followUpNote !== null && { followUpNote: job.followUpNote }),
		...(job.resumeId !== null && { resumeId: job.resumeId }),
		...(job.coverLetterId !== null && { coverLetterId: job.coverLetterId }),
		...(job.sentResumeVersionId !== null && { sentResumeVersionId: job.sentResumeVersionId }),
		...(job.sentCoverLetterVersionId !== null && { sentCoverLetterVersionId: job.sentCoverLetterVersionId }),
		...(job.laneId != null && { laneId: job.laneId }),
		...(job.location != null && { location: job.location }),
		...(job.salary != null && { salary: job.salary }),
	};
}

/** Offers can move a job. When the sidebar doesn't need its timeline, preserve the
 * latest stage ID first, plus the others to recognize earlier optimistic writes. */
function offerItem(job: AgendaRow) {
	const item = agendaItem(job);
	if (item.activity === job.activity) return item;
	const latest = latestStageEntryId(job.activity);
	if (latest === null) return item;
	const ids = [latest];
	for (const entry of job.activity) if (entry.type === "stage" && entry.id !== latest) ids.push(entry.id);
	return { ...item, stageIds: ids };
}

export const applicationService = {
	/** Share the agenda with the sidebar. Career and Offers need labels for every job,
	 * including jobs with no events and old conversations about closed jobs. */
	async agenda(userId: string, page: "today" | "career" | "offers") {
		const scope = activeApplications(userId);
		const {
			status,
			followUpAt,
			sentResumeVersionId,
			sentCoverLetterVersionId,
			company,
			role,
			closedReason,
			followUpNote,
			activity,
			updatedAt,
			id,
		} = applicationSummarySelect;
		const columns = { ...navigationColumns, company, role, closedReason, followUpNote, activity };
		const order = [sql`${updatedAt} desc nulls last`, desc(id)];
		if (page !== "today") {
			// A new offer can move an application with Undo. Keep the stage IDs,
			// lane and salary hints, without reading contacts or whole initial details.
			const { location, laneId, salary } = applicationSummarySelect;
			const items = await db
				.select({ ...columns, ...(page === "offers" ? { location, laneId, salary } : {}) })
				.from(schema.application)
				.where(scope)
				.orderBy(...order);
			const active = items.reduce((count, item) => count + Number(item.status !== "closed"), 0);
			return {
				total: items.length,
				active,
				items: page === "offers" ? items.map(offerItem) : items.map(agendaItem),
			};
		}
		// Today's first-run prompt needs the total even if the filtered agenda is empty.
		const totals = db
			.select({
				total: count().as("total"),
				active: sql<number>`count(*) filter (where ${status} <> 'closed')`.mapWith(Number).as("active"),
			})
			.from(schema.application)
			.where(scope)
			.as("totals");
		const relevant = or(
			isNotNull(sentResumeVersionId),
			isNotNull(sentCoverLetterVersionId),
			and(
				ne(status, "closed"),
				or(
					ne(status, "saved"),
					isNotNull(followUpAt),
					sql`${schema.application.activity} @? '$[*] ? (@.type == "interview")'`,
				),
			),
		);
		const rows = await db
			.select({
				total: totals.total,
				active: totals.active,
				item: columns,
			})
			.from(totals)
			.leftJoin(schema.application, and(scope, relevant))
			.orderBy(...order);
		return {
			total: rows[0]?.total ?? 0,
			active: rows[0]?.active ?? 0,
			// A left-join miss still has an empty, computed activity array.
			items: rows.flatMap(({ item }) => (item?.id != null ? [agendaItem(item)] : [])),
		};
	},

	/** Document pickers need a label, submission guards and the recipient's name.
	 * No timeline, other contact details or eager workspace data. */
	choices(userId: string) {
		const { id, contacts, updatedAt } = schema.application;
		return db
			.select({ ...choiceColumns, firstContactName: sql<string | null>`${contacts}->0->>'name'` })
			.from(schema.application)
			.where(activeApplications(userId))
			.orderBy(sql`${updatedAt} desc nulls last`, desc(id))
			.execute();
	},

	/** Keep the editor's linked job, assistant context and paired download in one read.
	 * A shared resume can belong to many jobs. Return only each lookup's first match,
	 * in the same order as the board, even when the matches overlap. */
	documentLinks(userId: string, input: { applicationId?: string | undefined; resumeId?: string | undefined }) {
		const { id, status, laneId, closedReason, appliedAt, resumeId, coverLetterId, sentResumeVersionId, updatedAt } =
			schema.application;
		const order = [sql`${updatedAt} desc nulls last`, desc(id)];
		const active = activeApplications(userId);
		const newest = (...conditions: SQL[]) =>
			inArray(
				id,
				db
					.select({ id })
					.from(schema.application)
					.where(and(active, ...conditions))
					.orderBy(...order)
					.limit(1),
			);
		const matches = [];
		if (input.applicationId) matches.push(eq(id, input.applicationId));
		if (input.resumeId) {
			const linked = eq(resumeId, input.resumeId);
			matches.push(
				newest(linked),
				newest(linked, isNotNull(coverLetterId)),
				newest(eq(status, "saved"), isNull(resumeId)),
			);
		}
		if (!matches.length) return Promise.resolve([]);
		return db
			.select({ ...choiceColumns, laneId, closedReason, appliedAt, sentResumeVersionId })
			.from(schema.application)
			.where(and(active, or(...matches)))
			.orderBy(...order)
			.execute();
	},

	async navigation(userId: string) {
		// Skip timeline expansion for rows that only contribute to the total or a sent date.
		const { status, followUpAt, activity } = applicationSummarySelect;
		const timeline = sql<ApplicationTimelineEntry[]>`case
			when ${status} = 'closed' or (${status} = 'saved' and ${followUpAt} is null) then '[]'::jsonb
			else ${activity} end`.mapWith(sortTimeline);
		const jobs = await db
			.select({ ...navigationColumns, activity: timeline })
			.from(schema.application)
			.where(activeApplications(userId));
		return applicationNavigation(jobs);
	},

	findPosting: (input: { userId: string; sourceUrl: string }) => findTrackedPosting(db, input.userId, input.sourceUrl),
	list: async (input: {
		userId: string;
		status?: ApplicationStatus;
		laneId?: string;
		tags?: string[];
		limit?: number;
		offset?: number;
	}) => {
		const where = and(
			activeApplications(input.userId),
			input.status ? eq(schema.application.status, input.status) : undefined,
			input.laneId ? eq(schema.application.laneId, input.laneId) : undefined,
			input.tags && input.tags.length > 0 ? arrayContains(schema.application.tags, input.tags) : undefined,
		);
		// Bulk imports share an update timestamp; the ID keeps their pages stable.
		const query = db
			.select()
			.from(schema.application)
			.where(where)
			.orderBy(sql`${schema.application.updatedAt} desc nulls last`, desc(schema.application.id));
		const paged = input.limit !== undefined || input.offset !== undefined;
		const [rows, totals] = await Promise.all([
			paged ? query.limit(input.limit ?? 20).offset(input.offset ?? 0) : query,
			paged ? db.select({ total: count() }).from(schema.application).where(where) : undefined,
		]);

		return { items: rows.map(applicationView), total: totals?.[0]?.total ?? rows.length };
	},

	listSummary: async (input: {
		userId: string;
		status?: ApplicationStatus;
		laneId?: string;
		tags?: string[];
		limit?: number;
		offset?: number;
		includeInitialDetails?: number;
	}) => {
		const where = and(
			activeApplications(input.userId),
			input.status ? eq(schema.application.status, input.status) : undefined,
			input.laneId ? eq(schema.application.laneId, input.laneId) : undefined,
			input.tags && input.tags.length > 0 ? arrayContains(schema.application.tags, input.tags) : undefined,
		);
		const query = db
			.select(applicationSummarySelect)
			.from(schema.application)
			.where(where)
			.orderBy(sql`${schema.application.updatedAt} desc nulls last`, desc(schema.application.id));
		const paged = input.limit !== undefined || input.offset !== undefined;
		// The projection already excludes owner IDs and orders timeline entries. Keep
		// these rows intact instead of copying the whole result once more for display.
		const [items, totals] = await Promise.all([
			paged ? query.limit(input.limit ?? 20).offset(input.offset ?? 0) : query,
			paged ? db.select({ total: count() }).from(schema.application).where(where) : undefined,
		]);
		const initialDetailCount = input.includeInitialDetails ?? 0;
		if (initialDetailCount === 0 || items.length === 0) {
			return { items, total: totals?.[0]?.total ?? items.length };
		}

		// Web keeps SQL order within each stage. Mobile differs only when the cutoff
		// falls inside a timestamp tie, so only that group needs an ID sort.
		const stageOrder: readonly ApplicationStatus[] = ["interview", "offer", "screening", "applied", "saved", "closed"];
		const buckets = new Map<ApplicationStatus, typeof items>();
		for (const item of items) {
			if (item.status === "closed" && input.status === undefined) continue;
			const bucket = buckets.get(item.status);
			if (bucket) bucket.push(item);
			else buckets.set(item.status, [item]);
		}
		const webCandidates = stageOrder.flatMap((status) => buckets.get(status) ?? []).slice(0, initialDetailCount);
		const candidateIds = new Set(webCandidates.map((item) => item.id));
		const boundary = webCandidates.at(-1);
		if (boundary) {
			const sameGroup = (item: (typeof items)[number]) =>
				item.status === boundary.status && item.updatedAt.getTime() === boundary.updatedAt.getTime();
			const mobileCount = webCandidates.filter(sameGroup).length;
			const tied = items.filter(sameGroup);
			for (const item of tied.toSorted((a, b) => a.id.localeCompare(b.id)).slice(0, mobileCount)) {
				candidateIds.add(item.id);
			}
		}
		if (candidateIds.size === 0) return { items, total: totals?.[0]?.total ?? items.length };

		// Fetch candidates together so the initial response adds one bounded query, never one query per row.
		const fullRows = await db
			.select()
			.from(schema.application)
			.where(and(activeApplications(input.userId), inArray(schema.application.id, [...candidateIds])));
		const details = new Map(fullRows.map((row) => [row.id, applicationView(row)]));
		return {
			items: items.map((item) => {
				const initialDetail = details.get(item.id);
				return initialDetail ? { ...item, initialDetail } : item;
			}),
			total: totals?.[0]?.total ?? items.length,
		};
	},

	/**
	 * Earlier applications at the same company: by default those that ended without a response (older clients word
	 * their notice that way); with `anyOutcome`, every closed one, with its outcome.
	 */
	priorNoResponse: (input: {
		userId: string;
		company: string;
		excludeId?: string | undefined;
		anyOutcome?: boolean | undefined;
	}) => {
		const at = input.anyOutcome
			? sql<Date>`coalesce((select max((entry->>'at')::timestamptz) from jsonb_array_elements(${schema.application.activity}) entry
   where entry->>'type' = 'stage' and entry->>'stage' = 'closed'), ${schema.application.updatedAt})`.mapWith(
					schema.application.updatedAt,
				)
			: sql<Date>`coalesce((select max((entry->>'at')::timestamptz) from jsonb_array_elements(${schema.application.activity}) entry
   where entry->>'type' = 'stage' and entry->>'closedReason' = 'no-response'), ${schema.application.updatedAt})`.mapWith(
					schema.application.updatedAt,
				);
		const ghosted = sql`exists
     (select 1 from jsonb_array_elements(${schema.application.activity}) entry where entry->>'type' = 'stage' and entry->>'closedReason' = 'no-response')`;
		// A reopened application that once went unanswered still counts, and still reads as "no reply".
		const outcome = input.anyOutcome
			? sql`(${schema.application.status} = 'closed' or ${ghosted})`
			: sql`((${schema.application.status} = 'closed' and ${schema.application.closedReason} = 'no-response') or ${ghosted})`;
		const closedReason = sql<ApplicationClosedReason | null>`case
     when ${schema.application.status} = 'closed' then ${schema.application.closedReason}
     when ${ghosted} then 'no-response'
     end`;
		return db
			.select({
				id: schema.application.id,
				company: schema.application.company,
				role: schema.application.role,
				at,
				closedReason,
			})
			.from(schema.application)
			.where(
				and(
					activeApplications(input.userId),
					sql`lower(regexp_replace(trim(${schema.application.company}), '\\s+', ' ', 'g')) = lower(regexp_replace(trim(${input.company}), '\\s+', ' ', 'g'))`,
					input.excludeId ? sql`${schema.application.id} <> ${input.excludeId}` : undefined,
					outcome,
				),
			)
			.orderBy(desc(at), schema.application.id)
			.limit(10);
	},

	getById: async (input: { id: string; userId: string }) => {
		return applicationView(await requireOwned(input.id, input.userId));
	},

	create: async (
		input: EditableFields &
			DocumentFiles & {
				userId: string;
				/** The new application's ID, chosen by the client so a retry can't save it twice. */
				newId?: string | undefined;
				company: string;
				role: string;
				status?: ApplicationStatus | undefined;
				laneId?: string | undefined;
				closedReason?: ApplicationClosedReason | null | undefined;
				stageEnteredAt?: string | undefined;
			},
	) => {
		const {
			userId,
			status,
			laneId,
			stageEnteredAt,
			closedReason,
			resumeFile,
			coverLetterFile,
			postingFile,
			newId,
			...fields
		} = input;
		const file = async (value: File | undefined) =>
			value && {
				name: value.name,
				size: value.size,
				type: value.type,
				sha256: createHash("sha256")
					.update(new Uint8Array(await value.arrayBuffer()))
					.digest("hex"),
			};
		const request = {
			operation: "applications.create",
			fields,
			stage: { status, laneId, closedReason, stageEnteredAt },
			files: {
				resume: await file(resumeFile),
				coverLetter: await file(coverLetterFile),
				posting: await file(postingFile),
			},
		};
		// A retry of a create that already landed (a lost response, a second press) returns the same application.
		if (newId && (await isRetriedCreate(db, { table: "application", id: newId, userId, request }))) return newId;
		await assertLinkedDocuments(db, userId, [fields]);
		return withDocumentFiles(userId, { resumeFile, coverLetterFile, postingFile }, (uploadedFields) =>
			db.transaction((tx) =>
				insertApplication(tx, {
					userId,
					id: newId,
					request,
					fields: { ...fields, ...uploadedFields },
					stage: { status, laneId, closedReason },
					at: stageEnteredAt ? atFromDateString(stageEnteredAt) : new Date(),
				}),
			),
		);
	},
	importMany: (input: {
		userId: string;
		items: (EditableFields & {
			company: string;
			role: string;
			status?: ApplicationStatus | undefined;
			laneId?: string | undefined;
			closedReason?: ApplicationClosedReason | null | undefined;
			stageEnteredAt?: string | undefined;
			applicationDate?: string | undefined;
		})[];
	}) => {
		if (!input.items.length) return Promise.resolve({ imported: 0 });
		return db.transaction(async (tx) => {
			await lockUser(tx, input.userId);
			await assertLinkedDocuments(tx, input.userId, input.items);
			const pipeline = await ensureApplicationPipeline(tx, input.userId);
			const values = [];
			const checkPosting = importPostingCheck(tx, input.userId);
			for (const { status, laneId, closedReason, stageEnteredAt, applicationDate, ...fields } of input.items) {
				await checkPosting(fields.sourceUrl);
				if (applicationDate && stageEnteredAt && stageEnteredAt < applicationDate)
					throw new ORPCError("BAD_REQUEST", { message: "Stage date must be on or after the application date." });
				const appliedDate = applicationDate ? atFromDateString(applicationDate) : undefined;
				const enteredAt = stageEnteredAt
					? atFromDateString(stageEnteredAt)
					: status === "applied" && appliedDate
						? appliedDate
						: new Date();
				const transition = await applicationTransitionValues(
					tx,
					input.userId,
					{ status, laneId, closedReason },
					undefined,
					enteredAt,
					pipeline,
				);
				let activity = (transition.values.activity ?? []).map((entry) => ({
					...entry,
					...(!stageEnteredAt && transition.values.status === "applied" && appliedDate ? { at: appliedDate } : {}),
					...(!stageEnteredAt && !(transition.values.status === "applied" && appliedDate) ? { dateUnknown: true } : {}),
				}));
				if (
					appliedDate &&
					(transition.values.status !== "applied" ||
						(!!stageEnteredAt && enteredAt.getTime() !== appliedDate.getTime()))
				) {
					const sent = await applicationTransitionValues(
						tx,
						input.userId,
						{ status: "applied" },
						undefined,
						appliedDate,
						pipeline,
					);
					activity = [...(sent.values.activity ?? []), ...activity.map((entry) => ({ ...entry, writeSequence: 2 }))];
				}
				values.push({
					id: generateId(),
					userId: input.userId,
					...fields,
					followUpDateOnly: fields.followUpDateOnly ?? isDateOnlyFollowUp({ followUpAt: fields.followUpAt ?? null }),
					...transition.values,
					activity,
					...(appliedDate ? { appliedAt: appliedDate } : {}),
				});
			}
			// An import can establish submission history but has no manual review. Include the
			// immutable receipts in the initial insert, without returning every full job description.
			const sent = values.filter((row) => isSentStage(row.status));
			const snapshots = await sentDocuments(tx, input.userId, sent);
			await tx.insert(schema.application).values(
				values.map((row) => {
					const snapshot = snapshots.get(row.id);
					if (!snapshot) return row;
					const submittedAt = new Date();
					return { ...row, ...snapshot, submittedAt, updatedAt: submittedAt };
				}),
			);
			await insertFollowUps(tx, input.userId, values);
			for (const row of values) {
				if (row.coverLetterId)
					await linkLetterToApplication(tx, {
						userId: input.userId,
						letterId: row.coverLetterId,
						applicationId: row.id,
					});
			}
			return { imported: values.length };
		});
	},

	update: async (
		input: EditableFields &
			DocumentFiles & {
				id: string;
				userId: string;
				canDeleteAttachments?: boolean;
				status?: ApplicationStatus | undefined;
				laneId?: string | undefined;
				stageEnteredAt?: string | undefined;
				closedReason?: ApplicationClosedReason | null | undefined;
			},
	) => {
		const { id, userId, canDeleteAttachments = false, ...changes } = input;
		const { notes, contacts, source, salary, tags, ...other } = changes;
		const details = { notes, contacts, source, salary, tags };

		// Inline edits cannot move the application, change links, upload files or schedule
		// reminders. Keep the owner lock and let the scoped UPDATE lock and return the row.
		if (
			Object.values(other).every((field) => field === undefined) &&
			Object.values(details).some((field) => field !== undefined)
		) {
			return db.transaction(async (tx) => {
				await lockUser(tx, userId);
				const [updated] = await tx
					.update(schema.application)
					.set(details)
					.where(and(eq(schema.application.id, id), activeApplications(userId)))
					.returning();
				if (!updated) throw new ORPCError("NOT_FOUND");
				return applicationView(updated);
			});
		}

		const existing = await requireOwned(id, userId);
		const { status, laneId, stageEnteredAt, closedReason, resumeFile, coverLetterFile, postingFile, ...fields } =
			changes;
		const assertAttachmentPermission = (current: typeof existing) => {
			if (
				!canDeleteAttachments &&
				((current.resumeFileUrl &&
					(resumeFile || (fields.resumeFileUrl !== undefined && fields.resumeFileUrl !== current.resumeFileUrl))) ||
					(current.coverLetterUrl &&
						(coverLetterFile ||
							(fields.coverLetterUrl !== undefined && fields.coverLetterUrl !== current.coverLetterUrl))) ||
					(current.postingFileUrl &&
						(postingFile || (fields.postingFileUrl !== undefined && fields.postingFileUrl !== current.postingFileUrl))))
			)
				throw new ORPCError("FORBIDDEN", {
					message: "Replacing or removing an attachment requires api:delete permission.",
				});
		};
		assertAttachmentPermission(existing);
		if (
			(existing.sentResumeVersionId && fields.resumeId !== undefined && fields.resumeId !== existing.resumeId) ||
			(existing.sentCoverLetterVersionId &&
				fields.coverLetterId !== undefined &&
				fields.coverLetterId !== existing.coverLetterId)
		) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Recorded submitted documents cannot be replaced. Prepare a copy to keep the submitted versions intact.",
				data: { reason: SUBMITTED_DOCUMENT_LOCKED },
			});
		}
		await assertLinkedDocuments(db, userId, [fields]);

		return withDocumentFiles(userId, { resumeFile, coverLetterFile, postingFile }, async (uploadedFields) => {
			const result = await db.transaction(async (tx) => {
				await lockUser(tx, userId);
				const [current] = await tx
					.select()
					.from(schema.application)
					.where(and(eq(schema.application.id, id), activeApplications(userId)))
					.for("update");
				if (!current) throw new ORPCError("NOT_FOUND");
				if (fields.followUpAt !== undefined && fields.followUpDateOnly === undefined)
					fields.followUpDateOnly =
						fields.followUpAt?.getTime() === current.followUpAt?.getTime()
							? current.followUpDateOnly
							: isDateOnlyFollowUp({ followUpAt: fields.followUpAt });
				await assertUntrackedPosting(tx, userId, fields.sourceUrl, id);
				assertAttachmentPermission(current);
				if (
					(current.sentResumeVersionId && fields.resumeId !== undefined && fields.resumeId !== current.resumeId) ||
					(current.sentCoverLetterVersionId &&
						fields.coverLetterId !== undefined &&
						fields.coverLetterId !== current.coverLetterId)
				)
					throw new ORPCError("BAD_REQUEST", {
						message:
							"Recorded submitted documents cannot be replaced. Prepare a copy to keep the submitted versions intact.",
						data: { reason: SUBMITTED_DOCUMENT_LOCKED },
					});
				const { values, transition } = await applicationTransitionValues(
					tx,
					userId,
					{ status, laneId, closedReason },
					current,
					stageEnteredAt ? atFromDateString(stageEnteredAt) : new Date(),
				);
				if (
					!transition.changed &&
					Object.values(fields).every((value) => value === undefined) &&
					Object.keys(uploadedFields).length === 0
				)
					return applicationView(current);
				const [updated] = await tx
					.update(schema.application)
					.set({
						...fields,
						...uploadedFields,
						...values,
					})
					.where(and(eq(schema.application.id, id), activeApplications(userId)))
					.returning();

				if (!updated) throw new ORPCError("NOT_FOUND");
				if (
					fields.followUpAt !== undefined ||
					fields.followUpNote !== undefined ||
					fields.followUpDateOnly !== undefined
				)
					await syncFollowUp(tx, updated);
				if (current.status === "saved" && !hasSubmitted(current) && updated.resumeId !== current.resumeId) {
					const [workspace] = await tx
						.select()
						.from(schema.careerWorkspace)
						.where(and(eq(schema.careerWorkspace.applicationId, id), eq(schema.careerWorkspace.userId, userId)));
					if (workspace)
						await tx
							.update(schema.careerWorkspace)
							.set({
								data: {
									...workspace.data,
									checklist: workspace.data.checklist.filter((index) => index !== 0 && index !== 1),
								},
								updatedAt: new Date(),
							})
							.where(eq(schema.careerWorkspace.applicationId, id));
				}
				// A sent snapshot belongs to the moment the application first enters a sent stage, or to an explicit
				// submission. Later metadata saves and stage advances must not turn a late-linked draft into "sent".
				const result =
					!hasSubmitted(current) && isSentStage(updated.status) ? await recordSentResume(updated, tx) : updated;
				// Every explicit letter-link write reconciles both sides, including an equal-ID save that may be
				// repairing a legacy null reverse or multiple aliases.
				if (fields.coverLetterId !== undefined) {
					if (fields.coverLetterId !== current.coverLetterId && current.coverLetterId)
						await linkLetterToApplication(tx, {
							userId,
							letterId: current.coverLetterId,
							applicationId: null,
							clearApplicationId: id,
						});
					if (fields.coverLetterId)
						await linkLetterToApplication(tx, {
							userId,
							letterId: fields.coverLetterId,
							applicationId: id,
						});
				}
				return applicationView(result);
			});
			if (
				fields.resumeFileUrl !== undefined ||
				fields.coverLetterUrl !== undefined ||
				fields.postingFileUrl !== undefined ||
				resumeFile ||
				coverLetterFile ||
				postingFile
			) {
				await deleteApplicationAttachments(userId, [existing]).catch(() => {});
			}
			return result;
		});
	},

	attachDocument: (input: {
		id: string;
		userId: string;
		kind: ApplicationDocumentKind;
		file: File;
		canDeleteAttachments?: boolean;
	}) => {
		const fields = documentFields(input.kind);
		return applicationService.update({
			id: input.id,
			userId: input.userId,
			[fields.file]: input.file,
			canDeleteAttachments: input.canDeleteAttachments ?? false,
		});
	},

	removeDocument: (input: { id: string; userId: string; kind: ApplicationDocumentKind }) => {
		const fields = documentFields(input.kind);
		return applicationService.update({
			id: input.id,
			userId: input.userId,
			[fields.url]: null,
			[fields.name]: null,
			canDeleteAttachments: true,
		});
	},

	// Persist AI-owned enrichment (match score + freeform metadata). Separate from the editable
	// update path so these fields are only ever written by the AI procedures.
	setAiResult: (input: {
		id: string;
		userId: string;
		matchScore?: number | null;
		aiMetadata?: AiMetadata | null;
		check?: (tx: DbOrTx) => Promise<void>;
	}) =>
		db.transaction(async (tx) => {
			await lockUser(tx, input.userId);
			await input.check?.(tx);
			const [updated] = await tx
				.update(schema.application)
				.set({
					...(input.matchScore !== undefined ? { matchScore: input.matchScore } : {}),
					...(input.aiMetadata !== undefined ? { aiMetadata: input.aiMetadata } : {}),
				})
				.where(and(eq(schema.application.id, input.id), activeApplications(input.userId)))
				.returning();

			if (!updated) throw new ORPCError("NOT_FOUND");
			return applicationView(updated);
		}),

	addNote: async (input: { id: string; userId: string; text: string; date?: string | undefined }) => {
		// Append in a single statement (activity || [event]) so concurrent notes can't drop each
		// other via read-then-write; ownership is enforced by the WHERE clause.
		const event = noteEntry(input.text, input.date);
		const [updated] = await db
			.update(schema.application)
			.set({ activity: sql`${schema.application.activity} || ${JSON.stringify([event])}::jsonb` })
			.where(and(eq(schema.application.id, input.id), activeApplications(input.userId)))
			.returning();

		if (!updated) throw new ORPCError("NOT_FOUND");
		return applicationView(updated);
	},

	deleteContact: (input: { id: string; userId: string; index: number; expectedVersion: string }) =>
		db.transaction(async (tx) => {
			const [existing] = await tx
				.select()
				.from(schema.application)
				.where(and(eq(schema.application.id, input.id), activeApplications(input.userId)))
				.for("update");
			if (!existing) throw new ORPCError("NOT_FOUND");
			if (applicationContactsVersion(existing) !== input.expectedVersion || !existing.contacts[input.index])
				throw new ORPCError("CONFLICT", { message: "The contacts changed. Reload them before removing the contact." });
			const [updated] = await tx
				.update(schema.application)
				.set({ contacts: existing.contacts.filter((_, index) => index !== input.index) })
				.where(and(eq(schema.application.id, input.id), activeApplications(input.userId)))
				.returning({ id: schema.application.id });
			if (!updated) throw new ORPCError("NOT_FOUND");
		}),

	/** Records contact within the locked visit; an explicit reply also clears the owned follow-up and its schedule. */
	logFollowUp: (input: { id: string; userId: string; reply?: { expectedVersion: string } | undefined }) =>
		db.transaction(async (tx) => {
			if (input.reply) await lockUser(tx, input.userId);
			const [existing] = await tx
				.select()
				.from(schema.application)
				.where(and(eq(schema.application.id, input.id), activeApplications(input.userId)))
				.for("update");
			if (!existing) throw new ORPCError("NOT_FOUND");
			if (existing.status === "saved" || existing.status === "closed")
				throw new ORPCError("BAD_REQUEST", { message: "Follow-ups can only be logged for open, sent applications." });
			if (input.reply && applicationReplyVersion(existing) !== input.reply.expectedVersion)
				throw new ORPCError("CONFLICT", { message: "The application changed. Reload it before logging your reply." });
			const event: ApplicationTimelineEntry = {
				...noteEntry(input.reply ? "Replied" : "Followed up"),
				followedUp: {
					...(input.reply ? { kind: "reply" as const } : {}),
					stageEntryId: latestStageEntryId(
						existing.activity.filter((entry) => entry.type === "stage" && entry.canonicalTransition !== false),
					),
				},
			};
			const [updated] = await tx
				.update(schema.application)
				.set({
					activity: sql`${schema.application.activity} || ${JSON.stringify([event])}::jsonb`,
					...(input.reply ? { followUpAt: null, followUpNote: null, followUpDateOnly: false } : {}),
				})
				.where(and(eq(schema.application.id, input.id), activeApplications(input.userId)))
				.returning();
			if (!updated) throw new ORPCError("NOT_FOUND");
			if (input.reply) await syncFollowUp(tx, updated);
			return applicationView(updated);
		}),

	addInterview: async (input: InterviewDetails & { id: string; userId: string; at: string }) => {
		const { id, userId, at, ...details } = input;
		const event = interviewEntry(at, details);
		// Same atomic append as addNote so a concurrent note/stage move can't be dropped.
		const [updated] = await db
			.update(schema.application)
			.set({ activity: sql`${schema.application.activity} || ${JSON.stringify([event])}::jsonb` })
			.where(and(eq(schema.application.id, id), activeApplications(userId)))
			.returning();

		if (!updated) throw new ORPCError("NOT_FOUND");
		return applicationView(updated);
	},

	updateInterview: (
		input: Partial<{ [K in keyof InterviewDetails]: InterviewDetails[K] | undefined }> & {
			id: string;
			userId: string;
			entryId: string;
			at?: string | undefined;
		},
	) => {
		const { id, userId, entryId, at, ...details } = input;
		const patch = Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined));

		return db.transaction(async (tx) => {
			const [existing] = await tx
				.select()
				.from(schema.application)
				.where(and(eq(schema.application.id, id), activeApplications(userId)))
				.for("update");
			if (!existing) throw new ORPCError("NOT_FOUND");

			const target = existing.activity.find((entry) => entry.id === entryId);
			if (!target) throw new ORPCError("NOT_FOUND");
			if (target.type !== "interview") {
				throw new ORPCError("BAD_REQUEST", { message: "Timeline entry is not an interview." });
			}

			const activity = existing.activity.map((entry) =>
				entry.id === entryId ? { ...entry, ...patch, ...(at !== undefined ? { at: interviewAt(at) } : {}) } : entry,
			);

			const [updated] = await tx
				.update(schema.application)
				.set({ activity })
				.where(and(eq(schema.application.id, id), activeApplications(userId)))
				.returning();

			if (!updated) throw new ORPCError("NOT_FOUND");
			// Only a new time moves briefings; re-saving the same time would cancel a briefing that's running.
			const moved = at !== undefined && interviewAt(at).getTime() !== new Date(target.at).getTime();
			if (moved) await followInterviewSchedules(tx, userId, id, entryId, interviewAt(at));
			return applicationView(updated);
		});
	},

	updateTimelineEntry: (input: {
		id: string;
		userId: string;
		entryId: string;
		date?: string | undefined;
		text?: string | undefined;
	}) => {
		return db.transaction(async (tx) => {
			const [existing] = await tx
				.select()
				.from(schema.application)
				.where(and(eq(schema.application.id, input.id), activeApplications(input.userId)))
				.for("update");
			if (!existing) throw new ORPCError("NOT_FOUND");

			const anchor = currentStageAnchor(existing.activity, existing.status);
			const activity = existing.activity.map((entry) => {
				if (entry.id !== input.entryId) return entry;

				// Interviews hold an exact time; a day-granular date edit here could move them to the wrong local day.
				if (entry.type === "interview") {
					throw new ORPCError("BAD_REQUEST", {
						message: "Interview entries must be edited with updateInterview (update_application_interview).",
					});
				}

				if (entry.type !== "note" && input.text !== undefined) {
					throw new ORPCError("BAD_REQUEST", { message: "Only note timeline entries have editable text." });
				}

				return {
					...entry,
					...(input.date !== undefined
						? { at: atFromDateString(input.date, entry.at), ...(entry.type === "stage" ? { dateUnknown: false } : {}) }
						: {}),
					...(entry.type === "note" && input.text !== undefined ? { text: input.text } : {}),
				};
			});

			if (!activity.some((entry) => entry.id === input.entryId)) throw new ORPCError("NOT_FOUND");
			if (input.date !== undefined && activity.some((entry) => entry.id === input.entryId && entry.type === "stage"))
				assertCurrentStageAnchorLatest(activity, existing.status, anchor?.id);

			const [updated] = await tx
				.update(schema.application)
				.set({
					activity,
					appliedAt: existing.activity.some(
						(entry) => entry.id === input.entryId && (entry.type !== "stage" || entry.canonicalTransition === false),
					)
						? existing.appliedAt
						: appliedAtFromTimeline(activity, existing.appliedAt),
				})
				.where(and(eq(schema.application.id, input.id), activeApplications(input.userId)))
				.returning();

			if (!updated) throw new ORPCError("NOT_FOUND");
			return applicationView(updated);
		});
	},

	deleteTimelineEntry: (input: { id: string; userId: string; entryId: string }) => {
		return db.transaction(async (tx) => {
			const [existing] = await tx
				.select()
				.from(schema.application)
				.where(and(eq(schema.application.id, input.id), activeApplications(input.userId)))
				.for("update");
			if (!existing) throw new ORPCError("NOT_FOUND");

			const entry = existing.activity.find((item) => item.id === input.entryId);
			if (!entry) throw new ORPCError("NOT_FOUND");

			const anchor = currentStageAnchor(existing.activity, existing.status);
			if (entry.type === "stage" && anchor?.id === entry.id) {
				throw new ORPCError("BAD_REQUEST", { message: "The current stage can't be deleted. Change the stage first." });
			}

			const activity = existing.activity.filter((item) => item.id !== input.entryId);
			if (entry.type === "stage") assertCurrentStageAnchorLatest(activity, existing.status, anchor?.id);

			const [updated] = await tx
				.update(schema.application)
				.set({
					activity,
					appliedAt: existing.activity.some(
						(entry) => entry.id === input.entryId && (entry.type !== "stage" || entry.canonicalTransition === false),
					)
						? existing.appliedAt
						: appliedAtFromTimeline(activity, existing.appliedAt),
				})
				.where(and(eq(schema.application.id, input.id), activeApplications(input.userId)))
				.returning();

			if (!updated) throw new ORPCError("NOT_FOUND");
			if (entry.type === "interview") await followInterviewSchedules(tx, input.userId, input.id, entry.id, null);
			return applicationView(updated);
		});
	},

	...applicationTrash,

	bulkUpdate,

	// Raw counts for Insights; funnel/sankey/tiles are derived client-side from these.
	stats: async (input: { userId: string }) => {
		const scope = activeApplications(input.userId);

		const byStage = await db
			.select({ status: schema.application.status, count: sql<number>`count(*)::int` })
			.from(schema.application)
			.where(scope)
			.groupBy(schema.application.status);

		const bySource = await db
			.select({ source: schema.application.source, count: sql<number>`count(*)::int` })
			.from(schema.application)
			.where(scope)
			.groupBy(schema.application.source);

		const total = byStage.reduce((sum, row) => sum + row.count, 0);

		return {
			total,
			byStage,
			bySource: bySource
				.filter((row): row is { source: string; count: number } => !!row.source)
				.sort((a, b) => b.count - a.count),
		};
	},

	listTags: async (input: { userId: string }) => {
		const rows = await db
			.select({ tag: sql<string>`distinct unnest(${schema.application.tags})` })
			.from(schema.application)
			.where(activeApplications(input.userId));

		return rows.map((row) => row.tag).sort((a, b) => a.localeCompare(b));
	},
};
