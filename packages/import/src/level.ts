// LinkedIn's five fixed proficiency options, mapped onto the 0-5 level scale.
const LANGUAGE_LEVELS: Record<string, number> = {
	"native or bilingual": 5,
	"full professional": 4,
	"professional working": 3,
	"limited working": 2,
	elementary: 1,
};

// Own keys only: a proficiency like "constructor" must not resolve to an Object member.
const knownLanguageLevel = (name: string) => (Object.hasOwn(LANGUAGE_LEVELS, name) ? LANGUAGE_LEVELS[name] : undefined);

/** LinkedIn's proficiency labels apply only to languages. A skill named "Elementary" has a separate scale. */
export function parseLanguageLevel(proficiency = ""): number {
	// Start at the first whitespace character so the match stays linear for long runs.
	const label = proficiency.toLowerCase().replace(/(?<!\s)\s*proficiency$/, "");
	return knownLanguageLevel(label) ?? parseLevel(proficiency);
}

/**
 * Parses a skill/language level string to a numeric value (0-5).
 * Supports numeric values, text levels (beginner/intermediate/advanced/expert),
 * and CEFR levels (A1-C2).
 */
export function parseLevel(level?: string): number {
	if (!level) return 0;

	const levelLower = level.toLowerCase();

	// Try to parse numeric values
	const numeric = Number.parseInt(levelLower, 10);
	if (!Number.isNaN(numeric) && numeric >= 0 && numeric <= 5) return numeric;

	// Map text levels to numbers
	if (levelLower.includes("native") || levelLower.includes("expert") || levelLower.includes("master")) return 5;
	if (levelLower.includes("fluent") || levelLower.includes("advanced") || levelLower.includes("proficient")) return 4;
	if (levelLower.includes("intermediate") || levelLower.includes("conversational")) return 3;
	if (levelLower.includes("beginner") || levelLower.includes("basic") || levelLower.includes("elementary")) return 2;
	if (levelLower.includes("novice")) return 1;

	// CEFR levels
	if (levelLower.includes("c2")) return 5;
	if (levelLower.includes("c1")) return 4;
	if (levelLower.includes("b2")) return 3;
	if (levelLower.includes("b1")) return 2;
	if (levelLower.includes("a2")) return 1;
	if (levelLower.includes("a1")) return 1;

	return 0;
}
