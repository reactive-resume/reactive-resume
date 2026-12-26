import { ORPCError } from "@orpc/client";
import { useQuery } from "@tanstack/react-query";
import { orpc } from "@/libs/orpc/client";

/** A rejected lookup needs a change of account or input. Keep normal retries for
 * connection problems, server failures, timeouts and rate limits. */
function retryProviderRead(failures: number, error: unknown) {
	if (failures >= 3 || (error instanceof DOMException && error.name === "AbortError")) return false;
	if (!(error instanceof ORPCError)) return true;
	return error.status >= 500 || error.status === 408 || error.status === 425 || error.status === 429;
}

export function useAiProviders(enabled = true) {
	return useQuery({ retry: retryProviderRead, ...orpc.aiProviders.list.queryOptions(), enabled, subscribed: enabled });
}
