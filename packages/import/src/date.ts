import type { ResumeDates, YearMonth } from "@reactive-resume/schema/resume/dates";
import { ONGOING_TOKENS_BY_LANGUAGE } from "@reactive-resume/schema/resume/period";

// ponytail: Intl replaces the 12-line MONTH_NAMES array; pinned to en-US so output is stable
const fmt = new Intl.DateTimeFormat("en-US", { month: "long" });

function getMonthName(month: string | undefined): string {
	const index = Number.parseInt(month ?? "1", 10) - 1;
	if (index < 0 || index > 11) return "undefined";
	return fmt.format(new Date(2000, index, 1));
}

/** Formats a partial ISO 8601 date (YYYY, YYYY-MM or YYYY-MM-DD) as "January 2024", or the year alone. */
export function formatDate(date: string): string {
	const parts = date.split("-");

	if (parts.length >= 2) {
		const [year, month] = parts;
		return `${getMonthName(month)} ${year}`;
	}

	// YYYY only
	return date;
}

/** The year and month of an ISO 8601 date ("2024-01-15" → "2024-01"); null when it isn't one. */
function toYearMonth(date?: string): YearMonth | null {
	const match = /^(\d{4})(?:-(0[1-9]|1[0-2]))?/.exec(date?.trim() ?? "");
	if (!match?.[1]) return null;
	return match[2] ? `${match[1]}-${match[2]}` : match[1];
}

/** Structured dates for a range of ISO dates; a start with no end is ongoing. */
export function toRangeDates(startDate?: string, endDate?: string): ResumeDates {
	const start = toYearMonth(startDate);
	const end = toYearMonth(endDate);
	return { start, end, present: Boolean(start) && !endDate };
}

/** Structured dates for a single ISO date. The day, if any, doesn't print. */
export const toSingleDates = (date?: string): ResumeDates => ({ start: toYearMonth(date), end: null, present: false });

// Short month names in other languages that are also English words, as in "Final Cut Pro 2020".
const ENGLISH_WORDS = new Set("ago dis dub gen gush led lip lis lug mac mag mas out pro set".split(" "));

let englishMonths: ReadonlyMap<string, string> | undefined;

/** Month names, long and short, in every language whose "Present" the date reader knows, with their English names. */
function buildEnglishMonths(): ReadonlyMap<string, string> {
	const months = new Map<string, string>();
	for (const style of ["long", "short"] as const) {
		const options = { month: style, timeZone: "UTC", calendar: "gregory" } as const;
		const english = new Intl.DateTimeFormat("en-US", options);
		for (const language of Object.keys(ONGOING_TOKENS_BY_LANGUAGE)) {
			const format = new Intl.DateTimeFormat(language, options);
			for (let month = 0; month < 12; month++) {
				const date = Date.UTC(2000, month, 1);
				const name = format.format(date).replace(/\.$/, "");
				// Turkish "KASIM" lowercases to "kasim" rather than "kasım", so keep the uppercase spelling too.
				for (const key of [name.toLowerCase(), name.toLocaleUpperCase(language).toLowerCase()])
					if (!months.has(key) && !ENGLISH_WORDS.has(key)) months.set(key, english.format(date));
			}
		}
	}
	return months;
}

/** A date text with its month names in English, which the date reader always knows: "Haziran 2018" → "June 2018". */
export function withEnglishMonths(date: string): string {
	return date.replace(/(?<!\p{L})(\p{L}{3,})\.?(?=\s+(?:\d{1,2},?\s+)?\d{4})/gu, (text, name: string) => {
		englishMonths ??= buildEnglishMonths();
		return englishMonths.get(name.toLowerCase()) ?? text;
	});
}
