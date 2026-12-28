let fixedNow: Date | undefined;
let fixedZone: string | undefined;
export const now = (): Date => new Date(fixedNow?.getTime() ?? Date.now());
export const timeZone = (): string => fixedZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
export function setNow(value?: Date | string | number): void {
	const next = value === undefined ? undefined : new Date(value);
	if (next && !Number.isFinite(next.getTime())) throw new Error("Invalid instant.");
	fixedNow = next;
}
export function setTimeZone(value?: string): void {
	if (value) new Intl.DateTimeFormat("en", { timeZone: value }).format(0);
	fixedZone = value;
}
// Reuse the native ICU formatters across lists without retaining every visited time zone.
const formatters = new Map<string, Intl.DateTimeFormat>();
export function dateFormatter(locale: string | undefined, options: Intl.DateTimeFormatOptions) {
	const key = JSON.stringify([locale, options]);
	let formatter = formatters.get(key);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(locale, options);
		const oldest = formatters.keys().next();
		if (formatters.size >= 16 && !oldest.done) formatters.delete(oldest.value);
		formatters.set(key, formatter);
	}
	return formatter;
}
function wallFormatter(zone: string) {
	return dateFormatter("en-CA", {
		timeZone: zone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
}
export function zonedParts(instant: Date, zone = timeZone()) {
	return wallParts(instant, wallFormatter(zone));
}
function wallParts(instant: Date | number, formatter: Intl.DateTimeFormat) {
	const parts = formatter.formatToParts(instant);
	const get = (key: string) => parts.find((part) => part.type === key)?.value ?? "";
	return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}
/** Returns zero choices for a skipped hour, two for a repeated one. Never silently chooses an instant. */
export function wallTimeChoices(
	date: string,
	time: string,
	zone = timeZone(),
): { instant: Date; zone: string; label: string }[] {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw new Error("Invalid local time.");
	const formatter = wallFormatter(zone);
	const center = Date.parse(`${date}T${time}:00Z`);
	if (!Number.isFinite(center)) throw new Error("Invalid local time.");
	if (new Date(center).toISOString().slice(0, 16) !== `${date}T${time}`) return [];
	// Sample the offsets in force on either side of IANA transitions within the possible UTC window.
	// Derive offsets to the minute (including half/quarter-hour zones), then round-trip candidates
	// so skipped minutes have no match and both occurrences of a repeated minute survive.
	const candidates = new Set<number>();
	for (let hours = -14; hours <= 14; hours++) {
		const probe = center + hours * 3_600_000;
		const local = wallParts(probe, formatter);
		const offset = Date.parse(`${local.date}T${local.time}:00Z`) - probe;
		if (Number.isFinite(offset)) candidates.add(center - offset);
	}
	const choices: Date[] = [];
	for (const instant of [...candidates].sort((a, b) => a - b)) {
		const local = wallParts(instant, formatter);
		if (local.date === date && local.time === time) choices.push(new Date(instant));
	}
	return choices.map((instant, index) => {
		const name = dateFormatter("en-GB", { timeZone: zone, timeZoneName: "short" })
			.formatToParts(instant)
			.find((p) => p.type === "timeZoneName")?.value;
		// The offset from the wall time itself: Hermes doesn't support timeZoneName "shortOffset".
		const minutes = (center - instant.getTime()) / 60_000;
		const abs = Math.abs(minutes);
		const pad = (n: number) => String(n).padStart(2, "0");
		const padded = `UTC${minutes < 0 ? "-" : "+"}${pad(Math.floor(abs / 60))}${abs % 60 ? `:${pad(abs % 60)}` : ""}`;
		return {
			instant,
			zone,
			label: `${time} ${name}, ${padded}${choices.length > 1 ? (index === 0 ? " (first)" : " (second)") : ""}`,
		};
	});
}
