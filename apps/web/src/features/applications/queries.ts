import type { OfferHint } from "./next-step";
import type { AgendaApplication, Application, ApplicationSummary, DocumentApplication } from "./types";
import type { QueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import { latestOfferHints } from "@reactive-resume/schema/applications/next-step";
import { orpc } from "@/libs/orpc/client";

// A single source of truth for the lightweight applications list query so the query key stays identical
// across the board (optimistic drag), the detail panel, and the route.
const LIST_INPUT = { includeInitialDetails: 3 } as const;
const FULL_LIST_INPUT = {} as const;

export const applicationsListQueryOptions = () => orpc.applications.listSummary.queryOptions({ input: LIST_INPUT });
export const applicationsListQueryKey = () => orpc.applications.listSummary.queryKey({ input: LIST_INPUT });
export const applicationsFullListQueryOptions = () => orpc.applications.list.queryOptions({ input: FULL_LIST_INPUT });

/** Keep the navigation and page reads in one batch. Match ApplicationNavigation's choice of
 * data source, including the full board when the user has already visited Applications. */
export function prefetchDashboardNavigation(queryClient: QueryClient, source: "today" | "navigation") {
	void queryClient.prefetchQuery(orpc.documents.navigationCounts.queryOptions());
	if (queryClient.getQueryData(applicationsListQueryKey()) !== undefined) {
		void queryClient.prefetchQuery(applicationsListQueryOptions());
	} else if (source === "today") {
		void queryClient.prefetchQuery(orpc.applications.agenda.queryOptions({ input: { scope: source } }));
	} else {
		void queryClient.prefetchQuery({ ...orpc.applications.navigation.queryOptions(), gcTime: 60_000 });
	}
}

/** When coming from the board, follow its optimistic edits. Cold pickers and
 * editors can skip the timelines, workspace details and other board-only data. */
function useExistingBoard(enabled: boolean) {
	return useQuery({
		...applicationsListQueryOptions(),
		enabled: (query) => enabled && query.state.data !== undefined,
		subscribed: enabled,
	});
}

export function useApplicationChoices(enabled = true) {
	const board = useExistingBoard(enabled);
	const compact = enabled && !board.data;
	const choices = useQuery({
		...orpc.applications.choices.queryOptions(),
		enabled: compact,
		subscribed: compact,
	});
	return board.data ? board : choices;
}

export function useApplicationAgenda(scope: "today" | "career" | "offers", enabled = true) {
	const board = useExistingBoard(enabled);
	const agenda = useQuery({
		...orpc.applications.agenda.queryOptions({ input: { scope } }),
		enabled: enabled && !board.data,
		subscribed: enabled && !board.data,
	});
	if (!board.data) return agenda;
	const items: AgendaApplication[] = board.data;
	return {
		data: { total: items.length, items },
		isPending: board.isPending,
		isError: board.isError,
		refetch: board.refetch,
	};
}

/** A direct editor visit only needs the linked jobs, even when several panels use them at once. */
export function useDocumentApplications(
	applicationId: string | null | undefined,
	resumeId?: string,
): DocumentApplication[] | undefined {
	const enabled = !!(applicationId || resumeId);
	const { data: board } = useExistingBoard(enabled);
	const compact = enabled && !board;
	const { data } = useQuery({
		...orpc.applications.documentLinks.queryOptions({ input: { applicationId: applicationId ?? undefined, resumeId } }),
		enabled: compact,
		subscribed: compact,
	});
	return enabled ? (board ?? data) : undefined;
}

export const applicationDetailQueryOptions = (id: string) => orpc.applications.getById.queryOptions({ input: { id } });
export const applicationDetailQueryKey = (id: string) => applicationDetailQueryOptions(id).queryKey;

export function getInitialApplicationDetail(summary: ApplicationSummary | null | undefined) {
	const detail = summary?.initialDetail;
	// Lanes too: a move between two lanes of one stage leaves status and reason alone.
	return detail &&
		detail.status === summary.status &&
		detail.closedReason === summary.closedReason &&
		(detail.laneId ?? null) === (summary.laneId ?? null)
		? detail
		: undefined;
}

export function hydrateApplicationDetail(queryClient: QueryClient, summary: ApplicationSummary) {
	const detail = getInitialApplicationDetail(summary);
	if (!detail) return;
	const detailKey = applicationDetailQueryOptions(summary.id).queryKey;
	const existing = queryClient.getQueryData<Application>(detailKey);
	if (existing && existing.updatedAt.getTime() >= detail.updatedAt.getTime()) return;
	void queryClient.cancelQueries({ queryKey: detailKey }, { revert: false });
	// List snapshots render immediately, then refresh on the first detail open.
	queryClient.setQueryData(detailKey, detail, { updatedAt: 0 });
}

/** Every saved offer, the one query Career's Offers page shares; Next step reads reply deadlines from it. */
export const savedOffersQueryOptions = () => orpc.career.savedItems.queryOptions({ input: { kind: "offer" } });

/**
 * Each application's newest saved offer, as Next step needs it. Undefined until the offers have loaded (or when
 * they can't), so an application at Offer reads "Decide on the offer" rather than claiming no terms were saved.
 */
const hintsBySnapshot = new WeakMap<Parameters<typeof latestOfferHints>[0], ReadonlyMap<string, OfferHint>>();

export function useOfferHints(enabled: boolean): ReadonlyMap<string, OfferHint> | undefined {
	const { data } = useQuery({ ...savedOffersQueryOptions(), enabled, subscribed: enabled });
	if (!enabled || !data) return undefined;
	const cached = hintsBySnapshot.get(data);
	if (cached) return cached;
	const hints = latestOfferHints(data);
	hintsBySnapshot.set(data, hints);
	return hints;
}

/** What Next step knows of an application's offer: its hint, null when none is saved, undefined when unknown. */
export const offerHintFor = (hints: ReadonlyMap<string, OfferHint> | undefined, applicationId: string) =>
	hints ? (hints.get(applicationId) ?? null) : undefined;
