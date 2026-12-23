import { useQuery } from "@tanstack/react-query";
import { careerStoryFilter } from "@reactive-resume/schema/career-practice";
import { orpc } from "@/libs/orpc/client";

// Share invalidation with the public full-fact queries, but don't put a reduced row in their caches.
export const factListOptions = () =>
	orpc.career.factList.queryOptions({ queryKey: [...orpc.career.facts.key(), "list"] });

export function useCoachFacts(enabled = true) {
	// Reuse the Facts list if present. Stories and Coach only need the last correction time,
	// without source quotes, usage counts or the earlier versions of each fact.
	const full = useQuery({
		...factListOptions(),
		enabled: (query) => enabled && query.state.data !== undefined,
		subscribed: enabled,
	});
	const compact = enabled && !full.data;
	const projected = useQuery({
		...orpc.career.coachFacts.queryOptions(),
		queryKey: [...orpc.career.facts.key(), "coach"],
		enabled: compact,
		subscribed: compact,
	});
	return full.data ? full : projected;
}

/** Link targets only. A loaded Stories screen already has everything needed. */
export function useStoryReferences(applicationId: string | null, enabled = true) {
	const input = { applicationId };
	const full = useQuery({
		...orpc.career.stories.queryOptions({ input }),
		enabled: (query) => enabled && query.state.data !== undefined,
		subscribed: enabled,
	});
	const compact = enabled && !full.data;
	const projected = useQuery({
		...orpc.career.storyReferences.queryOptions({ input }),
		queryKey: [...orpc.career.stories.key(), "references", input],
		enabled: compact,
		subscribed: compact,
	});
	return full.data ? full : projected;
}

export function useCoachStories(applicationId: string | null, enabled = true) {
	return useQuery({
		...orpc.career.stories.queryOptions({ input: { applicationId } }),
		enabled,
		subscribed: enabled,
	});
}

/** The complete source lists are used by story editors, review cards and practice. */
export function useCoachKnowledge(applicationId: string | null, enabled = true) {
	const facts = useCoachFacts(enabled);
	const stories = useCoachStories(applicationId, enabled);
	// The query results are new objects each render; their refetch functions are not, so `retry` (and this whole
	// object) stays the same while a reply streams.
	const { refetch: refetchFacts } = facts;
	const { refetch: refetchStories } = stories;
	const all = enabled ? (facts.data ?? []) : [];
	const allStories = enabled ? (stories.data ?? []) : [];
	// Same order and filters as the server's career context, so the recorded ids are what was sent.
	const active = all.filter(
		(fact) => fact.status === "active" && (fact.applicationId === null || fact.applicationId === applicationId),
	);
	const usable = allStories.filter(careerStoryFilter(active, applicationId));
	// The count people read everywhere (Career, Coach, Knowledge): every fact kept, switched off or not.
	const kept = all.filter((fact) => fact.status !== "forgotten").length;
	return {
		loaded: facts.isSuccess && stories.isSuccess,
		/** Changes whenever Knowledge is read again, so what depends on it can be read again too. */
		updatedAt: facts.dataUpdatedAt,
		isPending: facts.isPending || stories.isPending,
		isError: facts.isError || stories.isError,
		retry: () => {
			void refetchFacts();
			void refetchStories();
		},
		all,
		active,
		kept,
		storyCount: stories.data?.length,
		stories: usable,
		allStories,
	};
}
export type Knowledge = ReturnType<typeof useCoachKnowledge>;
