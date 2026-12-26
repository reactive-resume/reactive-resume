import type { EditableFields } from "../../dto/application";
import type { DocumentFilters, DocumentSummary } from "../../dto/documents";
import type { DbOrTx } from "@reactive-resume/db/client";
import type { SQL } from "drizzle-orm";
import { ORPCError } from "@orpc/client";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as schema from "@reactive-resume/db/schema";
import { activeApplications } from "../applications/access";
import { applicationService, insertApplication } from "../applications/service";
import { coverLetterService } from "../cover-letters/service";
import { notifyResumeUpdated, resumeService, writeResumeFields } from "../resume/service";
import { followNameWithSlug } from "../resume/slugs";
import { listDocumentPage, listDocuments } from "./listing";
import { isLive } from "./live";
import { isRetriedCreate, lockUser, recordCreateRequest } from "./ownership";

type DocumentType = DocumentSummary["type"];
type DocumentRef = { userId: string; type: DocumentType; id: string };
type DocumentSelection = Pick<DocumentRef, "type" | "id">;
type SelectionTable = typeof schema.resume | typeof schema.coverLetter;

// Trash keeps documents this long before deleting them for good.
const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

// Resumes keep their existing error code, which API and MCP clients already handle.
const locked = (type: DocumentType) =>
	type === "resume"
		? new ORPCError("RESUME_LOCKED", { status: 403 })
		: new ORPCError("DOCUMENT_LOCKED", { status: 400, message: "Unlock the letter first." });

/** "{source} · {company}" for a copy made for a job, "{source} (copy)" without one. Older copies used " — ". */
function suggestCopyName(sourceName: string, company?: string) {
	const base = sourceName.split(/ [·—] /)[0]?.trim() || sourceName;
	return (company ? `${base} · ${company}` : `${base} (copy)`).slice(0, 100);
}

async function assertOwnedApplication(userId: string, applicationId: string, reader: DbOrTx = db) {
	const [application] = await reader
		.select({
			id: schema.application.id,
			company: schema.application.company,
			resumeId: schema.application.resumeId,
			status: schema.application.status,
			sentResumeVersionId: schema.application.sentResumeVersionId,
		})
		.from(schema.application)
		.where(and(eq(schema.application.id, applicationId), activeApplications(userId)));

	if (!application)
		throw new ORPCError("NOT_FOUND", { message: "This application no longer exists. Choose another application." });
	return application;
}

/** A resume's or letter's row in its own table, scoped to its owner. */
const owned = ({ type, id, userId }: DocumentRef) =>
	type === "resume"
		? and(eq(schema.resume.id, id), eq(schema.resume.userId, userId))
		: and(eq(schema.coverLetter.id, id), eq(schema.coverLetter.userId, userId));

type ResumeChanges = Partial<typeof schema.resume.$inferInsert>;
type LetterChanges = Partial<typeof schema.coverLetter.$inferInsert>;

const archivedDocument = () =>
	new ORPCError("NOT_FOUND", { message: "This document is archived. Unarchive it first." });

/**
 * The same change to either table; `letter` differs only where the columns do (the linked application). With
 * `unarchivedOnly`, an archive committed after the caller's check still wins: the write finds no row.
 */
async function update(
	ref: DocumentRef,
	resume: ResumeChanges,
	letter: LetterChanges = resume as LetterChanges,
	{ unarchivedOnly = false } = {},
) {
	const updatedAt = await db.transaction(async (tx) => {
		await lockUser(tx, ref.userId);
		if (resume.applicationId) await assertOwnedApplication(ref.userId, resume.applicationId, tx);
		// A private resume's app-made address follows a new name, like a rename in the editor.
		if (ref.type === "resume" && resume.name !== undefined)
			await followNameWithSlug(tx, { userId: ref.userId, resumeId: ref.id, name: resume.name });
		if (ref.type === "resume") {
			const [row] = await tx
				.update(schema.resume)
				.set(resume)
				.where(and(owned(ref), unarchivedOnly ? isNull(schema.resume.archivedAt) : undefined))
				.returning({ updatedAt: schema.resume.updatedAt });
			if (!row) throw unarchivedOnly ? archivedDocument() : new ORPCError("NOT_FOUND");
			return row.updatedAt;
		}
		const rows = await tx
			.update(schema.coverLetter)
			// Letters carry a revision for their editor's optimistic saves; any change moves it on.
			.set({ ...letter, revision: sql`${schema.coverLetter.revision} + 1` })
			.where(and(owned(ref), unarchivedOnly ? isNull(schema.coverLetter.archivedAt) : undefined))
			.returning({ id: schema.coverLetter.id });
		if (rows.length === 0) throw unarchivedOnly ? archivedDocument() : new ORPCError("NOT_FOUND");
		return null;
	});
	// After commit, like every other resume write: an open editor reads the resume again and builds on this revision.
	if (updatedAt)
		await notifyResumeUpdated({
			type: "resume.updated",
			resumeId: ref.id,
			userId: ref.userId,
			updatedAt: updatedAt.toISOString(),
			mutation: "update",
		});
}

async function readState(ref: DocumentRef) {
	const [row] =
		ref.type === "resume"
			? await db
					.select({
						isLocked: schema.resume.isLocked,
						trashedAt: schema.resume.trashedAt,
						archivedAt: schema.resume.archivedAt,
					})
					.from(schema.resume)
					.where(owned(ref))
			: await db
					.select({
						isLocked: schema.coverLetter.isLocked,
						trashedAt: schema.coverLetter.trashedAt,
						archivedAt: schema.coverLetter.archivedAt,
					})
					.from(schema.coverLetter)
					.where(owned(ref));

	if (!row) throw new ORPCError("NOT_FOUND");
	return row;
}

async function assertUnlocked(ref: DocumentRef) {
	const state = await readState(ref);
	if (state.isLocked) throw locked(ref.type);
	return state;
}

/** Unlocked and not archived: what renaming and tagging need. Archived documents take no edits until unarchived. */
async function assertEditable(ref: DocumentRef) {
	const state = await assertUnlocked(ref);
	if (state.archivedAt) throw archivedDocument();
	return state;
}

/**
 * Deletes for good: resumes through their own path (storage too), letters directly. With `trashedBefore` (Trash
 * expiry), only a document still in Trash since then goes, whether or not it's locked.
 */
async function deleteForGood(ref: DocumentRef, trashedBefore?: Date) {
	if (ref.type === "resume")
		return resumeService.delete({ id: ref.id, userId: ref.userId, ...(trashedBefore ? { trashedBefore } : {}) });
	await db.transaction(async (tx) => {
		await lockUser(tx, ref.userId);
		await tx
			.delete(schema.coverLetter)
			.where(and(owned(ref), trashedBefore ? lt(schema.coverLetter.trashedAt, trashedBefore) : undefined));
	});
}

/**
 * Deletes a batch of the account's trashed letters in one statement. Selected IDs narrow it; `trashedBefore` keeps a
 * letter restored by another request. Active letters and other accounts' letters are never touched.
 */
async function deleteLettersForGood(input: { userId: string; ids?: readonly string[]; trashedBefore?: Date }) {
	const rows = await db.transaction(async (tx) => {
		await lockUser(tx, input.userId);
		return tx
			.delete(schema.coverLetter)
			.where(
				and(
					eq(schema.coverLetter.userId, input.userId),
					isNotNull(schema.coverLetter.trashedAt),
					input.ids ? inArray(schema.coverLetter.id, [...input.ids]) : undefined,
					input.trashedBefore ? lt(schema.coverLetter.trashedAt, input.trashedBefore) : undefined,
				),
			)
			.returning({ id: schema.coverLetter.id });
	});
	return rows.length;
}

/** One account's documents trashed more than 30 days ago go for good; runs when the account lists its documents. */
async function purgeExpired(userId: string) {
	const cutoff = new Date(Date.now() - TRASH_RETENTION_MS);
	const [resumes, letters] = await Promise.all([
		db
			.select({ id: schema.resume.id })
			.from(schema.resume)
			.where(and(eq(schema.resume.userId, userId), lt(schema.resume.trashedAt, cutoff))),
		db
			.select({ id: schema.coverLetter.id })
			.from(schema.coverLetter)
			.where(and(eq(schema.coverLetter.userId, userId), lt(schema.coverLetter.trashedAt, cutoff))),
	]);

	await Promise.allSettled([
		...resumes.map(({ id }) => deleteForGood({ userId, type: "resume", id }, cutoff)),
		...letters.map(({ id }) => deleteForGood({ userId, type: "letter", id }, cutoff)),
	]);
}

/**
 * Trash keeps documents for 30 days, as the app promises, even for accounts that never come back: each scheduler tick
 * deletes a batch of expired documents across all accounts.
 */
async function purgeExpiredTrash(limit = 50) {
	const cutoff = new Date(Date.now() - TRASH_RETENTION_MS);
	const [resumes, letters] = await Promise.all([
		db
			.select({ id: schema.resume.id, userId: schema.resume.userId })
			.from(schema.resume)
			.where(lt(schema.resume.trashedAt, cutoff))
			.orderBy(asc(schema.resume.trashedAt))
			.limit(limit),
		db
			.select({ id: schema.coverLetter.id, userId: schema.coverLetter.userId })
			.from(schema.coverLetter)
			.where(lt(schema.coverLetter.trashedAt, cutoff))
			.orderBy(asc(schema.coverLetter.trashedAt))
			.limit(limit),
	]);

	await Promise.allSettled([
		...resumes.map(({ id, userId }) => deleteForGood({ userId, type: "resume", id }, cutoff)),
		...letters.map(({ id, userId }) => deleteForGood({ userId, type: "letter", id }, cutoff)),
	]);
}

/**
 * Applies one change to the selected documents in one transaction. Only this account's
 * documents that `pending` still matches are touched; one changed or deleted by another request is skipped instead of
 * failing the batch. Answers with how many changed.
 */
async function updateSelection(
	input: { userId: string; documents: DocumentSelection[] },
	set: { trashedAt?: Date | null; archivedAt?: Date | null; isLocked?: boolean; tags?: (table: SelectionTable) => SQL },
	pending: (table: SelectionTable) => SQL | undefined,
) {
	const { tags, ...fields } = set;
	const changes = (table: SelectionTable) => (tags ? { ...fields, tags: tags(table) } : fields);
	const resumeIds = [...new Set(input.documents.filter(({ type }) => type === "resume").map(({ id }) => id))];
	const letterIds = [...new Set(input.documents.filter(({ type }) => type === "letter").map(({ id }) => id))];
	const { resumes, letters, count } = await db.transaction(async (tx) => {
		await lockUser(tx, input.userId);
		const resumes: { id: string; updatedAt: Date }[] =
			resumeIds.length === 0
				? []
				: await tx
						.update(schema.resume)
						.set({
							...changes(schema.resume),
							// As with an editor write, the revision advances even within one millisecond.
							updatedAt: sql`greatest(date_trunc('milliseconds', statement_timestamp()),
								date_trunc('milliseconds', ${schema.resume.updatedAt}) + interval '1 millisecond')`,
						})
						.where(
							and(eq(schema.resume.userId, input.userId), inArray(schema.resume.id, resumeIds), pending(schema.resume)),
						)
						.returning({ id: schema.resume.id, updatedAt: schema.resume.updatedAt });
		const letters =
			letterIds.length === 0
				? []
				: await tx
						.update(schema.coverLetter)
						.set({ ...changes(schema.coverLetter), revision: sql`${schema.coverLetter.revision} + 1` })
						.where(
							and(
								eq(schema.coverLetter.userId, input.userId),
								inArray(schema.coverLetter.id, letterIds),
								pending(schema.coverLetter),
							),
						)
						.returning({ id: schema.coverLetter.id });
		return { resumes, letters, count: resumes.length + letters.length };
	});
	// After commit, one event per changed resume, in batches: a selection can be thousands of documents.
	const chunkSize = 100;
	for (let start = 0; start < resumes.length; start += chunkSize) {
		await notifyResumeUpdated(
			resumes.slice(start, start + chunkSize).map((resume) => ({
				type: "resume.updated",
				resumeId: resume.id,
				userId: input.userId,
				updatedAt: resume.updatedAt.toISOString(),
				mutation: set.isLocked === undefined ? "update" : "lock",
			})),
		);
	}
	const changed: DocumentSelection[] = [
		...resumes.map(({ id }) => ({ type: "resume" as const, id })),
		...letters.map(({ id }) => ({ type: "letter" as const, id })),
	];
	return { count, changed };
}

// Each aggregate returns a single row, even for an empty library. Read the counts in one database
// snapshot without joining the underlying document rows or transferring a page of trashed jobs.
async function readCounts(userId: string, includeApplications: boolean) {
	const cutoff = new Date(Date.now() - TRASH_RETENTION_MS);
	const totals = (table: typeof schema.resume | typeof schema.coverLetter, alias: string) =>
		db
			.select({
				live: sql<number>`count(*) filter (where ${isLive(table)})`.mapWith(Number).as(`${alias}_live`),
				trash: sql<number>`count(*) filter (where ${gte(table.trashedAt, cutoff)})`
					.mapWith(Number)
					.as(`${alias}_trash`),
				archive: sql<number>`count(*) filter (where ${isNull(table.trashedAt)} and ${isNotNull(table.archivedAt)})`
					.mapWith(Number)
					.as(`${alias}_archive`),
			})
			.from(table)
			.where(eq(table.userId, userId))
			.as(alias);

	const resumes = totals(schema.resume, "resumes");
	const letters = totals(schema.coverLetter, "letters");
	const [row] = await db
		.select({
			resume: resumes.live,
			letter: letters.live,
			trash: sql<number>`${resumes.trash} + ${letters.trash}`.mapWith(Number),
			archive: sql<number>`${resumes.archive} + ${letters.archive}`.mapWith(Number),
			trashedApplications: includeApplications
				? db.$count(
						schema.application,
						and(eq(schema.application.userId, userId), isNotNull(schema.application.trashedAt)),
					)
				: sql<number>`0`,
		})
		.from(resumes)
		.crossJoin(letters);
	if (!row) throw new Error("Missing document counts");
	return row;
}

export const documentsService = {
	purgeExpired,
	purgeExpiredTrash,

	list: async (
		input: DocumentFilters & { userId: string; limit?: number | undefined; offset?: number | undefined },
	) => {
		// Legacy complete Trash reads retain their cleanup side effect. Bounded reads leave cleanup to the scheduler.
		if (input.trashed && input.limit === undefined && input.offset === undefined)
			await purgeExpired(input.userId).catch((error: unknown) =>
				console.error("[documents] Trash purge failed", error),
			);
		return listDocuments(input);
	},
	page: (input: DocumentFilters & { userId: string; limit: number; offset: number }) => listDocumentPage(input),

	counts: async (input: { userId: string }) => {
		const { resume, letter, trash, archive } = await readCounts(input.userId, false);
		return { resume, letter, trash, archive };
	},

	navigationCounts: (input: { userId: string }) => readCounts(input.userId, true),

	/** A name typed by hand ends a blank resume's automatic naming. Locked documents keep their details. */
	rename: async (input: DocumentRef & { name: string }) => {
		await assertEditable(input);
		await update(input, { name: input.name, autoName: false }, { name: input.name }, { unarchivedOnly: true });
	},

	setTags: async (input: DocumentRef & { tags: string[] }) => {
		await assertEditable(input);
		const tags = { tags: [...new Set(input.tags)] };
		await update(input, tags, tags, { unarchivedOnly: true });
	},

	editTags: async (input: { userId: string; documents: DocumentSelection[]; added: string[]; removed: string[] }) => {
		// Apply the delta to the current row so a stale selection can't overwrite another tab's tags.
		// Keep the first occurrence of each tag, in order, then append any new tags.
		const tags = (table: SelectionTable) => sql<string[]>`array(
			select tag from unnest(${table.tags} || ${sql.param(input.added)}::text[]) with ordinality as entries(tag, seq)
			where tag <> all(${sql.param(input.removed)}::text[])
			group by tag order by min(seq)
		)`;
		const { count } = await updateSelection(input, { tags }, (table) =>
			and(isLive(table), eq(table.isLocked, false), sql`cardinality(${tags(table)}) <= 20`),
		);
		return { updated: count };
	},

	setLocked: async (input: DocumentRef & { isLocked: boolean }) => {
		if (input.type === "resume")
			await resumeService.setLocked({ id: input.id, userId: input.userId, isLocked: input.isLocked });
		else await update(input, { isLocked: input.isLocked });
	},

	setLockedMany: async (input: { userId: string; documents: DocumentSelection[]; isLocked: boolean }) => {
		// Undo must only touch the rows whose lock this request actually changed.
		const { changed } = await updateSelection(input, { isLocked: input.isLocked }, (table) =>
			and(isLive(table), ne(table.isLocked, input.isLocked)),
		);
		return { documents: changed };
	},

	trashMany: async (input: { userId: string; documents: DocumentSelection[] }) => {
		const { changed } = await updateSelection(input, { trashedAt: new Date(), archivedAt: null }, (table) =>
			and(isNull(table.trashedAt), eq(table.isLocked, false)),
		);
		return { documents: changed };
	},

	linkApplication: async (
		input: DocumentRef & { applicationId: string | null; expectedUpdatedAt?: Date | undefined },
	) => {
		await assertUnlocked(input);
		const application = input.applicationId ? await assertOwnedApplication(input.userId, input.applicationId) : null;
		if (input.type === "resume") {
			// Answers with the resume's new revision, so the open editor's next autosave builds on it. The account lock
			// comes first, then the resume, then the application: the order every document and application write takes.
			const resume = await writeResumeFields({
				id: input.id,
				userId: input.userId,
				set: { applicationId: input.applicationId },
				unlockedOnly: true,
				expectedUpdatedAt: input.expectedUpdatedAt,
				mutation: "update",
				before: async (tx) => {
					await lockUser(tx, input.userId);
					if (input.applicationId) await assertOwnedApplication(input.userId, input.applicationId, tx);
				},
			});
			if (application && !application.sentResumeVersionId && (!application.resumeId || application.status === "saved"))
				await applicationService.update({ userId: input.userId, id: application.id, resumeId: input.id });
			return resume;
		}

		const letter = await coverLetterService.getById({ id: input.id, userId: input.userId });
		await coverLetterService.update({
			id: input.id,
			userId: input.userId,
			expectedRevision: letter.revision,
			applicationId: input.applicationId,
		});
		return null;
	},

	/** Undoable: Trash hides the document and stops its public link; Restore brings it back intact. */
	trash: async (input: DocumentRef) => {
		await assertUnlocked(input);
		// Trash takes a document out of Archive: restoring it brings it back to the library.
		await update(input, { trashedAt: new Date(), archivedAt: null });
	},

	/**
	 * Undoable, and never expires: Archive hides the document and stops its public link until Unarchive. Locked
	 * documents can be archived; a document in Trash can't.
	 */
	archive: async (input: DocumentRef) => {
		// The state is read under the account lock, in the write's transaction: a Trash committed meanwhile is refused
		// here instead of leaving a row both trashed and archived.
		const { archived, updatedAt } = await db.transaction(async (tx) => {
			await lockUser(tx, input.userId);
			const [row] =
				input.type === "resume"
					? await tx
							.select({ trashedAt: schema.resume.trashedAt, archivedAt: schema.resume.archivedAt })
							.from(schema.resume)
							.where(owned(input))
							.for("update")
					: await tx
							.select({ trashedAt: schema.coverLetter.trashedAt, archivedAt: schema.coverLetter.archivedAt })
							.from(schema.coverLetter)
							.where(owned(input))
							.for("update");
			if (!row) throw new ORPCError("NOT_FOUND");
			if (row.trashedAt) throw new ORPCError("BAD_REQUEST", { message: "Restore the document from Trash first." });
			if (row.archivedAt) return { archived: false, updatedAt: null };
			if (input.type === "letter") {
				await tx
					.update(schema.coverLetter)
					.set({ archivedAt: new Date(), revision: sql`${schema.coverLetter.revision} + 1` })
					.where(owned(input));
				return { archived: true, updatedAt: null };
			}
			const [resume] = await tx
				.update(schema.resume)
				.set({ archivedAt: new Date() })
				.where(owned(input))
				.returning({ updatedAt: schema.resume.updatedAt });
			return { archived: true, updatedAt: resume?.updatedAt ?? null };
		});
		if (updatedAt)
			await notifyResumeUpdated({
				type: "resume.updated",
				resumeId: input.id,
				userId: input.userId,
				updatedAt: updatedAt.toISOString(),
				mutation: "update",
			});
		// A no-op (already archived elsewhere) says so, so the client never offers an Undo that isn't its own.
		return { archived };
	},

	unarchive: async (input: DocumentRef) => {
		const state = await readState(input);
		if (!state.archivedAt) return;
		await update(input, { archivedAt: null });
	},

	restore: (input: DocumentRef) => update(input, { trashedAt: null }),

	/**
	 * Restores the selected loaded documents in one transaction. Only this account's documents that are still in Trash
	 * are touched; a document restored or deleted by another request is skipped instead of failing the batch.
	 */
	restoreMany: async (input: { userId: string; documents: DocumentSelection[] }) => ({
		restored: (await updateSelection(input, { trashedAt: null }, (table) => isNotNull(table.trashedAt))).count,
	}),

	/** Archives the selected loaded documents, locked ones included; anything in Trash or already archived is skipped. */
	archiveMany: async (input: { userId: string; documents: DocumentSelection[] }) => {
		const { count, changed } = await updateSelection(input, { archivedAt: new Date() }, (table) => isLive(table));
		// Undo unarchives exactly these, not a selected document something else had already archived.
		return { archived: count, documents: changed };
	},

	/** Brings the selected loaded documents back from Archive; anything no longer archived is skipped. */
	unarchiveMany: async (input: { userId: string; documents: DocumentSelection[] }) => ({
		unarchived: (
			await updateSelection(input, { archivedAt: null }, (table) =>
				and(isNull(table.trashedAt), isNotNull(table.archivedAt)),
			)
		).count,
	}),

	/**
	 * "Delete permanently" for the selected loaded documents. Only this account's documents still in Trash when the
	 * request runs are deleted, so a concurrent restore wins. Anything else counts as skipped rather than failing.
	 */
	purgeMany: async (input: { userId: string; documents: DocumentSelection[] }) => {
		const cutoff = new Date();
		const resumeIds = [...new Set(input.documents.filter(({ type }) => type === "resume").map(({ id }) => id))];
		const letterIds = [...new Set(input.documents.filter(({ type }) => type === "letter").map(({ id }) => id))];
		const [resumes, letters] = await Promise.all([
			resumeIds.length === 0
				? 0
				: resumeService.deleteTrashedMany({ userId: input.userId, ids: resumeIds, trashedBefore: cutoff }),
			letterIds.length === 0
				? 0
				: deleteLettersForGood({ userId: input.userId, ids: letterIds, trashedBefore: cutoff }),
		]);
		const deleted = resumes + letters;
		return { deleted, skipped: input.documents.length - deleted };
	},

	/**
	 * Empty Trash: deletes every one of this account's trashed documents server-side, not the IDs the client has
	 * loaded. Active documents and other accounts' Trash are untouched, and a concurrent restore wins.
	 */
	emptyTrash: async (input: { userId: string }) => {
		const cutoff = new Date();
		const [resumes, letters] = await Promise.all([
			resumeService.deleteTrashedMany({ userId: input.userId, trashedBefore: cutoff }),
			deleteLettersForGood({ userId: input.userId, trashedBefore: cutoff }),
		]);
		return { deleted: resumes + letters };
	},

	/** "Delete now…": only for documents already in Trash. */
	purge: async (input: DocumentRef) => {
		const state = await readState(input);
		if (!state.trashedAt) throw new ORPCError("BAD_REQUEST", { message: "Move the document to Trash first." });
		// A concurrent restore wins; Trash deletes don't need a lock because deleting is the point of being there.
		await deleteForGood(input, new Date());
	},

	/**
	 * Duplicates a resume for a job, selecting the working copy while preserving submitted versions. A new job given
	 * with it is saved in the copy's transaction, so there is never a job without its copy or a copy without its job.
	 * With `newId`, a retry (a lost response, a second press, a remounted screen) returns the copy already made.
	 */
	copyForJob: async (input: {
		userId: string;
		resumeId: string;
		applicationId?: string | undefined;
		application?: (EditableFields & { company: string; role: string }) | undefined;
		name?: string | undefined;
		newId?: string | undefined;
	}) => {
		if (input.applicationId && input.application)
			throw new ORPCError("BAD_REQUEST", { message: "Give an existing job or a new one, not both." });

		const application = input.applicationId ? await assertOwnedApplication(input.userId, input.applicationId) : null;
		const { userId, resumeId, applicationId, application: newJob, name, newId } = input;
		// What this copy is for: a retry must ask for the same, so a reused ID never returns or links another resume.
		const created = newId && {
			table: "resume" as const,
			id: newId,
			userId,
			request: { operation: "documents.copyForJob", resumeId, applicationId, application: newJob, name },
		};
		let retried = Boolean(created && (await isRetriedCreate(db, created)));
		let id = retried && created ? created.id : undefined;
		if (!id) {
			const source = await resumeService.getById({ id: resumeId, userId });
			try {
				id = await resumeService.create({
					...(created ? { id: created.id } : {}),
					userId,
					name: name ?? suggestCopyName(source.name, application?.company ?? newJob?.company),
					tags: source.tags,
					locale: source.data.metadata.page.locale as never,
					data: source.data,
					aiOperationIds: source.aiOperationIds,
					...(created || newJob
						? {
								inTransaction: async (tx, copyId) => {
									if (created) await recordCreateRequest(tx, created);
									if (!newJob) return;
									const jobId = await insertApplication(tx, { userId, fields: { ...newJob, resumeId: copyId } });
									await tx.update(schema.resume).set({ applicationId: jobId }).where(eq(schema.resume.id, copyId));
									if (created)
										await tx
											.update(schema.createRequest)
											.set({ applicationId: jobId })
											.where(eq(schema.createRequest.id, copyId));
								},
							}
						: {}),
				});
			} catch (error) {
				// Two presses at once: the first made the copy, the second returns it.
				if (!created || !(await isRetriedCreate(db, created))) throw error;
				id = created.id;
				retried = true;
			}
		}

		const [copy] = retried
			? await db
					.select({ applicationId: schema.resume.applicationId })
					.from(schema.resume)
					.where(eq(schema.resume.id, id))
			: [];
		// The job saved with this copy is part of what the request made: if it has since been deleted or unlinked, a retry
		// is refused rather than saving the job again.
		if (retried && newJob) {
			const [receipt] = await db
				.select({ applicationId: schema.createRequest.applicationId })
				.from(schema.createRequest)
				.where(and(eq(schema.createRequest.id, id), eq(schema.createRequest.userId, userId)));
			const [liveJob] = receipt?.applicationId
				? await db
						.select({ id: schema.application.id })
						.from(schema.application)
						.where(and(eq(schema.application.id, receipt.applicationId), activeApplications(userId)))
				: [];
			if (!liveJob || !receipt?.applicationId || receipt.applicationId !== copy?.applicationId)
				throw new ORPCError("CONFLICT", {
					message: "The job saved with this copy has since been deleted, unlinked or changed.",
				});
		}

		// A retry completes only links the first attempt didn't finish; a link the user has changed since stays.
		if (application) {
			const jobUnchanged = !application.resumeId || application.resumeId === resumeId;
			if (!retried || (!copy?.applicationId && (jobUnchanged || application.resumeId === id)))
				await update({ userId, type: "resume", id }, { applicationId: application.id });
			const linkable = !application.sentResumeVersionId && (!application.resumeId || application.status === "saved");
			if (linkable && application.resumeId !== id && (!retried || jobUnchanged))
				await applicationService.update({ userId, id: application.id, resumeId: id });
		}

		return id;
	},
};
