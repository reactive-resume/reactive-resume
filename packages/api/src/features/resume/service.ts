import type { DocumentRead } from "../documents/batch-read";
import type { ResumeUpdatedEvent } from "./events";
import type { DbOrTx } from "@reactive-resume/db/client";
import type { JsonPatchOperation } from "@reactive-resume/resume/patch";
import type { ProposalApplications } from "@reactive-resume/resume/proposals";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { Locale } from "@reactive-resume/utils/locale";
import type { SQLWrapper } from "drizzle-orm";
import { ORPCError } from "@orpc/client";
import { compare, hash } from "bcryptjs";
import {
	and,
	arrayContains,
	asc,
	count,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	lt,
	ne,
	notExists,
	or,
	sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { match } from "ts-pattern";
import { db } from "@reactive-resume/db/client";
import * as schema from "@reactive-resume/db/schema";
import { detachEmbeddedLetters } from "@reactive-resume/resume/cover-letter";
import { applyResumePatches, describeResumePatchError, ResumePatchError } from "@reactive-resume/resume/patch";
import { keepCompanyDescriptions, keepShortYear, withSavedMetadata } from "@reactive-resume/schema/resume/data";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { isValidSlug } from "@reactive-resume/schema/resume/slug";
import { generateId } from "@reactive-resume/utils/string";
import { consumeResumePasswordLimit } from "../../middleware/rate-limit";
import {
	assertCurrentClientWrite,
	CurrentClientRequired,
	saveProposalApplications,
} from "../agent/proposal-applications";
import { assertAiOperations, readAiUsage } from "../ai/usage";
import { adoptEmbeddedLetters } from "../cover-letters/embedded";
import { createDocumentRead } from "../documents/batch-read";
import { isLive, readableByOwner } from "../documents/live";
import { idInUse, lockUser } from "../documents/ownership";
import { enqueueStorageCleanup, reportStorageCleanupSummary, runStorageCleanup } from "../storage/cleanup";
import { grantResumeAccess, hasResumeAccess } from "./access";
import {
	assertCanView,
	isOwner,
	redactResumeForViewer,
	requiresPassword,
	shouldCountForStatistics,
} from "./access-policy";
import { publishResumeUpdated } from "./events";
import { parseStoredResumeData, parseWritableResumeData } from "./resume-data-validation";
import { checkSlug, DEFAULT_SLUG_STEM, findFreeSlug, findResume, followNameWithSlug, recordSlugChange } from "./slugs";
import {
	deleteVersion,
	getVersion,
	listVersions,
	renameVersion,
	saveSessionVersion,
	writeVersion,
} from "./version-history";
import { countVisit } from "./view-dedup";

function resumeVersionConflict(updatedAt: Date) {
	return new ORPCError("RESUME_VERSION_CONFLICT", {
		status: 409,
		message: "The resume changed after this patch was generated. Read the resume again and regenerate the patch.",
		data: { updatedAt: updatedAt.toISOString() },
	});
}

/**
 * An older app tried to change a resume holding assistant edits it could apply wrongly (see assertCurrentClientWrite).
 * Nothing it sent is written. The resume's version moves on, so a draft it kept to resend later conflicts too, and the
 * app answers with its usual version-conflict path: keep the draft as a copy, reload this resume.
 */
async function refuseOlderClient(input: { id: string; userId: string }) {
	const [touched] = await db
		.update(schema.resume)
		.set({ updatedAt: new Date() })
		.where(activeResumeWhere(input.id, input.userId))
		.returning({ updatedAt: schema.resume.updatedAt });
	if (!touched) return new ORPCError("NOT_FOUND");
	await notifyResumeUpdated({
		type: "resume.updated",
		resumeId: input.id,
		userId: input.userId,
		updatedAt: touched.updatedAt.toISOString(),
		mutation: "update",
	});
	return new ORPCError("RESUME_VERSION_CONFLICT", {
		status: 409,
		message:
			"This resume has assistant edits this version of the app can't check. Refresh or update the app, then make the change again.",
		data: { updatedAt: touched.updatedAt.toISOString(), reason: "CURRENT_CLIENT_REQUIRED" },
	});
}

function assertResumeVersion(updatedAt: Date, expectedUpdatedAt?: Date) {
	if (expectedUpdatedAt && updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
		throw resumeVersionConflict(updatedAt);
	}
}

function invalidPatchOperation(message: string, index: number, operation: JsonPatchOperation) {
	return new ORPCError("INVALID_PATCH_OPERATIONS", { status: 400, message, data: { index, operation } });
}

/** The unique constraint a Postgres insert or update broke, if that's why it failed. */
const uniqueConstraint = (error: unknown) => (error as { cause?: { constraint?: string } } | null)?.cause?.constraint;

const otherPrimary = alias(schema.resume, "other_primary");

/**
 * Makes a resume the account's primary one when the account has none outside Trash, in its own savepoint: when
 * another resume becomes primary at the same moment, that one keeps the role and this save still succeeds.
 */
async function claimPrimaryIfNone(tx: DbOrTx, input: { userId: string; resumeId: string }) {
	try {
		await tx.transaction(async (savepoint) => {
			// A primary resume in Trash or Archive opens nothing and Share can't show it, so the role passes on when
			// another resume claims it. An archived primary that nothing replaces keeps the role for its unarchive.
			await savepoint
				.update(schema.resume)
				.set({ isPrimary: false })
				.where(
					and(
						eq(schema.resume.userId, input.userId),
						eq(schema.resume.isPrimary, true),
						or(isNotNull(schema.resume.trashedAt), isNotNull(schema.resume.archivedAt)),
					),
				);
			await savepoint
				.update(schema.resume)
				.set({ isPrimary: true })
				.where(
					and(
						eq(schema.resume.id, input.resumeId),
						eq(schema.resume.userId, input.userId),
						notExists(
							savepoint
								.select({ id: otherPrimary.id })
								.from(otherPrimary)
								.where(and(eq(otherPrimary.userId, input.userId), eq(otherPrimary.isPrimary, true))),
						),
					),
				);
		});
	} catch (error) {
		if (uniqueConstraint(error) !== "resume_primary_unique") throw error;
	}
}

function isValidJsonPointer(pointer: string): boolean {
	if (pointer === "") return true;
	if (!pointer.startsWith("/")) return false;

	const segments = pointer
		.slice(1)
		.split("/")
		.map((segment) => {
			if (/~(?:[^01]|$)/.test(segment)) return undefined;
			return segment.replace(/~[01]/g, (encoded) => (encoded === "~1" ? "/" : "~"));
		});
	return !segments.some((segment) => segment === undefined);
}

function assertValidPatchPointers(operation: JsonPatchOperation, index: number) {
	if (!isValidJsonPointer(operation.path)) {
		throw invalidPatchOperation("Operation `path` property is not a valid JSON Pointer string.", index, operation);
	}

	if ("from" in operation && !isValidJsonPointer(operation.from)) {
		throw invalidPatchOperation("Operation `from` property is not a valid JSON Pointer string.", index, operation);
	}
}

const activeResumeConditions = (id: string, userId: string) => [
	eq(schema.resume.id, id),
	eq(schema.resume.userId, userId),
	isLive(schema.resume),
];

/** Matches an active resume (not in Trash) owned by the user. */
const activeResumeWhere = (id: string, userId: string) => and(...activeResumeConditions(id, userId));

/** Matches an active, editable (unlocked and not in Trash) resume owned by the user. */
const activeUnlockedResumeWhere = (id: string, userId: string) =>
	and(...activeResumeConditions(id, userId), eq(schema.resume.isLocked, false));

/** The fields a resume read or write returns to its owner. */
/** The Share settings every read of a resume carries. */
const shareColumns = {
	allowWordDownload: schema.resume.allowWordDownload,
	showInSearchEngines: schema.resume.showInSearchEngines,
	hideContactDetails: schema.resume.hideContactDetails,
	isPrimary: schema.resume.isPrimary,
};

const resumeColumns = {
	...shareColumns,
	id: schema.resume.id,
	name: schema.resume.name,
	slug: schema.resume.slug,
	tags: schema.resume.tags,
	data: schema.resume.data,
	aiOperationIds: schema.resume.aiOperationIds,
	isPublic: schema.resume.isPublic,
	isLocked: schema.resume.isLocked,
	showDownloadButtons: schema.resume.showDownloadButtons,
	createdAt: schema.resume.createdAt,
	updatedAt: schema.resume.updatedAt,
	hasPassword: sql<boolean>`${schema.resume.password} IS NOT NULL`,
};

const readResume = createDocumentRead((reader, userId, ids) =>
	reader
		.select({ ...resumeColumns, applicationId: schema.resume.applicationId })
		.from(schema.resume)
		.where(readableByOwner(schema.resume, userId, ids)),
);

const RESUME_AI_ACTIONS = [
	"import-pdf",
	"import-docx",
	"writing-review",
	"improve",
	"assistant",
	"career-chat",
	"tailor-resume",
] as const;

async function applyResumePatchTx(
	client: DbOrTx,
	input: {
		id: string;
		userId: string;
		operations: JsonPatchOperation[];
		expectedUpdatedAt?: Date;
		proposalApplications?: ProposalApplications;
		proposalSafety?: "v1";
	},
) {
	const [existing] = await client
		.select({
			name: schema.resume.name,
			data: schema.resume.data,
			isLocked: schema.resume.isLocked,
			updatedAt: schema.resume.updatedAt,
		})
		.from(schema.resume)
		.where(activeResumeWhere(input.id, input.userId))
		.for("update");

	if (!existing) throw new ORPCError("NOT_FOUND");
	if (existing.isLocked) throw new ORPCError("RESUME_LOCKED", { status: 403 });
	assertResumeVersion(existing.updatedAt, input.expectedUpdatedAt);
	await assertCurrentClientWrite(client, {
		userId: input.userId,
		document: { kind: "resume", id: input.id },
		proposalSafety: input.proposalSafety,
	});

	input.operations.forEach(assertValidPatchPointers);

	let patchedData: ResumeData;
	const storedData = parseStoredResumeData(existing.data);

	try {
		patchedData = applyResumePatches(storedData, input.operations);
	} catch (error) {
		if (error instanceof ResumePatchError) {
			throw new ORPCError("INVALID_PATCH_OPERATIONS", {
				status: 400,
				message: describeResumePatchError(error),
				data: { code: error.code, index: error.index, operation: error.operation },
			});
		}

		throw new ORPCError("INVALID_PATCH_OPERATIONS", {
			status: 400,
			message: error instanceof Error ? error.message : "Failed to apply patch operations",
		});
	}

	patchedData = parseWritableResumeData(patchedData);
	await adoptEmbeddedLetters(client, {
		userId: input.userId,
		resumeId: input.id,
		resumeName: existing.name,
		data: patchedData,
	});
	// The version guard is the ms-precision JS check above, under the SELECT ... FOR UPDATE lock.
	// Never compare expectedUpdatedAt in SQL: rows stamped by Postgres now() (defaultNow() on
	// insert) carry microseconds, while JS Dates are ms-truncated — SQL equality then matches
	// zero rows and every guarded patch on a fresh resume reports a version conflict forever.
	const [resume] = await client
		.update(schema.resume)
		.set({ data: patchedData })
		.where(activeUnlockedResumeWhere(input.id, input.userId))
		.returning(resumeColumns);

	if (!resume) {
		if (input.expectedUpdatedAt) throw resumeVersionConflict(existing.updatedAt);
		throw new ORPCError("NOT_FOUND");
	}
	const sourceIds = await saveProposalApplications(client, {
		userId: input.userId,
		document: { kind: "resume", id: input.id },
		applications: input.proposalApplications,
		conflict: () => resumeVersionConflict(existing.updatedAt),
	});
	if (sourceIds !== undefined) resume.aiOperationIds = sourceIds;

	// Checkpoint every patch (AI/API edit) atomically within the same transaction as the edit.
	// ponytail: a multi-patch agent turn writes one row per patch; 90-day retention bounds it.
	await writeVersion(client, {
		resumeId: resume.id,
		userId: input.userId,
		data: resume.data,
		aiOperationIds: resume.aiOperationIds,
		kind: "ai",
	});

	return resume;
}

const tags = {
	list: async (input: { userId: string }) => {
		const result = await db
			.select({ tags: schema.resume.tags })
			.from(schema.resume)
			.where(and(eq(schema.resume.userId, input.userId), isLive(schema.resume)));

		return [...new Set(result.flatMap((tag) => tag.tags))].sort((a, b) => a.localeCompare(b));
	},
};

const statistics = {
	recordDownload: async (input: {
		username: string;
		slug: string;
		requestHeaders: Headers;
		trustedClient?: string;
		currentUserId?: string;
	}): Promise<boolean> => {
		const resume = await findResume(input, {
			id: schema.resume.id,
			userId: schema.resume.userId,
			isPublic: schema.resume.isPublic,
			passwordHash: schema.resume.password,
		});

		if (!resume) throw new ORPCError("NOT_FOUND");
		const viewer = input.currentUserId ? { id: input.currentUserId } : null;
		assertCanView(resume, viewer);
		if (requiresPassword(resume, viewer) && !hasResumeAccess(input.requestHeaders, resume.id, resume.passwordHash)) {
			throw new ORPCError("NEED_PASSWORD", {
				status: 401,
				data: { username: input.username, slug: input.slug },
			});
		}

		// Like views, a visitor's downloads count once an hour, so repeated calls can't inflate the number.
		if (shouldCountForStatistics(resume, viewer))
			await countVisit({ kind: "download", resumeId: resume.id, trustedClient: input.trustedClient });
		return true;
	},

	getById: async (input: { id: string; userId: string }) => {
		const [statistics] = await db
			.select({
				isPublic: schema.resume.isPublic,
				views: schema.resumeStatistics.views,
				downloads: schema.resumeStatistics.downloads,
				lastViewedAt: schema.resumeStatistics.lastViewedAt,
				lastDownloadedAt: schema.resumeStatistics.lastDownloadedAt,
			})
			.from(schema.resumeStatistics)
			.rightJoin(schema.resume, eq(schema.resumeStatistics.resumeId, schema.resume.id))
			.where(activeResumeWhere(input.id, input.userId));

		if (!statistics) throw new ORPCError("NOT_FOUND");

		return {
			isPublic: statistics.isPublic,
			views: statistics.views ?? 0,
			downloads: statistics.downloads ?? 0,
			lastViewedAt: statistics.lastViewedAt,
			lastDownloadedAt: statistics.lastDownloadedAt,
		};
	},

	increment: async (input: { id: string; views?: boolean; downloads?: boolean }) => {
		const views = input.views ? 1 : 0;
		const downloads = input.downloads ? 1 : 0;
		const lastViewedAt = input.views ? sql`now()` : undefined;
		const lastDownloadedAt = input.downloads ? sql`now()` : undefined;
		const today = new Date().toISOString().slice(0, 10);

		await db.transaction(async (tx) => {
			await tx
				.insert(schema.resumeStatistics)
				.values({
					resumeId: input.id,
					views,
					downloads,
					lastViewedAt,
					lastDownloadedAt,
				})
				.onConflictDoUpdate({
					target: [schema.resumeStatistics.resumeId],
					set: {
						views: sql`${schema.resumeStatistics.views} + ${views}`,
						downloads: sql`${schema.resumeStatistics.downloads} + ${downloads}`,
						lastViewedAt,
						lastDownloadedAt,
					},
				});

			await tx
				.insert(schema.resumeStatisticsDaily)
				.values({ resumeId: input.id, date: today, views, downloads })
				.onConflictDoUpdate({
					target: [schema.resumeStatisticsDaily.resumeId, schema.resumeStatisticsDaily.date],
					set: {
						views: sql`${schema.resumeStatisticsDaily.views} + ${views}`,
						downloads: sql`${schema.resumeStatisticsDaily.downloads} + ${downloads}`,
					},
				});
		});
	},

	// Returns the last `days` (default 30) of daily view/download counts, zero-filled so the series is continuous.
	getDailySeries: async (input: { id: string; userId: string; days?: number }) => {
		const days = input.days ?? 30;

		const [resume] = await db
			.select({ id: schema.resume.id })
			.from(schema.resume)
			.where(activeResumeWhere(input.id, input.userId));

		if (!resume) throw new ORPCError("NOT_FOUND");

		const now = new Date();
		const utcDay = (offset: number) =>
			new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset)).toISOString().slice(0, 10);
		const start = utcDay(days - 1);
		const dates = Array.from({ length: days }, (_, i) => utcDay(days - 1 - i));

		const rows = await db
			.select({
				date: schema.resumeStatisticsDaily.date,
				views: schema.resumeStatisticsDaily.views,
				downloads: schema.resumeStatisticsDaily.downloads,
			})
			.from(schema.resumeStatisticsDaily)
			.where(and(eq(schema.resumeStatisticsDaily.resumeId, input.id), gte(schema.resumeStatisticsDaily.date, start)));

		const byDate = new Map(rows.map((row) => [row.date, row]));

		return dates.map((date) => ({
			date,
			views: byDate.get(date)?.views ?? 0,
			downloads: byDate.get(date)?.downloads ?? 0,
		}));
	},
};

function toSharedResumeResponse(
	resume: {
		id: string;
		name: string;
		slug: string;
		tags: string[];
		data: ResumeData;
		isPublic: boolean;
		isLocked: boolean;
		showDownloadButtons: boolean;
		allowWordDownload: boolean;
		showInSearchEngines: boolean;
		hideContactDetails: boolean;
		isPrimary: boolean;
	},
	hasPassword: boolean,
) {
	return {
		showInSearchEngines: resume.showInSearchEngines,
		hideContactDetails: resume.hideContactDetails,
		isPrimary: resume.isPrimary,
		id: resume.id,
		name: resume.name,
		slug: resume.slug,
		tags: resume.tags,
		data: resume.data,
		isPublic: resume.isPublic,
		isLocked: resume.isLocked,
		showDownloadButtons: resume.showDownloadButtons,
		allowWordDownload: resume.allowWordDownload,
		hasPassword,
	};
}

export async function notifyResumeUpdated(event: ResumeUpdatedEvent | ResumeUpdatedEvent[]) {
	try {
		await publishResumeUpdated(event);
	} catch (error) {
		console.warn("Failed to publish resume.updated event:", error);
	}
}

// One conditional UPDATE skips locked rows atomically; only a miss pays for the read that says why.
// Resumes in Trash miss both the update and the fallback read (activeResumeWhere), throwing NOT_FOUND without leaking lock state.
/**
 * Writes fields next to the data (lock, password, linked application) and answers with the accepted revision, so an
 * open editor builds its next autosave on it instead of conflicting with it. With `expectedUpdatedAt` the write is
 * conditional like `update`: a revision the caller hasn't seen returns RESUME_VERSION_CONFLICT.
 */
export async function writeResumeFields(input: {
	id: string;
	userId: string;
	set: Partial<typeof schema.resume.$inferInsert>;
	/** Refuse on a locked resume (everything but the lock itself). */
	unlockedOnly: boolean;
	expectedUpdatedAt?: Date | undefined;
	mutation: ResumeUpdatedEvent["mutation"];
	/** Runs first in the same transaction, such as taking the account lock that keeps lock order with other writes. */
	before?: (tx: DbOrTx) => Promise<unknown>;
}) {
	const write = async (tx: DbOrTx) => {
		await input.before?.(tx);
		const [existing] = await tx
			.select({ isLocked: schema.resume.isLocked, updatedAt: schema.resume.updatedAt })
			.from(schema.resume)
			.where(activeResumeWhere(input.id, input.userId))
			.for("update");
		if (!existing) throw new ORPCError("NOT_FOUND");
		if (input.unlockedOnly && existing.isLocked) throw new ORPCError("RESUME_LOCKED", { status: 403 });
		assertResumeVersion(existing.updatedAt, input.expectedUpdatedAt);
		// Each revision is later than the last, even in the same millisecond, so a stale revision can't match it.
		const updatedAt = new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1));
		const [updated] = await tx
			.update(schema.resume)
			.set({ ...input.set, updatedAt })
			.where(activeResumeWhere(input.id, input.userId))
			.returning(resumeColumns);
		if (!updated) throw new ORPCError("NOT_FOUND");
		return updated;
	};
	const resume = await db.transaction(write);
	await notifyResumeUpdated({
		type: "resume.updated",
		resumeId: resume.id,
		userId: input.userId,
		updatedAt: resume.updatedAt.toISOString(),
		mutation: input.mutation,
	});
	return resume;
}

let unusedHash: Promise<string> | undefined;
const unusedPasswordHash = () => (unusedHash ??= hash(generateId(), 10));

/** Every storage prefix owned by one resume. Shared account pictures stay outside them. */
const resumeStorageKeys = (userId: string, resumeId: string) => [
	`uploads/${userId}/screenshots/${resumeId}`,
	`uploads/${userId}/pdfs/${resumeId}`,
];

export const resumeService = {
	tags,
	statistics,

	checkSlug,

	versions: {
		list: listVersions,
		get: getVersion,
		rename: renameVersion,
		delete: deleteVersion,

		/** "Name this version": keeps the resume as it is now, until the user deletes it. */
		create: async (input: { resumeId: string; userId: string; name: string }) => {
			const current = await resumeService.getById({ id: input.resumeId, userId: input.userId });
			return writeVersion(db, {
				resumeId: input.resumeId,
				userId: input.userId,
				data: current.data,
				aiOperationIds: current.aiOperationIds,
				kind: "named",
				name: input.name,
			});
		},

		// Non-destructive restore: writes the snapshot's data back through the normal update path, so
		// prior versions remain and the restore is itself just another (snapshot-able, undoable) change.
		restore: async (input: { resumeId: string; versionId: string; userId: string; proposalSafety?: "v1" }) => {
			// Check lock state before loading or validating historical data so locked resumes fail without expensive work.
			const current = await resumeService.getById({ id: input.resumeId, userId: input.userId });
			if (current.isLocked) throw new ORPCError("RESUME_LOCKED", { status: 403 });

			const version = await getVersion(input);

			// Capture the pre-restore state first so the restore itself is undoable.
			// A named version's name goes with both snapshots, so History says which version was restored.
			const restoredName = version.name || undefined;
			await writeVersion(db, {
				resumeId: input.resumeId,
				userId: input.userId,
				data: current.data,
				aiOperationIds: current.aiOperationIds,
				kind: "before-restore",
				...(restoredName ? { name: restoredName } : {}),
			});

			const updated = await resumeService.update({
				id: input.resumeId,
				userId: input.userId,
				// A version saved without the web page's custom CSS, a file name or company descriptions is restored without them.
				data: withSavedMetadata(version.data),
				aiOperationIds: version.aiOperationIds,
				expectedUpdatedAt: current.updatedAt,
				skipAutoSnapshot: true,
				...(input.proposalSafety ? { proposalSafety: input.proposalSafety } : {}),
			});

			await writeVersion(db, {
				resumeId: input.resumeId,
				userId: input.userId,
				data: updated.data,
				aiOperationIds: updated.aiOperationIds,
				kind: "restored",
				...(restoredName ? { name: restoredName } : {}),
			});

			return updated;
		},
	},

	list: async (input: {
		userId: string;
		tags: string[];
		sort: "lastUpdatedAt" | "createdAt" | "name";
		limit?: number | undefined;
		offset?: number | undefined;
	}) => {
		const where = and(
			eq(schema.resume.userId, input.userId),
			isLive(schema.resume),
			input.tags.length > 0 ? arrayContains(schema.resume.tags, input.tags) : undefined,
		);
		// Stable across page boundaries even when an import gave several resumes the same timestamp.
		const order = (row: Record<"id" | "name" | "updatedAt" | "createdAt", SQLWrapper>) => [
			match(input.sort)
				.with("lastUpdatedAt", () => desc(row.updatedAt))
				.with("createdAt", () => asc(row.createdAt))
				.with("name", () => asc(row.name))
				.exhaustive(),
			asc(row.id),
		];
		const query = db
			.select({
				id: schema.resume.id,
				name: schema.resume.name,
				slug: schema.resume.slug,
				tags: schema.resume.tags,
				isPublic: schema.resume.isPublic,
				isLocked: schema.resume.isLocked,
				showDownloadButtons: schema.resume.showDownloadButtons,
				...shareColumns,
				createdAt: schema.resume.createdAt,
				updatedAt: schema.resume.updatedAt,
			})
			.from(schema.resume)
			.where(where)
			.orderBy(...order(schema.resume));

		if (input.limit === undefined && input.offset === undefined) {
			const items = await query;
			return { items, total: items.length };
		}

		// Keep the count when the offset is beyond the last row. Both subqueries see the
		// same snapshot and only the requested page crosses the database connection.
		const totals = db
			.select({ matches: count().as("matches") })
			.from(schema.resume)
			.where(where)
			.as("totals");
		const page = query
			.limit(input.limit ?? 20)
			.offset(input.offset ?? 0)
			.as("page");
		const rows = await db
			.select()
			.from(totals)
			.leftJoin(page, sql`true`)
			.orderBy(...order(page));
		return { items: rows.flatMap((row) => row.page ?? []), total: rows[0]?.totals.matches ?? 0 };
	},

	/** Share and the letter editor name one live resume, including an unpublished primary. */
	getLinkTarget: async (input: { userId: string } & ({ id: string } | { primary: true })) => {
		const { resume } = schema;
		const target = "id" in input ? eq(resume.id, input.id) : eq(resume.isPrimary, true);
		const [row] = await db
			.select({ id: resume.id, name: resume.name, isPublic: resume.isPublic })
			.from(resume)
			.where(and(eq(resume.userId, input.userId), isLive(resume), target))
			.limit(1);
		return row ?? null;
	},

	/** The update stream only needs the revision. Keep the same ownership and visibility as getById. */
	getRevision: async (input: { id: string; userId: string }) => {
		const [resume] = await db
			.select({ updatedAt: schema.resume.updatedAt })
			.from(schema.resume)
			.where(readableByOwner(schema.resume, input.userId, input.id));
		if (!resume) throw new ORPCError("NOT_FOUND");
		return resume.updatedAt;
	},

	getById: async (input: DocumentRead, reader: DbOrTx = db) => {
		const resume = await readResume(input, reader);

		if (!resume) throw new ORPCError("NOT_FOUND");

		// Clients get the current data shape (structured dates and their text in step), not the stored one.
		return {
			...resume,
			data: parseStoredResumeData(resume.data),
			aiUsage: await readAiUsage(input.userId, resume.aiOperationIds, reader),
		};
	},

	getBySlug: async (input: {
		username: string;
		slug: string;
		requestHeaders: Headers;
		trustedClient?: string;
		currentUserId?: string;
		requirePublic?: boolean;
		expectedResumeId?: string;
	}) => {
		const resume = await findResume(input, {
			id: schema.resume.id,
			userId: schema.resume.userId,
			name: schema.resume.name,
			slug: schema.resume.slug,
			tags: schema.resume.tags,
			data: schema.resume.data,
			isPublic: schema.resume.isPublic,
			isLocked: schema.resume.isLocked,
			showDownloadButtons: schema.resume.showDownloadButtons,
			...shareColumns,
			passwordHash: schema.resume.password,
			hasPassword: sql<boolean>`${schema.resume.password} IS NOT NULL`,
		});

		if (
			!resume ||
			(input.requirePublic && !resume.isPublic) ||
			(input.expectedResumeId && resume.id !== input.expectedResumeId)
		)
			throw new ORPCError("NOT_FOUND");

		const viewer = input.currentUserId ? { id: input.currentUserId } : null;
		assertCanView(resume, viewer);

		if (requiresPassword(resume, viewer) && !hasResumeAccess(input.requestHeaders, resume.id, resume.passwordHash)) {
			throw new ORPCError("NEED_PASSWORD", {
				status: 401,
				data: { username: input.username, slug: input.slug },
			});
		}

		if (shouldCountForStatistics(resume, viewer))
			await countVisit({ kind: "view", resumeId: resume.id, trustedClient: input.trustedClient });

		const current = { ...resume, data: parseStoredResumeData(resume.data) };
		return toSharedResumeResponse(redactResumeForViewer(current, isOwner(current, viewer)), resume.hasPassword);
	},

	create: async (input: {
		id?: string;
		userId: string;
		name: string;
		/** Generated from the name, and made unique among the user's resumes, when omitted. */
		slug?: string;
		tags: string[];
		locale?: Locale;
		data?: ResumeData;
		aiOperationIds?: string[];
		/** The first version in History: "created", or "import" for an imported document. */
		origin?: "created" | "import";
		/** The name follows the headline until someone renames the resume. */
		autoName?: boolean;
		/** More writes that must land with the resume or not at all, in its transaction. */
		inTransaction?: (tx: DbOrTx, id: string) => Promise<void>;
	}) => {
		const id = input.id ?? generateId();
		const data = parseWritableResumeData(structuredClone(input.data ?? defaultResumeData));
		if (input.locale) data.metadata.page.locale = input.locale;

		if (input.slug !== undefined && !isValidSlug(input.slug)) {
			throw new ORPCError("INVALID_SLUG", { status: 400 });
		}

		try {
			// An app-made address follows the name until the resume is published (see followNameWithSlug). A default
			// name ("Untitled resume", in the user's language) gives the neutral "resume" instead of a translation.
			const slug =
				input.slug ?? (await findFreeSlug(db, input.userId, input.autoName ? DEFAULT_SLUG_STEM : input.name));
			await db.transaction(async (tx) => {
				if (input.aiOperationIds?.length) await lockUser(tx, input.userId);
				await assertAiOperations(input.userId, input.aiOperationIds ?? [], RESUME_AI_ACTIONS, tx);
				// The resume row comes first: letters an imported file carried are saved linked to it.
				const stored = structuredClone(data);
				detachEmbeddedLetters(stored);
				await tx.insert(schema.resume).values({
					id,
					name: input.name,
					autoName: input.autoName ?? false,
					slug,
					autoSlug: input.slug === undefined,
					tags: input.tags,
					userId: input.userId,
					data: stored,
					aiOperationIds: [...new Set(input.aiOperationIds ?? [])],
				});
				await adoptEmbeddedLetters(tx, { userId: input.userId, resumeId: id, resumeName: input.name, data });
				await input.inTransaction?.(tx, id);
			});

			// History is never empty: its first entry is where the document came from (best effort).
			await writeVersion(db, {
				resumeId: id,
				userId: input.userId,
				data,
				aiOperationIds: input.aiOperationIds ?? [],
				kind: input.origin ?? "created",
			}).catch((error: unknown) => console.warn("Failed to save the first version:", error));

			await notifyResumeUpdated({
				type: "resume.updated",
				resumeId: id,
				userId: input.userId,
				updatedAt: new Date().toISOString(),
				mutation: "create",
			});

			return id;
		} catch (error) {
			if (error instanceof ORPCError) throw error;

			const constraint = uniqueConstraint(error);

			if (constraint === "resume_slug_user_id_unique") {
				throw new ORPCError("RESUME_SLUG_ALREADY_EXISTS", { status: 400 });
			}
			// Only a client-chosen ID can collide: another press of the same request got there first, or the ID is taken.
			// Expected, so it's answered, not logged with the resume's contents.
			if (input.id && constraint === "resume_pkey") throw idInUse();

			console.error("Couldn't create the resume. Try again.:", error);
			throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "Couldn't create the resume. Try again." });
		}
	},

	update: async (input: {
		id: string;
		userId: string;
		name?: string;
		slug?: string;
		tags?: string[];
		data?: ResumeData;
		aiOperationIds?: string[];
		isPublic?: boolean;
		showDownloadButtons?: boolean;
		allowWordDownload?: boolean;
		showInSearchEngines?: boolean;
		hideContactDetails?: boolean;
		isPrimary?: boolean;
		expectedUpdatedAt?: Date;
		skipAutoSnapshot?: boolean;
		/** The editor visit this save belongs to; its autosaves share one version. */
		sessionId?: string;
		proposalApplications?: ProposalApplications;
		proposalSafety?: "v1";
	}) => {
		if (input.aiOperationIds !== undefined && input.data === undefined)
			throw new ORPCError("BAD_REQUEST", { message: "Save AI request sources with the reviewed resume content." });
		const hasUpdatableField =
			input.name !== undefined ||
			input.slug !== undefined ||
			input.tags !== undefined ||
			input.data !== undefined ||
			input.aiOperationIds !== undefined ||
			input.isPublic !== undefined ||
			input.showDownloadButtons !== undefined ||
			input.allowWordDownload !== undefined ||
			input.showInSearchEngines !== undefined ||
			input.hideContactDetails !== undefined ||
			input.isPrimary !== undefined ||
			Boolean(input.proposalApplications && Object.keys(input.proposalApplications).length > 0);
		if (!hasUpdatableField)
			throw new ORPCError("BAD_REQUEST", {
				status: 400,
				message: "Provide at least one field to update.",
			});
		const resume = await db
			.transaction(async (tx) => {
				if (input.aiOperationIds?.length) await lockUser(tx, input.userId);
				const [existing] = await tx
					.select({
						name: schema.resume.name,
						data: schema.resume.data,
						slug: schema.resume.slug,
						isLocked: schema.resume.isLocked,
						isPublic: schema.resume.isPublic,
						autoName: schema.resume.autoName,
						autoSlug: schema.resume.autoSlug,
						updatedAt: schema.resume.updatedAt,
					})
					.from(schema.resume)
					.where(activeResumeWhere(input.id, input.userId))
					.for("update");

				if (!existing) throw new ORPCError("NOT_FOUND");
				if (existing.isLocked) throw new ORPCError("RESUME_LOCKED", { status: 403 });
				assertResumeVersion(existing.updatedAt, input.expectedUpdatedAt);
				if (input.aiOperationIds !== undefined)
					await assertAiOperations(input.userId, input.aiOperationIds, RESUME_AI_ACTIONS, tx);
				if (input.data !== undefined)
					await assertCurrentClientWrite(tx, {
						userId: input.userId,
						document: { kind: "resume", id: input.id },
						proposalSafety: input.proposalSafety,
					});

				// A new address must follow the pattern; existing ones that don't keep working until changed.
				const renamed = input.slug !== undefined && input.slug !== existing.slug;
				if (renamed && !isValidSlug(input.slug as string)) {
					throw new ORPCError("INVALID_SLUG", { status: 400 });
				}
				if (renamed) {
					await recordSlugChange(tx, {
						userId: input.userId,
						resumeId: input.id,
						from: existing.slug,
						to: input.slug as string,
					});
				}

				const normalizedData = input.data ? parseWritableResumeData(input.data) : undefined;
				// Apps built before the web page's custom CSS drop `metadata.web.css` from the data they send; keep the
				// saved stylesheet then. Clearing it sends an empty string.
				const savedCss = (existing.data as ResumeData | null)?.metadata?.web?.css;
				if (normalizedData && savedCss && normalizedData.metadata.web?.css === undefined)
					normalizedData.metadata.web = { showCredit: true, ...normalizedData.metadata.web, css: savedCss };
				// The same for the download file name: apps built before it drop `metadata.fileName`.
				const savedFileName = (existing.data as ResumeData | null)?.metadata?.fileName;
				if (normalizedData && savedFileName && normalizedData.metadata.fileName === undefined)
					normalizedData.metadata.fileName = savedFileName;
				// And for the company description of each experience entry.
				if (normalizedData && existing.data) keepCompanyDescriptions(normalizedData, existing.data);
				// And for compact dates, which those apps read as plain numeric ones.
				if (normalizedData && existing.data) keepShortYear(normalizedData, existing.data);
				if (normalizedData)
					await adoptEmbeddedLetters(tx, {
						userId: input.userId,
						resumeId: input.id,
						resumeName: input.name ?? existing.name,
						data: normalizedData,
					});
				// A blank resume is named after its headline until someone names it by hand.
				const followedName =
					existing.autoName && input.name === undefined && normalizedData
						? normalizedData.basics.headline.trim().slice(0, 100) || undefined
						: undefined;
				const nextName = input.name ?? followedName;
				if (nextName !== undefined && nextName !== existing.name && input.slug === undefined)
					await followNameWithSlug(tx, { userId: input.userId, resumeId: input.id, name: nextName });
				// Publishing the account's first web page makes it the primary one, so the short link opens it.
				if (input.isPublic === true && !existing.isPublic && input.isPrimary === undefined)
					await claimPrimaryIfNone(tx, { userId: input.userId, resumeId: input.id });
				const updateData: Partial<typeof schema.resume.$inferSelect> = {
					...(input.proposalApplications && Object.keys(input.proposalApplications).length
						? { updatedAt: new Date() }
						: {}),
					...(input.name !== undefined ? { name: input.name, autoName: false } : {}),
					...(followedName ? { name: followedName } : {}),
					...(input.slug !== undefined ? { slug: input.slug } : {}),
					// Once chosen by hand or published, the address stays put.
					...(input.slug !== undefined || input.isPublic === true ? { autoSlug: false } : {}),
					...(input.tags !== undefined ? { tags: input.tags } : {}),
					...(normalizedData ? { data: normalizedData } : {}),
					...(input.aiOperationIds !== undefined ? { aiOperationIds: [...new Set(input.aiOperationIds)] } : {}),
					...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
					...(input.showDownloadButtons !== undefined ? { showDownloadButtons: input.showDownloadButtons } : {}),
					...(input.allowWordDownload !== undefined ? { allowWordDownload: input.allowWordDownload } : {}),
					...(input.showInSearchEngines !== undefined ? { showInSearchEngines: input.showInSearchEngines } : {}),
					...(input.hideContactDetails !== undefined ? { hideContactDetails: input.hideContactDetails } : {}),
					...(input.isPrimary !== undefined ? { isPrimary: input.isPrimary } : {}),
				};

				// Only a published resume can become the primary one; it takes the role from the account's previous primary.
				if (input.isPrimary === true) {
					if (!(input.isPublic ?? existing.isPublic))
						throw new ORPCError("RESUME_NOT_PUBLIC", {
							status: 400,
							message: "Publish the resume before making it primary.",
						});
					await tx
						.update(schema.resume)
						.set({ isPrimary: false })
						.where(
							and(
								eq(schema.resume.userId, input.userId),
								eq(schema.resume.isPrimary, true),
								ne(schema.resume.id, input.id),
							),
						);
				}

				const [updated] = await tx
					.update(schema.resume)
					.set(updateData)
					.where(activeUnlockedResumeWhere(input.id, input.userId))
					.returning(resumeColumns);

				if (!updated) throw new ORPCError("NOT_FOUND");
				const sourceIds = await saveProposalApplications(tx, {
					userId: input.userId,
					document: { kind: "resume", id: input.id },
					applications: input.proposalApplications,
					conflict: () => resumeVersionConflict(existing.updatedAt),
				});
				if (sourceIds !== undefined) updated.aiOperationIds = sourceIds;
				return updated;
			})
			.catch(async (error: unknown) => {
				if (error instanceof CurrentClientRequired) throw await refuseOlderClient(input);
				if (error instanceof ORPCError) throw error;

				if (uniqueConstraint(error) === "resume_slug_user_id_unique") {
					throw new ORPCError("RESUME_SLUG_ALREADY_EXISTS", { status: 400 });
				}

				// A concurrent first publish or explicit Make primary took the role as this one tried to. Nothing is
				// written; the owner can act again (the retry then takes the role over from that resume).
				if (uniqueConstraint(error) === "resume_primary_unique") {
					throw new ORPCError("RESUME_PRIMARY_CONFLICT", {
						status: 409,
						message: "Another resume became the primary one at the same time. Try again.",
					});
				}

				console.error("Couldn't update the resume. Try again.:", error);
				throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "Couldn't update the resume. Try again." });
			});

		// Data edits refresh this editing session's version (see saveSessionVersion).
		if (input.data !== undefined && !input.skipAutoSnapshot) {
			await saveSessionVersion({
				resumeId: resume.id,
				userId: input.userId,
				data: resume.data,
				aiOperationIds: resume.aiOperationIds,
				...(input.sessionId ? { sessionId: input.sessionId } : {}),
			});
		}

		await notifyResumeUpdated({
			type: "resume.updated",
			resumeId: resume.id,
			userId: input.userId,
			updatedAt: resume.updatedAt.toISOString(),
			mutation: "update",
		});

		return { ...resume, aiUsage: await readAiUsage(input.userId, resume.aiOperationIds) };
	},

	patch: async (input: {
		id: string;
		userId: string;
		operations: JsonPatchOperation[];
		expectedUpdatedAt?: Date;
		proposalApplications?: ProposalApplications;
		proposalSafety?: "v1";
	}) => {
		const resume = await db
			.transaction((tx) => applyResumePatchTx(tx, input))
			.catch(async (error: unknown) => {
				throw error instanceof CurrentClientRequired ? await refuseOlderClient(input) : error;
			});

		await notifyResumeUpdated({
			type: "resume.updated",
			resumeId: resume.id,
			userId: input.userId,
			updatedAt: resume.updatedAt.toISOString(),
			mutation: "patch",
		});

		return resume;
	},

	patchInTransaction: applyResumePatchTx,

	setLocked: (input: { id: string; userId: string; isLocked: boolean; expectedUpdatedAt?: Date | undefined }) =>
		writeResumeFields({
			id: input.id,
			userId: input.userId,
			set: { isLocked: input.isLocked },
			unlockedOnly: false,
			expectedUpdatedAt: input.expectedUpdatedAt,
			mutation: "lock",
		}),

	setPassword: async (input: { id: string; userId: string; password: string; expectedUpdatedAt?: Date | undefined }) =>
		writeResumeFields({
			id: input.id,
			userId: input.userId,
			set: { password: await hash(input.password, 10) },
			unlockedOnly: true,
			expectedUpdatedAt: input.expectedUpdatedAt,
			mutation: "password",
		}),

	verifyPassword: async (input: {
		slug: string;
		username: string;
		password: string;
		responseHeaders?: Headers;
		trustedClient?: string | undefined;
	}) => {
		const resume = await findResume(
			input,
			{ id: schema.resume.id, password: schema.resume.password },
			isNotNull(schema.resume.password),
			eq(schema.resume.isPublic, true),
		);

		if (!(await consumeResumePasswordLimit({ resumeId: resume?.id ?? "missing", trustedClient: input.trustedClient })))
			throw new ORPCError("TOO_MANY_REQUESTS");
		// A miss costs the same bcrypt work as a wrong password, so timing doesn't reveal which addresses exist.
		const passwordHash = resume?.password ?? (await unusedPasswordHash());
		const isValid = await compare(input.password, passwordHash);
		if (!resume) throw new ORPCError("INVALID_PASSWORD", { status: 401 });

		if (!isValid) throw new ORPCError("INVALID_PASSWORD", { status: 401 });

		if (input.responseHeaders) grantResumeAccess(input.responseHeaders, resume.id, passwordHash);

		return true;
	},

	removePassword: (input: { id: string; userId: string; expectedUpdatedAt?: Date | undefined }) =>
		writeResumeFields({
			id: input.id,
			userId: input.userId,
			set: { password: null },
			unlockedOnly: true,
			expectedUpdatedAt: input.expectedUpdatedAt,
			mutation: "password",
		}),

	/**
	 * With `trashedBefore`, deletes only if the resume is still in Trash since before then (Trash expiry): a resume
	 * restored meanwhile stays, and a lock doesn't keep an expired one.
	 */
	delete: async (input: { id: string; userId: string; trashedBefore?: Date }) => {
		const target = and(
			eq(schema.resume.id, input.id),
			eq(schema.resume.userId, input.userId),
			input.trashedBefore ? lt(schema.resume.trashedAt, input.trashedBefore) : undefined,
		);
		const deleted = await db.transaction(async (tx) => {
			await lockUser(tx, input.userId);
			const [resume] = await tx.select({ isLocked: schema.resume.isLocked }).from(schema.resume).where(target);

			if (!resume) {
				if (input.trashedBefore) return false;
				throw new ORPCError("NOT_FOUND");
			}
			if (resume.isLocked && !input.trashedBefore) throw new ORPCError("RESUME_LOCKED", { status: 403 });

			await tx.delete(schema.resume).where(target);
			await enqueueStorageCleanup(tx, input.userId, resumeStorageKeys(input.userId, input.id));
			return true;
		});
		if (!deleted) return;

		await runStorageCleanup({
			storageKeys: resumeStorageKeys(input.userId, input.id),
			limit: 2,
		})
			.then(reportStorageCleanupSummary)
			.catch((error: unknown) => console.warn("Failed to run resume storage cleanup now; it will retry.", error));

		await notifyResumeUpdated({
			type: "resume.updated",
			resumeId: input.id,
			userId: input.userId,
			updatedAt: new Date().toISOString(),
			mutation: "delete",
		});
	},

	/**
	 * Permanently deletes a batch of this account's trashed resumes in one statement. `ids` narrows it to selected
	 * documents; `trashedBefore` keeps a resume restored by another request. Cleanup jobs are written in the same
	 * transaction; a bounded immediate pass runs after commit and the scheduler retries anything still pending.
	 */
	deleteTrashedMany: async (input: { userId: string; ids?: readonly string[]; trashedBefore?: Date }) => {
		const target = and(
			eq(schema.resume.userId, input.userId),
			isNotNull(schema.resume.trashedAt),
			input.ids ? inArray(schema.resume.id, [...input.ids]) : undefined,
			input.trashedBefore ? lt(schema.resume.trashedAt, input.trashedBefore) : undefined,
		);
		const ids = await db.transaction(async (tx) => {
			await lockUser(tx, input.userId);
			const rows = await tx.delete(schema.resume).where(target).returning({ id: schema.resume.id });
			const deleted = rows.map((row) => row.id);
			await enqueueStorageCleanup(
				tx,
				input.userId,
				deleted.flatMap((id) => resumeStorageKeys(input.userId, id)),
			);
			return deleted;
		});
		if (ids.length === 0) return 0;

		const cleanupKeys = ids.flatMap((id) => resumeStorageKeys(input.userId, id));
		await runStorageCleanup({ storageKeys: cleanupKeys.slice(0, 200), limit: 200 })
			.then(reportStorageCleanupSummary)
			.catch((error: unknown) => console.warn("Failed to run Trash storage cleanup now; it will retry.", error));

		const chunkSize = 100;
		for (let start = 0; start < ids.length; start += chunkSize) {
			const chunk = ids.slice(start, start + chunkSize);
			await Promise.allSettled(
				chunk.map((id) =>
					notifyResumeUpdated({
						type: "resume.updated",
						resumeId: id,
						userId: input.userId,
						updatedAt: new Date().toISOString(),
						mutation: "delete",
					}),
				),
			);
		}
		return ids.length;
	},
};
