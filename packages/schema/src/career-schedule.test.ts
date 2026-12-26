import { describe, expect, it } from "vite-plus/test";
import { firstFutureLead, pendingOpportunities } from "./career-schedule";

const interview = new Date("2026-10-31T08:00:00.000Z");

describe("firstFutureLead", () => {
	it("picks the first lead still ahead, not the default 24 hours", () => {
		// 12 hours before the interview: only the 2-hour and morning leads remain.
		const now = new Date("2026-10-30T20:00:00.000Z");
		const chosen = firstFutureLead(interview, "UTC", now);
		expect(chosen?.lead).toBe("2h");
		expect(chosen?.runAt.toISOString()).toBe("2026-10-31T06:00:00.000Z");
	});

	it("returns null when every lead has passed instead of scheduling an immediate paid run", () => {
		expect(firstFutureLead(interview, "UTC", new Date("2026-10-31T07:59:00.000Z"))).toBeNull();
	});
});

describe("pendingOpportunities", () => {
	const lisbon = { id: "lisbon", discoverySource: { query: "Design in Lisbon" }, trackedApplicationId: null };
	const porto = { ...lisbon, id: "porto", discoverySource: { query: "Design in Porto" } };
	const older = { ...lisbon, id: "older", discoverySource: null };
	const saved = { ...lisbon, id: "saved", trackedApplicationId: "application" };
	const rows = [lisbon, porto, older, saved];

	it("filters by exact search while keeping other pending searches actionable", () => {
		const { roles, queries } = pendingOpportunities(rows, "Design in Lisbon");
		expect(roles).toEqual([lisbon]);
		expect(queries).toEqual(new Set(["Design in Lisbon", "Design in Porto"]));
		expect(pendingOpportunities(rows, "Design").roles).toEqual([]);
		expect(pendingOpportunities(rows, null).roles).toEqual([lisbon, porto, older]);
	});

	it("removes a notice action as soon as its last pending role is dismissed and restores it on undo", () => {
		const hidden = new Set([lisbon.id]);
		const result = pendingOpportunities(rows, "Design in Lisbon", hidden);
		expect(result.roles).toEqual([]);
		expect(result.queries.has("Design in Lisbon")).toBe(false);
		expect(pendingOpportunities(rows, null, hidden).roles).toEqual([porto, older]);
		hidden.clear();
		expect(pendingOpportunities(rows, null, hidden).queries.has("Design in Lisbon")).toBe(true);
	});

	it("offers no actions while loading or when only older and tracked roles remain", () => {
		expect(pendingOpportunities(undefined, null).queries.size).toBe(0);
		expect(pendingOpportunities([older, saved], null).queries.size).toBe(0);
	});
});
