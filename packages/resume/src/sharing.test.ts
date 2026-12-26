import { describe, expect, it } from "vite-plus/test";
import { formatTimeSince, shortLinkOpens } from "./sharing";

describe("shortLinkOpens", () => {
	it("uses the resume's own published state when it is primary, independent of the list", () => {
		for (const listState of ["pending", "error", "ready", "offline"] as const)
			expect(shortLinkOpens({ isPrimary: true, isPublic: true, listState, otherPrimaryIsPublic: undefined })).toBe(
				true,
			);
		expect(shortLinkOpens({ isPrimary: true, isPublic: false, listState: "ready", otherPrimaryIsPublic: true })).toBe(
			false,
		);
	});

	it("offers another primary's short link only after a successful list lookup", () => {
		expect(shortLinkOpens({ isPrimary: false, isPublic: false, listState: "ready", otherPrimaryIsPublic: true })).toBe(
			true,
		);
		expect(shortLinkOpens({ isPrimary: false, isPublic: false, listState: "ready", otherPrimaryIsPublic: false })).toBe(
			false,
		);
		expect(
			shortLinkOpens({ isPrimary: false, isPublic: false, listState: "ready", otherPrimaryIsPublic: undefined }),
		).toBe(false);
	});

	it("never uses cached other-primary data while the lookup is pending, failed or offline", () => {
		for (const listState of ["pending", "error", "offline"] as const)
			expect(shortLinkOpens({ isPrimary: false, isPublic: false, listState, otherPrimaryIsPublic: true })).toBe(false);
	});
});

describe("formatTimeSince", () => {
	const DAY_MS = 24 * 60 * 60 * 1000;
	const now = Date.UTC(2026, 0, 1);
	const since = (elapsedMs: number) => formatTimeSince(new Date(now - elapsedMs), "en-US", now);

	it("keeps weeks through the 364th day instead of emitting 0y before a full year", () => {
		expect(since(363 * DAY_MS)).toBe("51w");
		expect(since(364 * DAY_MS)).toBe("52w");
		expect(since(365 * DAY_MS - 1)).toBe("52w");
		expect(since(365 * DAY_MS)).toBe("1y");
	});

	it("steps across every unit boundary cleanly and clamps future dates to 0m", () => {
		expect(since(-60_000)).toBe("0m");
		expect(since(0)).toBe("0m");
		expect(since(59 * 60_000 + 59_999)).toBe("59m");
		expect(since(60 * 60_000)).toBe("1h");
		expect(since(24 * 60 * 60_000 - 1)).toBe("23h");
		expect(since(DAY_MS)).toBe("1d");
		expect(since(7 * DAY_MS - 1)).toBe("6d");
		expect(since(7 * DAY_MS)).toBe("1w");
	});
});
