// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAiProviders } from "./use-ai-providers";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/libs/orpc/client", () => ({
	orpc: { aiProviders: { list: { queryOptions: () => ({ queryKey: ["providers"], queryFn: read }) } } },
}));

it.each([
	["invalid", new ORPCError("BAD_REQUEST"), 1],
	["unauthorized", new ORPCError("UNAUTHORIZED"), 1],
	["forbidden", new ORPCError("FORBIDDEN"), 1],
	["cancelled", new DOMException("", "AbortError"), 1],
	["timeout", new ORPCError("TIMEOUT"), 4],
	["rate limited", new ORPCError("TOO_MANY_REQUESTS"), 4],
	["unavailable", new ORPCError("SERVICE_UNAVAILABLE"), 4],
	["disconnected", new TypeError("Failed to fetch"), 4],
] as const)("handles a %s provider read and allows a manual retry", async (_why, error, attempts) => {
	read.mockReset().mockRejectedValue(error);
	const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
	const { result, unmount } = renderHook(() => useAiProviders(), {
		wrapper: ({ children }: { children: ReactNode }) => (
			<QueryClientProvider client={client}>{children}</QueryClientProvider>
		),
	});
	try {
		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(read).toHaveBeenCalledTimes(attempts);
		read.mockResolvedValue([]);
		await result.current.refetch();
		await waitFor(() => expect(result.current.data).toEqual([]));
		expect(read).toHaveBeenCalledTimes(attempts + 1);
	} finally {
		unmount();
		client.clear();
	}
});
