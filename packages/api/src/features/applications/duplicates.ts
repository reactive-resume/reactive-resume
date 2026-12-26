import type { DbOrTx } from "@reactive-resume/db/client";
import { ORPCError } from "@orpc/client";
import { and, isNotNull } from "drizzle-orm";
import * as tables from "@reactive-resume/db/schema";
import { canonicalOpportunityUrl } from "@reactive-resume/schema/applications/posting-url";
import { activeApplications } from "./access";

const tracked = (userId: string) => and(activeApplications(userId), isNotNull(tables.application.sourceUrl));
const alreadyTracked = () =>
	new ORPCError("CONFLICT", {
		message: "This posting is already tracked. Open the existing application to update it.",
	});

export async function findTrackedPosting(
	db: DbOrTx,
	userId: string,
	sourceUrl: string | null | undefined,
	excludeId?: string,
) {
	const url = sourceUrl && canonicalOpportunityUrl(sourceUrl);
	if (!url) return null;
	// Existing rows keep original URLs; normalize both sides so old clients and saved tracking links still match.
	const rows = await db
		.select({
			id: tables.application.id,
			company: tables.application.company,
			role: tables.application.role,
			sourceUrl: tables.application.sourceUrl,
		})
		.from(tables.application)
		.where(tracked(userId));
	return (
		rows.find((row) => row.id !== excludeId && row.sourceUrl && canonicalOpportunityUrl(row.sourceUrl) === url) ?? null
	);
}

export async function assertUntrackedPosting(
	db: DbOrTx,
	userId: string,
	url: string | null | undefined,
	excludeId?: string,
) {
	if (await findTrackedPosting(db, userId, url, excludeId)) throw alreadyTracked();
}

/** Build once per owner-locked transaction. Older rows can still contain tracking parameters. */
export async function trackedPostingIds(tx: DbOrTx, userId: string) {
	const rows = await tx
		.select({ id: tables.application.id, sourceUrl: tables.application.sourceUrl })
		.from(tables.application)
		.where(tracked(userId));
	const existing = new Map<string, string>();
	for (const row of rows) {
		const url = row.sourceUrl && canonicalOpportunityUrl(row.sourceUrl);
		if (url && !existing.has(url)) existing.set(url, row.id);
	}
	return existing;
}

/** Called inside one owner-locked import. Normalize existing postings once, only if a row has a URL. */
export function importPostingCheck(tx: DbOrTx, userId: string) {
	let existing: Map<string, string> | undefined;
	const incoming = new Set<string>();
	return async (sourceUrl: string | null | undefined) => {
		const url = sourceUrl && canonicalOpportunityUrl(sourceUrl);
		if (!url) return;
		existing ??= await trackedPostingIds(tx, userId);
		if (existing.has(url)) throw alreadyTracked();
		if (incoming.has(url)) throw new ORPCError("CONFLICT", { message: "Import contains the same posting twice." });
		incoming.add(url);
	};
}
