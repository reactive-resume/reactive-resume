import { useQuery, useQueryClient } from "@tanstack/react-query";
import { orpc } from "@/libs/orpc/client";

type Reference = { id: string; text: string };
const indexReferences = (rows: Reference[]) => new Map(rows.map((row) => [row.id, row]));

/** Fetch the labels for one screen together. Very large saved libraries use a single scoped projection. */
export function useFactReferences(applicationId: string, ids: string[]) {
	const client = useQueryClient();
	const requested = new Set(ids);
	const input = { applicationId, ids: requested.size <= 300 ? [...requested].sort() : undefined };
	const full = orpc.career.facts.queryKey({ input: { applicationId } });
	const { data } = useQuery({
		...orpc.career.factReferences.queryOptions({ input }),
		// A correction or deletion invalidates projections along with the full fact list.
		queryKey: [...orpc.career.facts.key({ input: { applicationId } }), "references", input.ids],
		enabled: requested.size > 0,
		subscribed: requested.size > 0,
		initialData: () => {
			const list = client.getQueryState(full);
			if (!list?.data || list.status !== "success" || list.isInvalidated || list.fetchStatus !== "idle") return;
			if (!requested.size || Date.now() - list.dataUpdatedAt >= 60_000) return;
			return list.data.filter(({ id }) => !input.ids || requested.has(id)).map(({ id, text }) => ({ id, text }));
		},
		initialDataUpdatedAt: () => client.getQueryState(full)?.dataUpdatedAt,
		select: indexReferences,
	});
	return data;
}
