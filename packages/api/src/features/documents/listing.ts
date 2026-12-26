import type { DocumentFilters, DocumentSummary } from "../../dto/documents";
import type { DbOrTx } from "@reactive-resume/db/client";
import type { SQLWrapper } from "drizzle-orm";
import { and, arrayContains, asc, desc, eq, gte, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import { application, coverLetter, resume } from "@reactive-resume/db/schema";
import { coverLetterRecipientText } from "../cover-letters/html";
import { isLive } from "./live";

type ListInput = DocumentFilters & { userId: string; limit?: number | undefined; offset?: number | undefined };

// One projection and predicate for both kinds, counts and pages. Never select resume data or letter content.
function library(database: DbOrTx, input: Pick<ListInput, "userId" | "trashed" | "archived">) {
	// PostgreSQL current_timestamp stays fixed throughout the repeatable-read transaction.
	const cutoff = sql`current_timestamp - interval '30 days'`;
	// Trash, Archive or the library. Trashing clears Archive, so the three never overlap.
	const shelf = (table: typeof resume | typeof coverLetter) =>
		input.trashed
			? gte(table.trashedAt, cutoff)
			: input.archived
				? and(isNull(table.trashedAt), isNotNull(table.archivedAt))
				: isLive(table);
	const resumes = database
		.select({
			type: sql<"resume" | "letter">`'resume'`.as("type"),
			id: resume.id,
			name: resume.name,
			tags: resume.tags,
			isLocked: resume.isLocked,
			isPublic: resume.isPublic,
			// Whether the link asks for a password; the hash itself never leaves the database.
			hasPassword: sql<boolean>`${resume.password} is not null`.as("has_password"),
			slug: sql<string | null>`${resume.slug}`.as("slug"),
			trashedAt: resume.trashedAt,
			archivedAt: resume.archivedAt,
			createdAt: resume.createdAt,
			updatedAt: resume.updatedAt,
			// The migration backfills existing documents from updated_at; coalesce only covers a row that slipped in null.
			editedAt: sql<Date>`coalesce(${resume.editedAt}, ${resume.updatedAt})`.mapWith(resume.updatedAt).as("edited_at"),
			recipient: sql<string | null>`null::text`.as("recipient"),
			legacyRecipient: sql<string | null>`null::text`.as("legacy_recipient"),
			applicationId: sql<string | null>`${application.id}`.as("application_id"),
			company: application.company,
			role: application.role,
			status: application.status,
		})
		.from(resume)
		.leftJoin(
			application,
			and(
				eq(resume.applicationId, application.id),
				and(eq(application.userId, input.userId), isNull(application.trashedAt)),
			),
		)
		.where(and(eq(resume.userId, input.userId), shelf(resume)));
	const letters = database
		.select({
			type: sql<"resume" | "letter">`'letter'`.as("type"),
			id: coverLetter.id,
			name: coverLetter.name,
			tags: coverLetter.tags,
			isLocked: coverLetter.isLocked,
			isPublic: sql<boolean>`false`.as("is_public"),
			hasPassword: sql<boolean>`false`.as("has_password"),
			slug: sql<string | null>`null`.as("slug"),
			trashedAt: coverLetter.trashedAt,
			archivedAt: coverLetter.archivedAt,
			createdAt: coverLetter.createdAt,
			updatedAt: coverLetter.updatedAt,
			editedAt: sql<Date>`coalesce(${coverLetter.editedAt}, ${coverLetter.updatedAt})`
				.mapWith(coverLetter.updatedAt)
				.as("edited_at"),
			recipient: sql<
				string | null
			>`coalesce(nullif(${coverLetter.recipientCompany}, ''), nullif(${coverLetter.recipientName}, ''))`.as(
				"recipient",
			),
			legacyRecipient: sql<
				string | null
			>`case when ${coverLetter.layout} = 'freeform' then ${coverLetter.recipient} else null end`.as(
				"legacy_recipient",
			),
			applicationId: sql<string | null>`${application.id}`.as("application_id"),
			company: application.company,
			role: application.role,
			status: application.status,
		})
		.from(coverLetter)
		.leftJoin(
			application,
			and(
				eq(coverLetter.sourceApplicationId, application.id),
				and(eq(application.userId, input.userId), isNull(application.trashedAt)),
			),
		)
		.where(and(eq(coverLetter.userId, input.userId), shelf(coverLetter)));
	return resumes.unionAll(letters).as("documents");
}

function predicate(rows: ReturnType<typeof library>, input: ListInput, includeType = true) {
	const q = input.q.trim();
	// strpos treats %, _ and backslashes literally, matching the existing substring search.
	const contains = (value: SQLWrapper) => sql`strpos(lower(${value}), lower(${q})) > 0`;
	return and(
		includeType && input.type !== "all" ? eq(rows.type, input.type) : undefined,
		input.public ? eq(rows.isPublic, true) : undefined,
		input.tags.length ? arrayContains(rows.tags, input.tags) : undefined,
		q
			? or(
					contains(rows.name),
					contains(rows.company),
					contains(rows.role),
					sql`exists (select 1 from unnest(${rows.tags}) tag where strpos(lower(tag), lower(${q})) > 0)`,
				)
			: undefined,
	);
}

/** Job and career pickers share the live library's ordering and ownership checks.
 * Project only the fields used by those controls. In particular, legacy letter
 * bodies never need to leave PostgreSQL for recipient extraction. */
export async function listDocumentChoices(userId: string) {
	const rows = library(db, { userId, trashed: false, archived: false });
	const choices = await db
		.select({
			type: rows.type,
			id: rows.id,
			name: rows.name,
			isLocked: rows.isLocked,
			updatedAt: rows.updatedAt,
			editedAt: rows.editedAt,
			trashedAt: rows.trashedAt,
			applicationId: rows.applicationId,
			company: rows.company,
		})
		.from(rows)
		.orderBy(desc(rows.editedAt), asc(rows.type), asc(rows.id));
	return choices.map(({ applicationId, company, ...row }) => ({
		...row,
		application: applicationId ? { id: applicationId, company: company ?? "" } : null,
	}));
}

async function readItems(database: DbOrTx, input: ListInput) {
	const rows = library(database, input);
	const where = predicate(rows, input);
	const order =
		input.sort === "name"
			? asc(sql`lower(${rows.name})`)
			: input.sort === "archived"
				? sql`${rows.archivedAt} desc nulls last`
				: desc(input.sort === "created" ? rows.createdAt : rows.editedAt);
	const query = database.select().from(rows).where(where).orderBy(order, asc(rows.type), asc(rows.id)).$dynamic();
	const paginated = input.limit !== undefined || input.offset !== undefined;
	const items = await (paginated ? query.limit(input.limit ?? 20).offset(input.offset ?? 0) : query);
	return items.map(({ applicationId, company, role, status, legacyRecipient, ...row }): DocumentSummary => ({
		...row,
		recipient: row.recipient ?? (coverLetterRecipientText(legacyRecipient ?? "") || null),
		application: applicationId
			? { id: applicationId, company: company ?? "", role: role ?? "", status: status ?? "saved" }
			: null,
	}));
}

async function readDocuments(database: DbOrTx, input: ListInput) {
	const items = await readItems(database, input);
	const offset = input.offset ?? 0;
	// A short page gives the exact total unless we landed beyond the last row.
	if (input.limit === undefined && input.offset === undefined) return { items, total: items.length };
	if (items.length < (input.limit ?? 20) && (offset === 0 || items.length > 0))
		return { items, total: offset + items.length };
	const rows = library(database, input);
	const [result] = await database
		.select({ total: sql<number>`count(*)::int` })
		.from(rows)
		.where(predicate(rows, input));
	return { items, total: result?.total ?? items.length };
}

async function readTags(database: DbOrTx, rows: ReturnType<typeof library>, type: ListInput["type"], q: string) {
	// Tag discovery follows search and the type tab, not the current page or tag selection: on Letters, a tag only
	// resumes carry would filter to nothing.
	const ofType = type !== "all" ? eq(rows.type, type) : undefined;
	const tagRows = database
		.select({ tag: sql<string>`unnest(${rows.tags})`.as("tag") })
		.from(rows)
		.where(ofType)
		.as("document_tags");
	const tags = await database
		.selectDistinct({ tag: tagRows.tag })
		.from(tagRows)
		.where(
			and(
				sql`btrim(${tagRows.tag}) <> ''`,
				q.trim() ? sql`strpos(lower(${tagRows.tag}), lower(${q.trim()})) > 0` : undefined,
			),
		)
		.orderBy(sql`tag`)
		.limit(100);
	return tags.map((row) => row.tag);
}

/** The editor and creation dialogs have no need for document rows or filtered counts. */
export function listTagSuggestions(userId: string, type: DocumentSummary["type"]) {
	return readTags(db, library(db, { userId, trashed: false, archived: false }), type, "");
}

async function documentFacets(database: DbOrTx, input: ListInput) {
	const rows = library(database, input);
	// The type tabs count all matches. Public availability ignores the search, tags and public
	// toggle, so apply those filters only to the counts and inspect the same groups for visibility.
	const matches = predicate(rows, input, false);
	const counts = await database
		.select({
			type: rows.type,
			total: matches ? sql<number>`count(*) filter (where ${matches})::int` : sql<number>`count(*)::int`,
			hasPublic: sql<boolean>`bool_or(${rows.isPublic})`,
		})
		.from(rows)
		.groupBy(rows.type);
	const tags = await readTags(database, rows, input.type, input.q);
	return {
		counts: {
			resume: counts.find((row) => row.type === "resume")?.total ?? 0,
			letter: counts.find((row) => row.type === "letter")?.total ?? 0,
		},
		tags: [...new Set([...input.tags, ...tags])],
		hasPublic: counts.some((row) => row.hasPublic && (input.type === "all" || input.type === row.type)),
	};
}

// Rows and filtered totals describe one database snapshot, including while another device edits the library.
export function listDocuments(input: ListInput) {
	return db.transaction((tx) => readDocuments(tx, input), {
		isolationLevel: "repeatable read",
		accessMode: "read only",
	});
}

export function listDocumentPage(input: ListInput) {
	return db.transaction(
		async (tx) => {
			const items = await readItems(tx, input);
			const facets = await documentFacets(tx, input);
			const { counts } = facets;
			const total = input.type === "all" ? counts.resume + counts.letter : counts[input.type];
			return { items, total, ...facets };
		},
		{ isolationLevel: "repeatable read", accessMode: "read only" },
	);
}
