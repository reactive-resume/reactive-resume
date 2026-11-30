import type { SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { and, isNull } from "drizzle-orm";

type Shelvable = { trashedAt: PgColumn; archivedAt: PgColumn };

/**
 * A resume or letter that is neither in Trash nor in Archive: the only kind that opens, edits, shares or shows up
 * anywhere outside the Trash and Archive pages.
 */
export const isLive = (table: Shelvable) => and(isNull(table.trashedAt), isNull(table.archivedAt)) as SQL;
