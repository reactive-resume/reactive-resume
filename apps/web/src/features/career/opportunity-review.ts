import type { RouterOutput } from "@/libs/orpc/client";

type Opportunity = RouterOutput["career"]["opportunities"][number];
type DiscoveryResult = Pick<Opportunity, "discoverySource" | "trackedApplicationId">;

export function pendingOpportunitiesForQuery<T extends DiscoveryResult>(
	query: string,
	rows: readonly T[] | undefined,
): T[] {
	return rows?.filter((row) => row.discoverySource?.query === query && !row.trackedApplicationId) ?? [];
}
