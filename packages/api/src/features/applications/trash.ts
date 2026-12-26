import type { EditableFields } from "../../dto/application";
import type { DbOrTx } from "@reactive-resume/db/client";
import { ORPCError } from "@orpc/client";
import { and, asc, count, desc, eq, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as schema from "@reactive-resume/db/schema";
import { requestRunCancellation } from "../agent/cancellation";
import { lockUser } from "../documents/ownership";
import { getStorageService } from "../storage/service";
import { activeApplications } from "./access";
import { importPostingCheck } from "./duplicates";

type TrashItem = { id: string; trashedAt: Date };
type Selection = { userId: string; items: TrashItem[] };

// Match the millisecond precision of the client even when an application is restored and
// moved back to Trash in the same clock tick. Both timestamps in an UPDATE use one clock.
const nextRevision = sql`greatest(date_trunc('milliseconds', statement_timestamp()),
 date_trunc('milliseconds', ${schema.application.updatedAt}) + interval '1 millisecond')`;

async function removeFiles(storage: ReturnType<typeof getStorageService>, keys: string[]) {
	for (let offset = 0; offset < keys.length; offset += 8)
		await Promise.allSettled(keys.slice(offset, offset + 8).map((key) => storage.delete(key)));
}

function storageKeyFromApplicationUrl(userId: string, value: string | null | undefined) {
	if (!value) return null;

	let pathname: string;
	try {
		pathname = value.startsWith("/") ? value : new URL(value).pathname;
	} catch {
		return null;
	}

	// Only the single file uploadFile writes (pictures/<uuid>.pdf, older ones <timestamp>.pdf): an edited URL
	// must never point delete at a folder or another kind of file.
	const key = pathname.match(/^\/(?:api\/)?(uploads\/[^/]+\/pictures\/[\w-]+\.pdf)$/)?.[1];
	return key?.startsWith(`uploads/${userId}/`) ? key : null;
}

export async function deleteApplicationAttachments(
	userId: string,
	applications: Pick<EditableFields, "resumeFileUrl" | "coverLetterUrl" | "postingFileUrl">[],
) {
	const candidateKeys = [
		...new Set(
			applications.flatMap((application) => [
				storageKeyFromApplicationUrl(userId, application.resumeFileUrl),
				storageKeyFromApplicationUrl(userId, application.coverLetterUrl),
				storageKeyFromApplicationUrl(userId, application.postingFileUrl),
			]),
		),
	].filter((key): key is string => !!key);

	if (candidateKeys.length === 0) return;

	const remainingApplications = await db
		.select({
			resumeFileUrl: schema.application.resumeFileUrl,
			coverLetterUrl: schema.application.coverLetterUrl,
			postingFileUrl: schema.application.postingFileUrl,
		})
		.from(schema.application)
		.where(
			and(
				eq(schema.application.userId, userId),
				or(
					isNotNull(schema.application.resumeFileUrl),
					isNotNull(schema.application.coverLetterUrl),
					isNotNull(schema.application.postingFileUrl),
				),
			),
		);

	const referencedKeys = new Set(
		remainingApplications.flatMap((application) => [
			storageKeyFromApplicationUrl(userId, application.resumeFileUrl),
			storageKeyFromApplicationUrl(userId, application.coverLetterUrl),
			storageKeyFromApplicationUrl(userId, application.postingFileUrl),
		]),
	);
	const keys = candidateKeys.filter((key) => !referencedKeys.has(key));

	if (keys.length === 0) return;
	const storageService = getStorageService();
	await removeFiles(storageService, keys);
}

function applicationThreads(reader: DbOrTx, userId: string, applicationIds: string[]) {
	if (!applicationIds.length) return Promise.resolve([]);
	return reader
		.select({ id: schema.agentThread.id, runId: schema.agentThread.activeRunId })
		.from(schema.agentThread)
		.where(and(eq(schema.agentThread.userId, userId), inArray(schema.agentThread.applicationId, applicationIds)));
}

/** Captured run IDs cannot cancel a newer conversation started after a restore. */
async function stopApplicationRuns(threads: { runId: string | null }[]) {
	await Promise.allSettled(
		threads.flatMap((thread) => (thread.runId ? [requestRunCancellation(thread.runId, "APPLICATION_TRASHED")] : [])),
	);
}

/** Preserve rows, foreign keys and files; serialize with application/document writers before hiding active work. */
async function trashApplications(userId: string, ids: string[]) {
	const result = await db.transaction(async (tx) => {
		await lockUser(tx, userId);
		const rows = await tx
			.select({ id: schema.application.id })
			.from(schema.application)
			.where(and(activeApplications(userId), inArray(schema.application.id, ids)))
			.orderBy(schema.application.id)
			.for("update");
		const visible = rows.map((row) => row.id);
		const threads = await applicationThreads(tx, userId, visible);
		const moved = visible.length
			? await tx
					.update(schema.application)
					.set({ trashedAt: nextRevision, updatedAt: nextRevision })
					.where(and(activeApplications(userId), inArray(schema.application.id, visible)))
					.returning({ id: schema.application.id, trashedAt: schema.application.trashedAt })
			: [];
		if (rows.length)
			await tx
				.update(schema.careerJob)
				.set({ status: "canceled", lease: null, leaseUntil: null })
				.where(
					and(
						eq(schema.careerJob.userId, userId),
						inArray(
							schema.careerJob.scheduleId,
							tx
								.select({ id: schema.careerSchedule.id })
								.from(schema.careerSchedule)
								.where(
									and(eq(schema.careerSchedule.userId, userId), inArray(schema.careerSchedule.applicationId, visible)),
								),
						),
						inArray(schema.careerJob.status, ["queued", "running"]),
					),
				);
		return {
			items: moved.flatMap((row) => (row.trashedAt ? [{ id: row.id, trashedAt: row.trashedAt }] : [])),
			threads,
		};
	});
	await stopApplicationRuns(result.threads);
	return result.items;
}

/** Trash keeps an application for 30 days, the same rule as documents (documents/service.ts). */
const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * Applications had no expiry before this rule shipped. Anything already in Trash then counts its 30 days from this
 * date, so nothing a person parked there under the old promise disappears early. Set to the release date.
 */
const TRASH_RETENTION_FROM = Date.UTC(2026, 11, 1);

/** When an application trashed at this time is deleted permanently. */
function trashExpiresAt(trashedAt: Date) {
	return new Date(Math.max(trashedAt.getTime(), TRASH_RETENTION_FROM) + TRASH_RETENTION_MS);
}

/**
 * The user lock serializes posting checks. Lock rows in id order, then process in selection
 * order so only the first of two copies of a posting can return. The public single-item
 * methods report the exact error. In a selection, leave changed and inaccessible rows alone.
 */
async function lockedTrash(tx: DbOrTx, { userId, items }: Selection, strict: boolean) {
	await lockUser(tx, userId);
	const rows = await tx
		.select({
			id: schema.application.id,
			trashedAt: schema.application.trashedAt,
			sourceUrl: schema.application.sourceUrl,
		})
		.from(schema.application)
		.where(
			and(
				eq(schema.application.userId, userId),
				inArray(
					schema.application.id,
					items.map((item) => item.id),
				),
			),
		)
		.orderBy(schema.application.id)
		.for("update");
	const byId = new Map(rows.map((row) => [row.id, row]));
	return items.flatMap(({ id, trashedAt }) => {
		const row = byId.get(id);
		if (!row) {
			if (strict) throw new ORPCError("NOT_FOUND");
			return [];
		}
		if (row.trashedAt?.getTime() !== trashedAt.getTime()) {
			if (strict)
				throw new ORPCError("CONFLICT", { message: "This application changed in Trash. Reload before trying again." });
			return [];
		}
		byId.delete(id);
		return [row];
	});
}

const retained = (userId: string, ids: string[]) =>
	and(
		eq(schema.application.userId, userId),
		isNotNull(schema.application.trashedAt),
		inArray(schema.application.id, ids),
	);

function restore(input: Selection, strict = false) {
	return db.transaction(async (tx) => {
		const rows = await lockedTrash(tx, input, strict);
		const check = importPostingCheck(tx, input.userId);
		const ids: string[] = [];
		for (const row of rows) {
			try {
				await check(row.sourceUrl);
				ids.push(row.id);
			} catch (error) {
				if (strict || !(error instanceof ORPCError && error.code === "CONFLICT")) throw error;
			}
		}
		if (!ids.length) return 0;
		const changed = await tx
			.update(schema.application)
			.set({ trashedAt: null, updatedAt: nextRevision })
			.where(retained(input.userId, ids))
			.returning({ id: schema.application.id });
		return changed.length;
	});
}

async function purge(input: Selection, strict = false) {
	const { userId } = input;
	const { rows, threads } = await db.transaction(async (tx) => {
		const items = await lockedTrash(tx, input, strict);
		const ids = items.map((row) => row.id);
		const threads = await applicationThreads(tx, userId, ids);
		const rows = ids.length
			? await tx.delete(schema.application).where(retained(userId, ids)).returning({
					resumeFileUrl: schema.application.resumeFileUrl,
					coverLetterUrl: schema.application.coverLetterUrl,
					postingFileUrl: schema.application.postingFileUrl,
				})
			: [];
		return { rows, threads };
	});
	await stopApplicationRuns(threads);
	if (threads.length)
		await removeFiles(
			getStorageService(),
			threads.map((thread) => `uploads/${userId}/agent/${thread.id}`),
		);
	await deleteApplicationAttachments(userId, rows);
	return rows.length;
}

export const applicationTrash = {
	delete: async (input: { id: string; userId: string }) => {
		if (!(await trashApplications(input.userId, [input.id])).length) throw new ORPCError("NOT_FOUND");
	},
	bulkDelete: async (input: { userId: string; ids: string[] }) => ({
		deleted: (await trashApplications(input.userId, input.ids)).length,
	}),
	trashSelection: async ({ userId, ids }: { userId: string; ids: string[] }) => {
		const items = await trashApplications(userId, ids);
		if (!items.length) throw new ORPCError("NOT_FOUND");
		return items;
	},
	restoreSelection: (input: Selection) => restore(input),
	purgeSelection: (input: Selection) => purge(input),
	restore: async ({ userId, ...item }: TrashItem & { userId: string }) => {
		await restore({ userId, items: [item] }, true);
	},
	purge: async ({ userId, ...item }: TrashItem & { userId: string }) => {
		await purge({ userId, items: [item] }, true);
	},
	listTrash: async (input: { userId: string; limit: number; offset: number }) => {
		const scope = and(eq(schema.application.userId, input.userId), isNotNull(schema.application.trashedAt));
		const [items, [total]] = await Promise.all([
			db
				.select({
					id: schema.application.id,
					company: schema.application.company,
					role: schema.application.role,
					location: schema.application.location,
					status: schema.application.status,
					trashedAt: schema.application.trashedAt,
				})
				.from(schema.application)
				.where(scope)
				.orderBy(desc(schema.application.trashedAt), schema.application.id)
				.limit(input.limit)
				.offset(input.offset),
			db.select({ count: count() }).from(schema.application).where(scope),
		]);
		return {
			items: items.flatMap((row) =>
				row.trashedAt ? [{ ...row, trashedAt: row.trashedAt, expiresAt: trashExpiresAt(row.trashedAt) }] : [],
			),
			total: total?.count ?? 0,
		};
	},

	/** Snapshot the reviewed generations before taking any locks. A concurrent restore wins. */
	emptyTrash: async ({ userId }: { userId: string }) => {
		const rows = await db
			.select({ id: schema.application.id, trashedAt: schema.application.trashedAt })
			.from(schema.application)
			.where(and(eq(schema.application.userId, userId), isNotNull(schema.application.trashedAt)))
			.orderBy(schema.application.id);
		let deleted = 0;
		for (let i = 0; i < rows.length; i += 100) {
			const items = rows
				.slice(i, i + 100)
				.flatMap((row) => (row.trashedAt ? [{ id: row.id, trashedAt: row.trashedAt }] : []));
			deleted += await purge({ userId, items });
		}
		return { deleted };
	},
	/**
	 * Applications trashed more than 30 days ago go for good, across all accounts, a batch per scheduler tick. Rows
	 * trashed before the rule shipped count from TRASH_RETENTION_FROM.
	 */
	purgeExpiredTrash: async (limit = 50) => {
		const now = Date.now();
		if (now < TRASH_RETENTION_FROM + TRASH_RETENTION_MS) return;
		const rows = await db
			.select({
				id: schema.application.id,
				userId: schema.application.userId,
				trashedAt: schema.application.trashedAt,
			})
			.from(schema.application)
			.where(lt(schema.application.trashedAt, new Date(now - TRASH_RETENTION_MS)))
			.orderBy(asc(schema.application.trashedAt))
			.limit(limit);
		const groups = new Map<string, TrashItem[]>();
		for (const row of rows) {
			if (!row.trashedAt) continue;
			const items = groups.get(row.userId) ?? [];
			items.push({ id: row.id, trashedAt: row.trashedAt });
			groups.set(row.userId, items);
		}
		await Promise.allSettled([...groups].map(([userId, items]) => purge({ userId, items })));
	},
};
