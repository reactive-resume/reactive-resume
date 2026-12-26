import type { DocumentsSearch } from "./documents-page";
import { orpc } from "@/libs/orpc/client";

export const documentPageInput = (search: DocumentsSearch, offset: number) => ({
	type: search.type,
	q: search.q.slice(0, 500),
	tags: search.tags,
	sort: search.sort,
	public: search.public ?? false,
	trashed: false,
	limit: 100,
	offset,
});

type Input = ReturnType<typeof documentPageInput>;

// Only the unfiltered first page survives a trip to the editor or Applications.
// Arbitrary searches, filters and subsequent pages leave the cache on unmount.
export const isLibraryStart = (input: Input) =>
	input.offset === 0 &&
	!input.q &&
	input.type === "all" &&
	!input.tags.length &&
	!input.public &&
	input.sort === "edited";

export const documentPageQueryOptions = (input: Input) => ({
	gcTime: isLibraryStart(input) ? 30_000 : 0,
	staleTime: 30_000,
	...orpc.documents.page.queryOptions({ input }),
});
