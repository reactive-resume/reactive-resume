import { expect, it } from "vite-plus/test";
import { pendingOpportunitiesForQuery } from "./opportunity-review";

const source = (query: string) => ({ query, checkedAt: "2026-12-13T00:00:00.000Z" });

it("returns only untracked opportunities with discovery provenance for the selected query", () => {
	const rows = [
		{ id: "matching", discoverySource: source("roles in Lisbon"), trackedApplicationId: null },
		{ id: "tracked", discoverySource: source("roles in Lisbon"), trackedApplicationId: "application" },
		{ id: "other-query", discoverySource: source("roles in Porto"), trackedApplicationId: null },
		{ id: "unknown-query", discoverySource: null, trackedApplicationId: null },
	];

	expect(pendingOpportunitiesForQuery("roles in Lisbon", rows).map((row) => row.id)).toEqual(["matching"]);
	expect(pendingOpportunitiesForQuery("roles in Lisbon", rows.slice(1))).toEqual([]);
	expect(pendingOpportunitiesForQuery("roles in Lisbon", undefined)).toEqual([]);
});
