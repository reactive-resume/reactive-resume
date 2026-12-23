import { useQueries, useQueryClient } from "@tanstack/react-query";
import { orpc } from "@/libs/orpc/client";

type DocumentType = "resume" | "letter";

/**
 * The library seeds this exact list key only from a complete, unfiltered first page.
 * Preserve its timestamp. If more than 100 tags exist for a type, let PostgreSQL
 * choose the first 100 with the same collation as the library filters.
 */
export function useExistingTags(types: readonly DocumentType[], enabled = true): string[] {
	const client = useQueryClient();
	const getList = () => client.getQueryState(orpc.documents.list.queryKey({ input: { trashed: false } }));
	return useQueries({
		queries: [...new Set(types)].map((type) => ({
			...orpc.documents.tagSuggestions.queryOptions({ input: { type } }),
			enabled,
			staleTime: 30_000,
			initialData: () => {
				const list = getList();
				if (!list?.data || list.isInvalidated) return;
				const tags = new Set<string>();
				for (const document of list.data) {
					if (document.type !== type) continue;
					for (const tag of document.tags) {
						if (tag.trim()) tags.add(tag);
						if (tags.size > 100) return;
					}
				}
				return [...tags];
			},
			initialDataUpdatedAt: () => getList()?.dataUpdatedAt,
		})),
		combine: (results) => {
			const tags = results.flatMap((result) => result.data ?? []);
			return [...new Set(tags)].sort((left, right) => left.localeCompare(right));
		},
	});
}
