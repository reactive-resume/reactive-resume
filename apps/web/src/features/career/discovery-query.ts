type SearchPreferences = { targetRoles: string[]; locations: string[] };

/**
 * One focused search: the first target role in the first location. Naming every role and location at once returns
 * board and category pages instead of postings. Each entry holds at most 200 characters, so this fits the 500 a
 * discovery query may have.
 */
export const defaultDiscoveryQuery = ({ targetRoles, locations }: SearchPreferences) =>
	[targetRoles[0], locations[0]].filter(Boolean).join(" ");
