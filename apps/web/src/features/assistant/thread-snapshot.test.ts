import { expect, it, vi } from "vite-plus/test";
import { QueryClient } from "@tanstack/react-query";
import { threadSnapshotOptions } from "./thread-snapshot";

const read = vi.hoisted(() => vi.fn(async () => ({ messages: [{ id: "fresh" }] })));

vi.mock("@/libs/orpc/client", () => ({
	orpc: {
		agent: {
			threads: {
				get: {
					queryOptions: ({ input }: { input: { id: string } }) => ({ queryKey: ["thread", input.id], queryFn: read }),
				},
			},
		},
	},
}));

it("shares the opening response and its age, then checks a newer revision separately", async () => {
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
	const opened = { messages: [{ id: "original" }] };
	const fetchedAt = Date.now() - 3000;
	client.setQueryData(["thread", "one"], opened, { updatedAt: fetchedAt });
	const options = (revision: number) => {
		const query = threadSnapshotOptions(client, "one", opened.messages, (at) => at >= revision);
		return { ...query, queryKey: [...query.queryKey, "history", revision] };
	};
	const first = options(fetchedAt);
	expect(await client.fetchQuery(first)).toBe(opened);
	expect(client.getQueryState(first.queryKey)?.dataUpdatedAt).toBe(fetchedAt);
	expect(read).not.toHaveBeenCalled();
	expect(await client.fetchQuery(options(fetchedAt + 1))).toEqual({ messages: [{ id: "fresh" }] });
	expect(read).toHaveBeenCalledTimes(1);
	expect(client.getQueryData(["thread", "one"])).toBe(opened);
	client.clear();
});

it("does not reuse another transcript or an invalidated opening read", async () => {
	const client = new QueryClient();
	const opened = { messages: [{ id: "one" }] };
	client.setQueryData(["thread", "one"], opened);
	const options = (messages: typeof opened.messages) => threadSnapshotOptions(client, "one", messages, () => true);
	expect(options([...opened.messages]).initialData()).toBeUndefined();
	await client.invalidateQueries({ queryKey: ["thread"] });
	expect(options(opened.messages).initialData()).toBeUndefined();
	client.clear();
});
