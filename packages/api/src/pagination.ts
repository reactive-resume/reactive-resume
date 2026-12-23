import z from "zod";

// Opt-in pagination keeps existing array responses and clients that load the full library compatible.
export const paginationShape = {
	limit: z
		.number()
		.int()
		.min(1)
		.max(100)
		.optional()
		.describe("Maximum results (1–100). Omit both pagination fields for the legacy complete list."),
	offset: z
		.number()
		.int()
		.min(0)
		.max(Number.MAX_SAFE_INTEGER)
		.optional()
		.describe("Zero-based offset. Defaults to 0; limit defaults to 20 when only offset is given."),
};

type Pagination = { limit?: number | undefined; offset?: number | undefined };

export function setPaginationHeaders(input: Pagination, total: number, headers?: Headers) {
	headers?.set("X-Total-Count", String(total));
	if (input.limit === undefined && input.offset === undefined) return;
	headers?.set("X-Limit", String(input.limit ?? 20));
	headers?.set("X-Offset", String(input.offset ?? 0));
}

/** For lists already bounded by the service, such as version history. */
export function paginate<T>(items: T[], input: Pagination, headers?: Headers): T[] {
	setPaginationHeaders(input, items.length, headers);
	if (input.limit === undefined && input.offset === undefined) return items;
	const offset = input.offset ?? 0;
	return items.slice(offset, offset + (input.limit ?? 20));
}
