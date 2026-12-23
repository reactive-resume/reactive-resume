import { count } from "drizzle-orm";
import z from "zod";
import { db } from "@reactive-resume/db/client";
import * as schema from "@reactive-resume/db/schema";
import { getCached, getCachedCount } from "./cache";

const GITHUB_API_URL = "https://api.github.com/repos/reactive-resume/reactive-resume";
const GITHUB_REQUEST_TIMEOUT_MS = 5_000;
const GITHUB_REQUEST_MAX_ATTEMPTS = 2;

const getCountFromDatabase = async (table: typeof schema.user | typeof schema.resume): Promise<number | null> => {
	const [result] = await db.select({ count: count() }).from(table);
	return result?.count ?? null;
};

const fetchGitHubStars = async (): Promise<number | null> => {
	for (let attempt = 0; attempt < GITHUB_REQUEST_MAX_ATTEMPTS; attempt++) {
		try {
			const response = await fetch(GITHUB_API_URL, {
				signal: AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS),
				headers: {
					Accept: "application/vnd.github+json",
				},
			});
			if (!response.ok) {
				await response.body?.cancel();
				continue;
			}

			const data = z.object({ stargazers_count: z.number().int().nonnegative() }).safeParse(await response.json());
			if (data.success) return data.data.stargazers_count;
		} catch {
			// Try again, then fall back to the last known count.
		}
	}
	return null;
};

export const statisticsService = {
	getTotals: async () => {
		const [users, resumes] = await Promise.all([
			getCachedCount("users", () => getCountFromDatabase(schema.user)),
			getCachedCount("resumes", () => getCountFromDatabase(schema.resume)),
		]);
		const usersCache = getCached("users");
		const resumesCache = getCached("resumes");

		return {
			users,
			resumes,
			// Use the older count's timestamp so the pair never looks fresher than either total.
			cachedAt:
				usersCache?.value === users && resumesCache?.value === resumes
					? Math.min(usersCache.cachedAt, resumesCache.cachedAt)
					: null,
		};
	},
	getStarCount: () => getCachedCount("stars", fetchGitHubStars),
};
