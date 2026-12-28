jest.mock("@lingui/core", () => ({
	i18n: {
		locale: "en-GB",
		_: (d: { id: string; message?: string; values?: Record<string, unknown> }) =>
			(d.message ?? d.id).replace(/\{(\w+)\}/g, (_, key: string) => String(d.values?.[key] ?? "")),
	},
}));
import {
	addMonths,
	isCalendarDay,
	isoDay,
	agendaItems,
	groupByStage,
	nextInterview,
	type ApplicationRow,
	rowLine,
	stageBeforeClose,
	stageDate,
	weekOf,
} from "./model";

const now = new Date("2026-11-07T08:41:00Z");
const zone = "Europe/Berlin";
const row = (fields: Partial<ApplicationRow>): ApplicationRow =>
	({
		id: "a",
		company: "Lumen",
		role: "Designer",
		status: "applied",
		closedReason: null,
		activity: [],
		appliedAt: new Date("2026-11-04T12:00:00Z"),
		createdAt: new Date("2026-10-24T12:00:00Z"),
		followUpAt: null,
		followUpNote: null,
		contacts: [],
		...fields,
	}) as ApplicationRow;
const interview = (id: string, at: string) => ({
	id,
	type: "interview" as const,
	at: new Date(at),
	kind: "technical" as const,
	durationMinutes: 45,
	location: "meet.lumen.com/loop",
	notes: "",
	participants: [{ name: "Priya Raman", role: "" }],
	audience: "panel" as const,
	timezone: zone,
});

test("rows say the one thing that matters next, groups put what needs you first and closed apart", () => {
	const offers = new Map([["p", { respondBy: "2026-11-13T17:00:00+01:00" }]]);
	const context = { now, zone, offers };
	const apps = [
		row({ id: "k" }),
		row({ id: "f", appliedAt: new Date("2026-10-28T08:00:00Z"), activity: [] }),
		row({ id: "l", status: "interview", activity: [interview("i", "2026-11-10T10:00:00+01:00")] }),
		row({ id: "p", status: "offer" }),
		row({ id: "c", status: "closed", closedReason: "withdrew" }),
	];
	expect(apps.map((app) => rowLine(app, context))).toEqual([
		"Applied 4 Nov",
		"Applied 28 Oct · no reply yet",
		"Technical interview · Tue 10 Nov",
		"Reply to the offer by Friday",
		"I withdrew",
	]);
	const { groups, closed } = groupByStage(apps, context);
	expect(groups.map((g) => [g.status, g.rows.map((r) => r.id)])).toEqual([
		["interview", ["l"]],
		["offer", ["p"]],
		["applied", ["f", "k"]],
	]);
	expect(closed.map((c) => c.id)).toEqual(["c"]);
	expect(agendaItems(apps, context).map((i) => [i.day, i.title, i.line])).toEqual([
		["2026-11-10", "Lumen · Technical interview", "Video call · with Priya Raman"],
		["2026-11-13", "Lumen · Offer deadline", "Reply by end of day"],
	]);
});

test("an interview missing optional details in the local cache still appears on the agenda", () => {
	const entry = interview("unfilled", "2026-11-10T10:00:00+01:00");
	// Rehydration can bypass the defaults applied by the API schema.
	Reflect.deleteProperty(entry, "participants");
	Reflect.deleteProperty(entry, "durationMinutes");
	Reflect.deleteProperty(entry, "location");
	const app = row({ status: "interview", activity: [entry] });
	expect(agendaItems([app], { now, zone, offers: new Map() })).toMatchObject([
		{ day: "2026-11-10", title: "Lumen · Technical interview", line: "" },
	]);
	expect(nextInterview(app, new Date("2026-11-10T09:59:00Z"))).toBe(entry);
	expect(nextInterview(app, new Date("2026-11-10T10:01:00Z"))).toBeUndefined();
});

test("weeks start on Monday and Reopen returns to the stage before Closed", () => {
	expect(weekOf("2026-11-10")).toEqual([
		"2026-11-09",
		"2026-11-10",
		"2026-11-11",
		"2026-11-12",
		"2026-11-13",
		"2026-11-14",
		"2026-11-15",
	]);
	const stage = (s: string, at: string) => ({ id: s, type: "stage" as const, stage: s as "offer", at: new Date(at) });
	expect(stageBeforeClose(row({ activity: [stage("offer", "2026-11-04"), stage("closed", "2026-11-06")] }))).toBe(
		"offer",
	);
});

test("whole-day stages do not shift forward in zones more than twelve hours ahead", () => {
	expect(rowLine(row({}), { now, zone: "Pacific/Auckland", offers: new Map() })).toBe("Applied 4 Nov");
});

test("a job closed without applying yields no applied date; a job applied then closed keeps it", () => {
	const stage = (s: "saved" | "applied" | "closed", at: string) => ({
		id: `${s}-${at}`,
		type: "stage" as const,
		stage: s,
		at: new Date(at),
		canonicalTransition: true,
	});
	// appliedAt carries the saved timestamp on a saved row; it is not a sent date.
	const closedFromSaved = row({
		status: "closed",
		closedReason: "withdrew",
		appliedAt: new Date("2026-11-20T09:00:00Z"),
		activity: [stage("saved", "2026-11-20T09:00:00Z"), stage("closed", "2026-12-01T09:00:00Z")],
	});
	expect(stageDate(closedFromSaved, "applied")).toBeNull();

	const closedAfterApply = row({
		status: "closed",
		closedReason: "not-selected",
		appliedAt: new Date("2026-11-25T09:00:00Z"),
		activity: [
			stage("saved", "2026-11-20T09:00:00Z"),
			stage("applied", "2026-11-25T09:00:00Z"),
			stage("closed", "2026-12-01T09:00:00Z"),
		],
	});
	expect(stageDate(closedAfterApply, "applied")).toEqual(new Date("2026-11-25T09:00:00Z"));
});

test("a closed job that still carries a recorded sent document stays sent but shows no date, like the web", () => {
	const stage = (s: "saved" | "applied" | "closed", at: string) => ({
		id: `${s}-${at}`,
		type: "stage" as const,
		stage: s,
		at: new Date(at),
		canonicalTransition: true,
	});
	// The applied entry was deleted from the timeline; the sent version it recorded is locked by
	// the API, so the job was still sent. With no dated applied entry left, the shared
	// applicationSentAt rule yields no date — the screens show "Sent" without one, like the
	// web's "—", instead of trusting the stored appliedAt.
	const closedWithSentVersion = row({
		status: "closed",
		closedReason: "not-selected",
		sentResumeVersionId: "version-sent",
		appliedAt: new Date("2026-11-25T09:00:00Z"),
		activity: [stage("saved", "2026-11-20T09:00:00Z"), stage("closed", "2026-12-01T09:00:00Z")],
	});
	expect(stageDate(closedWithSentVersion, "applied")).toBeNull();
});

test("undated or non-canonical applied entries do not pose as the sent date, matching the web", () => {
	const stage = (
		s: "saved" | "applied" | "closed",
		at: string,
		flags?: { canonicalTransition?: boolean; dateUnknown?: boolean },
	) => ({
		id: `${s}-${at}`,
		type: "stage" as const,
		stage: s,
		at: new Date(at),
		...flags,
	});
	// Imports record the write time, not the transition; the web leaves the sent date blank for these.
	const imported = row({
		appliedAt: new Date("2026-11-04T12:00:00Z"),
		activity: [stage("applied", "2026-11-30T09:00:00Z", { canonicalTransition: true, dateUnknown: true })],
	});
	expect(stageDate(imported, "applied")).toBeNull();

	// A same-stage lane move is not a milestone; the real applied date stands.
	const laneMoved = row({
		appliedAt: new Date("2026-11-04T12:00:00Z"),
		activity: [
			stage("saved", "2026-11-01T09:00:00Z"),
			stage("applied", "2026-11-04T12:00:00Z", { canonicalTransition: true }),
			stage("applied", "2026-11-20T09:00:00Z", { canonicalTransition: false }),
		],
	});
	expect(stageDate(laneMoved, "applied")).toEqual(new Date("2026-11-04T12:00:00Z"));
});

test("a sent job whose applied entry was deleted does not show the recomputed appliedAt, like the web", () => {
	const stage = (s: "saved" | "applied" | "closed", at: string) => ({
		id: `${s}-${at}`,
		type: "stage" as const,
		stage: s,
		at: new Date(at),
		canonicalTransition: true,
	});
	// The API recomputes appliedAt from the oldest remaining entry when the applied entry is
	// deleted, so the stored value here is the saved date. applicationSentAt withholds it on
	// closed rows, and the phone does the same instead of dating a send that never happened.
	const closedWithSentVersion = row({
		status: "closed",
		closedReason: "not-selected",
		sentResumeVersionId: "version-sent",
		appliedAt: new Date("2026-11-20T09:00:00Z"),
		activity: [stage("saved", "2026-11-20T09:00:00Z"), stage("closed", "2026-12-01T09:00:00Z")],
	});
	expect(stageDate(closedWithSentVersion, "applied")).toBeNull();
});

test("calendar links reject impossible dates, and month arrows advance by calendar months", () => {
	expect(isCalendarDay("2026-02-29")).toBe(false);
	expect(isCalendarDay("2026-19-45")).toBe(false);
	expect(isCalendarDay("2028-02-29")).toBe(true);
	expect(addMonths("2026-11-01", 1)).toBe("2026-12-01");
	expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
	expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
	expect(addMonths("2026-01-05", -1)).toBe("2025-12-05");
	expect(isoDay(new Date("2026-12-31T20:30:00Z"), "Asia/Kolkata")).toBe("2027-01-01");
});
