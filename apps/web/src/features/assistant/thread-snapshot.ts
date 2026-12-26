import type { QueryClient } from "@tanstack/react-query";
import { orpc } from "@/libs/orpc/client";

/**
 * The fresh thread read already includes both edit receipts and history. The live
 * transcript belongs to the chat, so later revision checks still get their own keys.
 * Only seed from the actual response that supplied the opening messages.
 */
export function threadSnapshotOptions(
	client: QueryClient,
	id: string,
	messages: readonly unknown[],
	canSeed: (fetchedAt: number) => boolean,
) {
	const options = orpc.agent.threads.get.queryOptions({ input: { id } });
	const opening = () => {
		const state = client.getQueryState(options.queryKey);
		if (
			state?.status === "success" &&
			!state.isInvalidated &&
			state.data?.messages === messages &&
			canSeed(state.dataUpdatedAt)
		)
			return state;
	};
	return {
		...options,
		gcTime: 0,
		initialData: () => opening()?.data,
		initialDataUpdatedAt: () => opening()?.dataUpdatedAt,
	};
}
