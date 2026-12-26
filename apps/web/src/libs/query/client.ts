import type { QueryKey } from "@tanstack/react-query";
import { StandardRPCJsonSerializer } from "@orpc/client/standard";
import { matchQuery, MutationCache, QueryClient } from "@tanstack/react-query";

const serializer = new StandardRPCJsonSerializer();

/** Queries known to be unaffected or already refreshed by the mutation keep their cached data. */
export const invalidateMutationQueries = (queryClient: QueryClient, ...retained: QueryKey[]) =>
	queryClient.invalidateQueries({
		predicate: (query) => {
			const key = query.queryKey[0];
			return key !== "auth" && key !== "flags" && !retained.some((queryKey) => matchQuery({ queryKey }, query));
		},
	});

export const getQueryClient = () => {
	const queryClient = new QueryClient({
		defaultOptions: {
			// Each save retains its input, response and rollback state. Only queries
			// are reused across screens. Keep pending writes and the observed result.
			mutations: { gcTime: 10_000 },
			queries: {
				gcTime: 5 * 60 * 1000, // 5 minutes
				staleTime: 60 * 1000, // 1 minute
				queryKeyHashFn(queryKey) {
					const [json, meta] = serializer.serialize(queryKey);
					return JSON.stringify({ json, meta });
				},
			},
		},
		mutationCache: new MutationCache({
			onSettled: (_1, _2, _3, _4, _5, context) => {
				if (context?.meta?.noInvalidate) return;
				void invalidateMutationQueries(queryClient);
			},
		}),
	});

	return queryClient;
};
