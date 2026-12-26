// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { useRoleReview } from "./opportunity-review";

vi.mock("@/libs/orpc/client", () => ({
	orpc: { career: { pendingOpportunities: { queryOptions: () => ({}) } } },
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({
		data: [
			{ id: "first", firstSeenAt: "2026-10-01", discoverySource: { query: "Lisbon" }, trackedApplicationId: null },
			{ id: "latest", firstSeenAt: "2026-10-02", discoverySource: null, trackedApplicationId: null },
		],
	}),
}));

it("moves focus to matching roles on every request and restores the full list in newest-first order", () => {
	const { result } = renderHook(() => useRoleReview(true));
	const target = document.createElement("section");
	target.tabIndex = -1;
	target.scrollIntoView = vi.fn();
	document.body.append(target);
	result.current.target.current = target;
	try {
		act(() => result.current.show("Lisbon"));
		expect(document.activeElement).toBe(target);
		expect(result.current.roles.map((row) => row.id)).toEqual(["first"]);
		act(() => result.current.show("Lisbon"));
		expect(target.scrollIntoView).toHaveBeenCalledTimes(2);
		act(() => result.current.setHidden(["first"]));
		expect(result.current.queries.has("Lisbon")).toBe(false);
		expect(result.current.roles).toEqual([]);
		act(() => result.current.setHidden([]));
		expect(result.current.queries.has("Lisbon")).toBe(true);
		act(() => result.current.show(null));
		expect(result.current.roles.map((row) => row.id)).toEqual(["latest", "first"]);
	} finally {
		target.remove();
	}
});
