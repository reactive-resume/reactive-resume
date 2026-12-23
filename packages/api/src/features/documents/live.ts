import type { SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { and, eq, inArray, isNull } from "drizzle-orm";

type Shelvable = { trashedAt: PgColumn; archivedAt: PgColumn };

/**
 * A resume or letter that is neither in Trash nor in Archive: the only kind that opens, edits, shares or shows up
 * anywhere outside the Trash and Archive pages.
 */
export const isLive = (table: Shelvable) => and(isNull(table.trashedAt), isNull(table.archivedAt)) as SQL;

/** Owners can read trashed documents for their thumbnails. Archive stays hidden until a document is unarchived. */
export const readableByOwner = (
	table: Shelvable & { id: PgColumn; userId: PgColumn },
	userId: string,
	ids: string | string[],
) =>
	and(
		Array.isArray(ids) ? inArray(table.id, ids) : eq(table.id, ids),
		eq(table.userId, userId),
		isNull(table.archivedAt),
	);
