import type { QueryClient } from "@tanstack/react-query";
import { orpc } from "@/libs/orpc/client";

type Search = { type: "resume" | "letter" | "all"; q: string; limit: number; offset: number };

/** A complete library is already sorted by edit time. Match the fields in documents/listing.ts,
 * keeping the original age. Never turn a partial page or an invalidated list into search results. */
export function initialDocumentSearch(client: QueryClient, { type, q, limit, offset }: Search) {
	const key = orpc.documents.list.queryKey({ input: { trashed: false } });
	return {
		initialData: () => {
			const list = client.getQueryState(key);
			if (!list?.data || list.status !== "success" || list.isInvalidated || list.fetchStatus !== "idle") return;
			if (list.data.length > 100 || Date.now() - list.dataUpdatedAt >= 30_000) return;
			const text = q.trim().toLowerCase();
			return list.data
				.filter((document) => {
					if (type !== "all" && document.type !== type) return false;
					if (!text) return true;
					const { name, tags, application } = document;
					return [name, ...tags, application?.company, application?.role].some((field) =>
						field?.toLowerCase().includes(text),
					);
				})
				.slice(offset, offset + limit);
		},
		initialDataUpdatedAt: () => client.getQueryState(key)?.dataUpdatedAt,
	};
}
