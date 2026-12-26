import { env } from "@reactive-resume/env/server";

const CACHE_DURATION_MS = 6 * 60 * 60 * 1000; // 6 hours
const LAST_KNOWN = {
	users: 1_213_116,
	resumes: 1_651_895,
	stars: 42_315,
} as const;

type Counter = keyof typeof LAST_KNOWN;
const memCache = new Map<Counter, { value: number; cachedAt: number }>();
const refreshing = new Map<Counter, Promise<number>>();

export const getCached = (key: Counter) => {
	const entry = memCache.get(key);
	if (!entry || Date.now() - entry.cachedAt >= CACHE_DURATION_MS) return null;
	return entry;
};

export const getCachedCount = (key: Counter, fetcher: () => Promise<number | null>): Promise<number> => {
	const cached = getCached(key);
	if (cached) return Promise.resolve(cached.value);

	// A cold homepage burst needs just one refresh per public counter. Workers
	// own their sockets per request, so only share completed numbers there.
	if (env.CLOUDFLARE) return refreshCount(key, fetcher);
	const current = refreshing.get(key);
	if (current) return current;
	const task = refreshCount(key, fetcher).finally(() => refreshing.delete(key));
	refreshing.set(key, task);
	return task;
};

async function refreshCount(key: Counter, fetcher: () => Promise<number | null>) {
	try {
		const value = await fetcher();
		if (value !== null) {
			memCache.set(key, { value, cachedAt: Date.now() });
			return value;
		}
	} catch {
		// Ignore errors, use last known value
	}

	return LAST_KNOWN[key];
}

/** Read only successful, fresh counters. Serving public HTML never starts a request. */
export function getHomepageStatistics() {
	const users = getCached("users");
	const resumes = getCached("resumes");
	const stars = getCached("stars");
	if (!users || !resumes || !stars) return;
	return {
		users: users.value,
		resumes: resumes.value,
		stars: stars.value,
		cachedAt: Math.min(users.cachedAt, resumes.cachedAt, stars.cachedAt),
	};
}
