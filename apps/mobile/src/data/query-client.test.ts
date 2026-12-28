import { QueryObserver } from "@tanstack/react-query";
import { createAccountQueryClient } from "./query-client";
import Storage from "./storage";

jest.mock("./storage", () => ({
	__esModule: true,
	default: { getItemSync: jest.fn(), setItemSync: jest.fn(), removeItemSync: jest.fn() },
}));

const key = ["account", "documents", {}, 0];
const when = new Date("2026-01-02T03:04:05Z");
const write = jest.mocked(Storage.setItemSync);
const read = jest.mocked(Storage.getItemSync);
beforeEach(() => {
	jest.useFakeTimers();
	jest.resetAllMocks();
});
afterEach(() => jest.useRealTimers());

test("observer churn does not serialize unchanged resources, and updates and removals still persist", () => {
	const owner = createAccountQueryClient("account");
	const client = owner.queryClient;
	client.setQueryData(key, [{ editedAt: when }]);
	client.setQueryData(["account", "settings"], { theme: "dark" });
	jest.advanceTimersByTime(300);
	expect(write).toHaveBeenCalledTimes(1);
	const observer = new QueryObserver(client, { queryKey: key, staleTime: Infinity });
	const stop = observer.subscribe(() => {});
	jest.advanceTimersByTime(300);
	stop();
	jest.advanceTimersByTime(300);
	expect(write).toHaveBeenCalledTimes(1);
	const snapshot = write.mock.calls[0]?.[1];
	expect(snapshot).toBeTruthy();
	read.mockReturnValue(snapshot ?? null);
	const restored = createAccountQueryClient("account");
	expect(restored.queryClient.getQueryData(key)).toEqual([{ editedAt: when }]);
	restored.dispose();
	client.removeQueries({ queryKey: key });
	jest.advanceTimersByTime(300);
	expect(write).toHaveBeenCalledTimes(2);
	expect(write.mock.calls[1]?.[1]).not.toContain("documents");
	owner.dispose();
});

test("preview keys, non-persistent values and other accounts never enter the offline snapshot", async () => {
	const owner = createAccountQueryClient("account");
	const client = owner.queryClient;
	client.setQueryData(["other", "resume"], "private");
	client.setQueryData(["account", "document-page", { data: "private" }], "image");
	client.setQueryData(["ats-pdf-engine"], { check: () => true });
	await client.fetchQuery({ queryKey: ["account", "temporary"], queryFn: () => "private", meta: { persist: false } });
	jest.advanceTimersByTime(300);
	expect(write).not.toHaveBeenCalled();
	client.setQueryData(key, []);
	jest.advanceTimersByTime(300);
	const snapshot = write.mock.calls[0]?.[1];
	expect(snapshot).toContain("documents");
	expect(snapshot).not.toMatch(/private|image|engine|temporary/);
	read.mockReturnValue(snapshot ?? null);
	const other = createAccountQueryClient("other");
	expect(other.queryClient.getQueryCache().getAll()).toHaveLength(0);
	other.dispose();
	client.setQueryData(key, [{ editedAt: when }]);
	owner.dispose();
	jest.advanceTimersByTime(300);
	expect(write).toHaveBeenCalledTimes(1);
});

test("search variants, public data and feedback tokens stay out of the account cache", () => {
	const owner = createAccountQueryClient("account");
	const client = owner.queryClient;
	client.setQueryData(["account", "documents", { q: "engineer" }], "search results");
	client.setQueryData(["account", "publicResume", { username: "visitor" }], "public");
	client.setQueryData(["account", "feedbackView", { token: "temporary" }], "feedback");
	jest.advanceTimersByTime(300);
	expect(write).not.toHaveBeenCalled();
	client.setQueryData(key, []);
	jest.advanceTimersByTime(300);
	expect(write).toHaveBeenCalledTimes(1);
	expect(write.mock.calls[0]?.[1]).not.toMatch(/engineer|visitor|temporary/);
	owner.dispose();
});

test("a queued snapshot cannot put signed-out account data back on disk", () => {
	let active = true;
	const owner = createAccountQueryClient("account", () => active);
	owner.queryClient.setQueryData(key, []);
	active = false;
	jest.advanceTimersByTime(300);
	expect(write).not.toHaveBeenCalled();
	owner.dispose();
});
