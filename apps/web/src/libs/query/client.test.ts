import { describe, expect, it, vi } from "vite-plus/test";
import { MutationObserver } from "@tanstack/react-query";
import { getQueryClient } from "./client";

describe("getQueryClient mutationCache", () => {
	it("releases old save results without dropping observed or unfinished writes", async () => {
		vi.useFakeTimers();
		const client = getQueryClient();
		try {
			const cache = client.getMutationCache();
			let resolve!: (result: string) => void;
			const request = new Promise<string>((done) => {
				resolve = done;
			});
			const observer = new MutationObserver(client, {
				mutationFn: async (value: string) => (value === "slow" ? request : value),
			});
			const unsubscribe = observer.subscribe(() => {});
			await observer.mutate("first");
			const unfinished = observer.mutate("slow");
			await observer.mutate("latest");
			await vi.advanceTimersByTimeAsync(11_000);
			expect(cache.getAll().map((m) => m.state.variables)).toEqual(["slow", "latest"]);
			expect(client.isMutating()).toBe(1);
			resolve("saved");
			await expect(unfinished).resolves.toBe("saved");
			await vi.advanceTimersByTimeAsync(11_000);
			expect(cache.getAll().map((m) => m.state.variables)).toEqual(["latest"]);
			unsubscribe();
			await vi.advanceTimersByTimeAsync(11_000);
			expect(cache.getAll()).toHaveLength(0);
		} finally {
			client.clear();
			vi.useRealTimers();
		}
	});

	it.each([false, true])(
		"invalidates data queries but excludes auth and flags after settlement (failure: %s)",
		async (fails) => {
			const queryClient = getQueryClient();

			queryClient.setQueryData(["auth", "session"], { user: { id: "u-1" } });
			queryClient.setQueryData(["flags"], { disableSignups: false });
			queryClient.setQueryData(["resume", "list"], [{ id: "res-1" }]);

			const authQuery = queryClient.getQueryCache().find({ queryKey: ["auth", "session"] });
			const flagsQuery = queryClient.getQueryCache().find({ queryKey: ["flags"] });
			const resumeQuery = queryClient.getQueryCache().find({ queryKey: ["resume", "list"] });

			expect(authQuery?.isStale()).toBe(false);
			expect(flagsQuery?.isStale()).toBe(false);
			expect(resumeQuery?.isStale()).toBe(false);

			// Trigger a mutation that settles
			const mutation = queryClient.getMutationCache().build(queryClient, {
				mutationFn: async () => {
					if (fails) throw new Error("Unknown write outcome");
					return "success";
				},
			});
			if (fails) await expect(mutation.execute(undefined)).rejects.toThrow("Unknown write outcome");
			else await mutation.execute(undefined);

			// Resume query is invalidated (stale)
			expect(resumeQuery?.isStale()).toBe(true);

			// Auth and flags are preserved (not stale)
			expect(authQuery?.isStale()).toBe(false);
			expect(flagsQuery?.isStale()).toBe(false);
		},
	);
});
