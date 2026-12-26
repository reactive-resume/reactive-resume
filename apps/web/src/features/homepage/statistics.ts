import { useQuery } from "@tanstack/react-query";
import z from "zod";
import { orpc } from "@/libs/orpc/client";

// The HTML can reuse the service's public counters. Preserve their original age
// so an old HTML response still refreshes them on the normal six-hour schedule.
const staleTime = 6 * 60 * 60 * 1000;
function readStatistics() {
	if (typeof document === "undefined") return;
	const value = document.head.querySelector<HTMLMetaElement>('meta[name="rr-statistics"]')?.content;
	if (!value) return;
	try {
		const count = z.number().int().nonnegative();
		const data = z.object({ users: count, resumes: count, stars: count, cachedAt: count }).parse(JSON.parse(value));
		const { stars, ...totals } = data;
		return { stars, totals };
	} catch {
		return;
	}
}

const initial = readStatistics();

export function useStarCount() {
	return useQuery({
		...orpc.statistics.github.getStarCount.queryOptions(),
		staleTime,
		...(initial && { initialData: initial.stars, initialDataUpdatedAt: initial.totals.cachedAt }),
	});
}

export function useTotals() {
	return useQuery({
		...orpc.statistics.getTotals.queryOptions(),
		staleTime,
		...(initial && { initialData: initial.totals, initialDataUpdatedAt: initial.totals.cachedAt }),
	});
}
