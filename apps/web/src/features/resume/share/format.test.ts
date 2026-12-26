import { describe, expect, it } from "vite-plus/test";
import { formatTimeAgo } from "./format";

describe("formatTimeAgo", () => {
	const DAY_MS = 24 * 60 * 60 * 1000;
	const now = Date.UTC(2026, 0, 1);
	const ago = (elapsedMs: number) => formatTimeAgo(new Date(now - elapsedMs), "en-US", now);

	it("keeps weeks through the 364th day instead of reporting this year before a full year", () => {
		expect(ago(363 * DAY_MS)).toBe("51 weeks ago");
		expect(ago(364 * DAY_MS)).toBe("52 weeks ago");
		expect(ago(365 * DAY_MS - 1)).toBe("52 weeks ago");
		expect(ago(365 * DAY_MS)).toBe("last year");
	});

	it("steps across every unit boundary cleanly and clamps future dates to now", () => {
		expect(ago(-5_000)).toBe("now");
		expect(ago(0)).toBe("now");
		expect(ago(59_999)).toBe("59 seconds ago");
		expect(ago(60_000)).toBe("1 minute ago");
		expect(ago(60 * 60_000)).toBe("1 hour ago");
		expect(ago(DAY_MS)).toBe("yesterday");
		expect(ago(7 * DAY_MS)).toBe("last week");
	});
});
