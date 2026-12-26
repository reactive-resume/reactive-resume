import { useQuery } from "@tanstack/react-query";
import { orpc } from "@/libs/orpc/client";

/** Share a single summary across Career and its sheets. Discard the selected IDs on exit so edits in Knowledge take effect on return. */
export function useKnowledgeSummary(applicationId: string | null = null) {
	const options = orpc.career.knowledgeSummary.queryOptions(applicationId ? { input: { applicationId } } : {});
	return useQuery({ ...options, gcTime: 0 });
}

/** Record what goes with the next message without loading the text of every source. */
export function useConversationSources(applicationId: string | null) {
	const { data, isPending, isError, dataUpdatedAt, refetch } = useKnowledgeSummary(applicationId);
	return {
		active: data?.active ?? [],
		stories: data?.stories ?? [],
		kept: data?.factCount ?? 0,
		storyCount: data?.storyCount,
		hasEditableResume: isPending ? false : data?.hasEditableResume,
		updatedAt: dataUpdatedAt,
		isPending,
		isError,
		retry: () => void refetch(),
	};
}
