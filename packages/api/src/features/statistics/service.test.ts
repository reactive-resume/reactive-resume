import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ from: vi.fn(), env: { CLOUDFLARE: false } }));
vi.mock("@reactive-resume/db/client", () => ({ db: { select: () => ({ from: mocks.from }) } }));
vi.mock("@reactive-resume/db/schema", () => ({ user: "user", resume: "resume" }));
vi.mock("@reactive-resume/env/server", () => ({ env: mocks.env }));

beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
	mocks.env.CLOUDFLARE = false;
	mocks.from.mockReset().mockImplementation(async (table) => [{ count: table === "user" ? 17 : 25 }]);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("shares cold counts and refreshes just once at the six hour boundary", async () => {
	const { statisticsService } = await import("./service");
	const now = Date.now();
	const burst = () => Promise.all(Array.from({ length: 8 }, () => statisticsService.getTotals()));
	for (const totals of await burst()) expect(totals).toEqual({ users: 17, resumes: 25, cachedAt: now });
	await burst();
	expect(mocks.from).toHaveBeenCalledTimes(2);
	vi.setSystemTime(now + 6 * 60 * 60 * 1_000);
	await burst();
	expect(mocks.from).toHaveBeenCalledTimes(4);
});

it("retries only the failed counter and never labels a fallback as fresh", async () => {
	const { statisticsService } = await import("./service");
	const now = Date.now();
	mocks.from.mockRejectedValueOnce(new Error("connection closed"));
	const totals = await statisticsService.getTotals();
	expect(totals.cachedAt).toBeNull();
	vi.setSystemTime(now + 1_000);
	expect(await statisticsService.getTotals()).toEqual({ users: 17, resumes: 25, cachedAt: now });
	expect(mocks.from).toHaveBeenCalledTimes(3);
});

it("shares the GitHub retry, and allows the next request to recover", async () => {
	const { statisticsService } = await import("./service");
	const cancel = vi.fn();
	const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel }), { status: 503 }));
	vi.stubGlobal("fetch", fetch);
	const results = await Promise.all([statisticsService.getStarCount(), statisticsService.getStarCount()]);
	expect(results[0]).toBe(results[1]);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(cancel).toHaveBeenCalledTimes(2);
	fetch.mockResolvedValueOnce(Response.json({ stargazers_count: 55_055 }));
	expect(await statisticsService.getStarCount()).toBe(55_055);
	expect(await statisticsService.getStarCount()).toBe(55_055);
	expect(fetch).toHaveBeenCalledTimes(3);
});

it("embeds the oldest time only when all counts are fresh, without making requests", async () => {
	const { getHomepageStatistics } = await import("./cache");
	const { statisticsService } = await import("./service");
	const now = Date.now();
	expect(getHomepageStatistics()).toBeUndefined();
	expect(mocks.from).not.toHaveBeenCalled();
	await statisticsService.getTotals();
	expect(getHomepageStatistics()).toBeUndefined();
	vi.setSystemTime(now + 1_000);
	const fetch = vi.fn(async () => Response.json({ stargazers_count: 7 }));
	vi.stubGlobal("fetch", fetch);
	await statisticsService.getStarCount();
	expect(getHomepageStatistics()).toEqual({ users: 17, resumes: 25, stars: 7, cachedAt: now });
	vi.setSystemTime(now + 6 * 60 * 60 * 1_000);
	expect(getHomepageStatistics()).toBeUndefined();
	expect(mocks.from).toHaveBeenCalledTimes(2);
	expect(fetch).toHaveBeenCalledOnce();
});

it("only shares completed numbers across Worker requests", async () => {
	mocks.env.CLOUDFLARE = true;
	const { statisticsService } = await import("./service");
	await Promise.all([statisticsService.getTotals(), statisticsService.getTotals()]);
	expect(mocks.from).toHaveBeenCalledTimes(4);
	await statisticsService.getTotals();
	expect(mocks.from).toHaveBeenCalledTimes(4);
});
