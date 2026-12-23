// @vitest-environment happy-dom
import type { QueryKey } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useFactReferences } from "./fact-references";
import { orpc } from "@/libs/orpc/client";

it("reuses recent facts in the same scope, keeps their age and invalidates projections with their source", async () => {
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } });
	const input = { applicationId: "job" };
	const key: QueryKey = orpc.career.facts.queryKey({ input });
	const updatedAt = Date.now() - 5_000;
	client.setQueryData(
		key,
		[
			{ id: "a", text: "First", source: { quote: "Private" } },
			{ id: "b", text: "Second" },
			{ id: "c", text: "Unrelated" },
		],
		{ updatedAt },
	);
	const { result, rerender, unmount } = renderHook((ids: string[]) => useFactReferences("job", ids), {
		initialProps: ["b", "a", "b"],
		wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
	});
	try {
		expect(result.current?.size).toBe(2);
		expect(result.current?.get("a")).toEqual({ id: "a", text: "First" });
		rerender(["a", "b"]);
		const entries = client.getQueryCache().findAll({ queryKey: orpc.career.facts.key({ input }) });
		expect(entries).toHaveLength(2);
		expect(entries.every((entry) => entry.state.dataUpdatedAt === updatedAt)).toBe(true);
		await client.invalidateQueries({ queryKey: orpc.career.facts.key(), refetchType: "none" });
		expect(entries.every((entry) => entry.state.isInvalidated)).toBe(true);
	} finally {
		unmount();
		client.clear();
	}
});
