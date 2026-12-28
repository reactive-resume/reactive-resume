import { wallTimeChoices } from "./clock";
test("repeated Berlin hour requires an explicit first/second instant and skipped hour has no choice", () => {
	const choices = wallTimeChoices("2026-10-25", "02:30", "Europe/Berlin");
	expect(choices.map((choice) => choice.instant.toISOString())).toEqual([
		"2026-10-25T00:30:00.000Z",
		"2026-10-25T01:30:00.000Z",
	]);
	expect(choices.map((choice) => choice.label)).toEqual(["02:30 CEST, UTC+02 (first)", "02:30 CET, UTC+01 (second)"]);
	expect(wallTimeChoices("2026-03-29", "02:30", "Europe/Berlin")).toEqual([]);
});

test("half-hour daylight changes, quarter-hour offsets and skipped dates round-trip", () => {
	const repeated = wallTimeChoices("2026-04-05", "01:45", "Australia/Lord_Howe");
	expect(repeated.map(({ instant }) => instant.toISOString())).toEqual([
		"2026-04-04T14:45:00.000Z",
		"2026-04-04T15:15:00.000Z",
	]);
	expect(repeated[1]?.label).toContain("UTC+10:30");
	expect(wallTimeChoices("2026-10-04", "02:15", "Australia/Lord_Howe")).toEqual([]);
	expect(wallTimeChoices("2026-02-01", "00:00", "Asia/Kathmandu")[0]?.instant.toISOString()).toBe(
		"2026-01-31T18:15:00.000Z",
	);
	expect(wallTimeChoices("2011-12-30", "12:00", "Pacific/Apia")).toEqual([]);
	expect(wallTimeChoices("2026-02-29", "09:00", "UTC")).toEqual([]);
});
