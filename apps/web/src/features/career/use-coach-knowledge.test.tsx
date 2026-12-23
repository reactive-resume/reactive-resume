// @vitest-environment happy-dom
import type { QueryKey } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { factListOptions, useCoachKnowledge, useStoryReferences } from "./use-coach-knowledge";
import { orpc } from "@/libs/orpc/client";

it.each(["compact", "full"])("keeps scope, corrections and the original fact order with the %s read", async (mode) => {
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } });
	const input = { applicationId: "job" };
	const full = factListOptions().queryKey;
	const compact = [...orpc.career.facts.key(), "coach"];
	const stories: QueryKey = orpc.career.stories.queryKey({ input });
	const key = mode === "full" ? full : compact;
	const updatedAt = Date.now() - 500;
	const fact = { applicationId: null, status: "active", correction: undefined };
	const facts = [
		{ ...fact, id: "private", applicationId: "other" },
		{ ...fact, id: "corrected", correction: { at: new Date(updatedAt).toISOString(), updatedAt: new Date(updatedAt) } },
		{ ...fact, id: "local", applicationId: "job" },
		{ ...fact, id: "excluded", status: "excluded" },
		{ ...fact, id: "shared" },
	];
	client.setQueryData(
		key,
		mode === "full"
			? facts.map(({ correction, ...row }) => ({
					...row,
					updatedAt: new Date(updatedAt),
					revisions: correction ? [{ at: correction.at }] : [],
				}))
			: facts,
		{ updatedAt },
	);
	client.setQueryData(
		stories,
		facts.map(({ id }) => ({ id, updatedAt: new Date(updatedAt - 100), data: { factIds: [id] } })),
	);
	const { result, unmount } = renderHook(() => useCoachKnowledge("job"), {
		wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
	});
	try {
		expect(result.current.kept).toBe(5);
		expect(result.current.active.map((f) => f.id)).toEqual(["corrected", "local", "shared"]);
		expect(result.current.stories.map((s) => s.id)).toEqual(["local", "shared"]);
		expect(result.current.updatedAt).toBe(updatedAt);
		expect(client.isFetching()).toBe(0);
		await client.invalidateQueries({ queryKey: orpc.career.facts.key(), refetchType: "none" });
		expect(client.getQueryState(key)?.isInvalidated).toBe(true);
	} finally {
		unmount();
		client.clear();
	}
});

it.each(["compact", "full"])("shares story links and invalidation from the %s read for the same job", async (mode) => {
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } });
	const input = { applicationId: "job" };
	const full: QueryKey = orpc.career.stories.queryKey({ input });
	const compact = [...orpc.career.stories.key(), "references", input];
	const key = mode === "full" ? full : compact;
	const story = { id: "shared", data: { title: "Example", factIds: ["id"] } };
	client.setQueryData(key, [story]);
	client.setQueryData(orpc.career.stories.queryKey({ input: { applicationId: "other" } }), []);
	const { result, unmount } = renderHook(() => useStoryReferences("job"), {
		wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
	});
	try {
		expect(result.current.data).toEqual([story]);
		expect(client.isFetching()).toBe(0);
		expect(client.getQueryCache().find({ queryKey: key })?.getObserversCount()).toBe(1);
		await client.invalidateQueries({ queryKey: orpc.career.stories.key(), refetchType: "none" });
		expect(client.getQueryState(key)?.isInvalidated).toBe(true);
	} finally {
		unmount();
		client.clear();
	}
});
