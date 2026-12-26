// Changing the locale reloads the page (`changeLocale`), so one formatter per locale is enough.
const relativeTimeFormatters = new Map<string, Intl.RelativeTimeFormat>();

export function getRelativeTimeFormatter(locale: string, style: Intl.RelativeTimeFormatStyle = "long") {
	const key = `${locale}:${style}`;
	let formatter = relativeTimeFormatters.get(key);
	if (!formatter) {
		formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style });
		relativeTimeFormatters.set(key, formatter);
	}
	return formatter;
}

// A list or calendar reuses the same few shapes for hundreds of cells. Include the account
// timezone in the key and bound retention across account switches and preference changes.
const dates = new Map<string, Intl.DateTimeFormat>();
export function getDateTimeFormatter(locale: string, options: Intl.DateTimeFormatOptions) {
	// Follow changes to the device zone when no explicit zone was requested.
	if (!options.timeZone) return new Intl.DateTimeFormat(locale, options);
	const key = JSON.stringify([locale, options]);
	let formatter = dates.get(key);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(locale, options);
		if (dates.size >= 24) {
			const oldest = dates.keys().next().value;
			if (oldest !== undefined) dates.delete(oldest);
		}
		dates.set(key, formatter);
	}
	return formatter;
}
