import type { DbOrTx } from "@reactive-resume/db/client";
import { db } from "@reactive-resume/db/client";

export type DocumentRead = { userId: string; id: string; batch?: object | undefined };

type Pending<T> = { ids: Set<string>; result: Promise<Map<string, T>> };

/**
 * oRPC dispatches the grid's reads together. Collect only calls waiting on the same HTTP
 * envelope, owner and table. Forget the group before starting SQL, so a later read (including
 * one after a write) cannot reuse its snapshot. Transactions always use their own reader.
 */
export function createDocumentRead<T extends { id: string }>(
	select: (reader: DbOrTx, userId: string, ids: string | string[]) => Promise<T[]>,
) {
	const requests = new WeakMap<object, Map<string, Pending<T>>>();
	return async ({ id, userId, batch }: DocumentRead, reader: DbOrTx = db) => {
		if (!batch || reader !== db) return (await select(reader, userId, id))[0];
		const groups = requests.get(batch) ?? new Map<string, Pending<T>>();
		requests.set(batch, groups);
		let group = groups.get(userId);
		if (!group) {
			const ids = new Set<string>();
			const result = Promise.resolve().then(async () => {
				groups.delete(userId);
				const rows = await select(reader, userId, [...ids]);
				return new Map(rows.map((row) => [row.id, row]));
			});
			group = { ids, result };
			groups.set(userId, group);
		}
		group.ids.add(id);
		return (await group.result).get(id);
	};
}
