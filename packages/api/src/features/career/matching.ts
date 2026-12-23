/** Details conservative text matching could not establish. */
type Unknown = "salary" | "office";

// ponytail: a small English stop list; preferences in other languages simply keep more of their words significant.
const STOP_WORDS = new Set(["an", "and", "at", "for", "from", "in", "of", "on", "or", "the", "to", "with", "within"]);

// Conservative English detection: a number alone, a budget or a remote API never establishes pay or workplace.
const PAY_CONTEXT = String.raw`(?:salary|base pay|compensation|pay)`;
const PAY_NUMBER = String.raw`\d[\d,]*(?:\.\d+)?(?:[ \t]\d{3})*`;
const PAY_CURRENCY = String.raw`(?:EUR|USD|GBP|CHF|SEK|NOK|DKK|PLN|CAD|AUD|INR|JPY)`;
const PAY_AMOUNT = String.raw`(?:[€$£¥₹]\s*${PAY_NUMBER}(?:k\b)?(?![\p{L}\p{N}])|${PAY_CURRENCY}\s*${PAY_NUMBER}(?![\p{L}\p{N}])|${PAY_NUMBER}(?:\s*(?:[-–—]|to|and)\s*${PAY_NUMBER})?\s*(?:${PAY_CURRENCY}\b|[€$£¥₹])|${PAY_NUMBER}k\b(?!\s+matching\b))`;
const PAY_LINK = String.raw`(?:(?:range|for|this|the|position|role|is|of|from|between|up|to|starts|at|ranges|approximately|about)[\s:]+){0,8}`;
const PAY_PERIOD = String.raw`(?:per (?:year|month|hour)|a (?:year|month|hour)|annually)`;
const SALARY = new RegExp(
	String.raw`\b${PAY_CONTEXT}\s*:?\s*${PAY_LINK}${PAY_AMOUNT}|${PAY_AMOUNT}\s*(?:${PAY_PERIOD}\s+)?${PAY_CONTEXT}\b|(?:^|[.!?\n]\s*)${PAY_AMOUNT}(?:\s*[-–—]\s*${PAY_AMOUNT})?\s+${PAY_PERIOD}\b|\b\d{2,3}k\s+base\b`,
	"iu",
);
const OFFICE =
	/(?:(?:^|[.!?\n]\s*)(?:location|workplace type):\s*(?:remote|hybrid|on-?site)\b)|\bthis is an? (?:remote|hybrid|on-?site) (?:role|position|job)\b|(?:^|[.!?\n]\s*)(?:(?:fully|100%)\s+remote(?:\s+team)?|remote(?=\s*(?:[.!?\n(]|$))|remote\s+(?:work|role|position|job)|hybrid(?:\s+(?:work|role|working|arrangement|position))?|(?:on-?site|in-person)\s+(?:work|role|working|position))\b(?!\s+(?:tools?|software|products?|solutions?|platforms?|APIs?))|\b(?:you|we|employees|our team|this role|this position|the role|the position)\s+(?:(?:will|can|may)\s+)?(?:(?:work|works|working|is|are)\s+)(?:(?:fully|100%)\s+)?(?:remote(?:ly)?|hybrid|on-?site|in-person)\b(?!\s+(?:tools?|software|products?|solutions?|platforms?|APIs?))|\b[0-5]\s+days?[^.!?\n]{0,20}(?:office|on-?site)\b/i;

/** Lower-cased words, with a trailing plural "s" dropped so "customers" finds "customer". */
const words = (text: string) =>
	text
		.toLocaleLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter((word) => word.length > 1)
		.map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word));

const prepare = (phrases: string[]) =>
	Array.from(new Set(phrases), (phrase) => ({
		phrase,
		terms: words(phrase).filter((word) => !STOP_WORDS.has(word)),
	}));

function matching(phrases: ReturnType<typeof prepare>, present: Set<string>) {
	return phrases
		.filter(({ terms }) => terms.length > 0 && terms.every((term) => present.has(term)))
		.map(({ phrase }) => phrase);
}

function missingDetails(text: string) {
	const unknowns: Unknown[] = [];
	if (!SALARY.test(text)) unknowns.push("salary");
	if (!OFFICE.test(text)) unknowns.push("office");
	return unknowns;
}

/** Every significant word must occur. Keep the user's spelling and first occurrence of each phrase. */
export function matchOpportunity(text: string, phrases: string[]) {
	return { matches: matching(prepare(phrases), new Set(words(text))), unknowns: missingDetails(text) };
}

type Posting = { role: string; location: string; description: string };
type Preferences = { targetRoles: string[]; locations: string[] };
const postingText = (posting: Posting) => [posting.role, posting.location, posting.description].join("\n");

/** Prepare the account's phrases once per list. A target role must match the title, a location can match anywhere. */
export function postingMatcher(preferences: Preferences) {
	const roles = prepare(preferences.targetRoles);
	const locations = prepare(preferences.locations);
	const significant = [...new Set(roles.flatMap(({ terms }) => terms))];
	const matches = (posting: Posting, present?: Set<string>) => [
		...(roles.length ? matching(roles, new Set(words(posting.role))) : []),
		...(locations.length ? matching(locations, present ?? new Set(words(postingText(posting)))) : []),
	];
	return {
		matches,
		details(posting: Posting) {
			const text = postingText(posting);
			const present = locations.length || significant.length ? new Set(words(text)) : undefined;
			return {
				matches: matches(posting, present),
				keywordOverlap: significant.filter((word) => present?.has(word)),
				unknowns: missingDetails(text),
			};
		},
	};
}

export function matchPosting(posting: Posting & { snippet: string }, preferences: Preferences) {
	return postingMatcher(preferences).details(posting);
}
