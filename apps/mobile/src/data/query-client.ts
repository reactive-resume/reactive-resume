import { QueryClient, dehydrate, hydrate, type DehydratedState, type QueryKey } from "@tanstack/react-query";
import { encode, decode } from "./codec";
import Storage from "@/data/storage";

// Apply the same policy to hydration so old snapshots cannot restore drafts in render keys,
// feedback tokens, other people's public pages or a full copy of the library per search.
// Settings have a dedicated, synchronously persisted record. A delayed snapshot could otherwise undo a recent change.
const transient = new Set([
	"document-page",
	"version-preview",
	"documentHero",
	"feedbackView",
	"publicResume",
	"settings",
]);
function accountQuery(scope: string, key: QueryKey) {
	const [owner, resource, input] = key;
	if (owner !== scope || typeof resource !== "string" || transient.has(resource)) return false;
	return !(resource === "documents" && input && typeof input === "object" && "q" in input && input.q);
}

/** One owner per account. Destroy the owner on identity changes, never reuse another account's cache. */
export function createAccountQueryClient(scope: string, isActive: () => boolean = () => true) {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { staleTime: 30_000, retry: 1 },
			mutations: { retry: false },
			dehydrate: {
				serializeData: encode,
				shouldDehydrateMutation: () => false,
				shouldDehydrateQuery: (query) =>
					query.state.status === "success" && query.meta?.persist !== false && accountQuery(scope, query.queryKey),
			},
			hydrate: { deserializeData: decode },
		},
	});
	const key = `query:${scope}`;
	try {
		const cached = Storage.getItemSync(key);
		if (cached) {
			const state = JSON.parse(cached) as DehydratedState;
			const queries = state.queries.filter(
				(query) => query.meta?.persist !== false && accountQuery(scope, query.queryKey),
			);
			hydrate(queryClient, { queries, mutations: [] });
		}
	} catch {
		Storage.removeItemSync(key);
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	const stop = queryClient.getQueryCache().subscribe((event) => {
		// Mounts, renders, fetch starts and observer changes do not change the offline snapshot.
		if (event.type !== "removed" && event.type !== "updated" && event.type !== "added") return;
		const { query } = event;
		if (query.meta?.persist === false || !accountQuery(scope, query.queryKey)) return;
		if (event.type === "updated") {
			const { type } = event.action;
			if (type !== "success" && type !== "setState" && type !== "invalidate" && type !== "error") return;
		} else if (query.state.status !== "success") return;
		if (timer !== undefined) return;
		timer = setTimeout(() => {
			timer = undefined;
			if (!isActive()) return;
			try {
				Storage.setItemSync(key, JSON.stringify(dehydrate(queryClient)));
			} catch {
				// This cache is replaceable. A full disk must not crash the app or interrupt the separate draft queue.
			}
		}, 250);
	});
	return {
		queryClient,
		dispose() {
			stop();
			clearTimeout(timer);
			void queryClient.cancelQueries();
			queryClient.clear();
		},
	};
}
export function clearQueryCache(scope: string) {
	Storage.removeItemSync(`query:${scope}`);
}
