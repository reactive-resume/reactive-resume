// @vitest-environment happy-dom
import { expect, it, vi } from "vite-plus/test";
import { QueryClient } from "@tanstack/react-query";
import { documentsSearchDefaults } from "./-documents-search";
import { Route as documents } from "./documents";
import { Route as today } from "./index";
import { applicationsListQueryKey } from "@/features/applications/queries";
import { documentPageInput } from "@/features/documents/page-query";
import { orpc } from "@/libs/orpc/client";

// Keep the route options and query keys real. These checks run before either page mounts.
vi.mock("@/features/career/today", () => ({ TodayPage: () => null }));
vi.mock("@/features/documents/documents-page", () => ({ DocumentsPage: () => null }));

function navigation(board = false) {
	const queryClient = new QueryClient();
	if (board) queryClient.setQueryData(applicationsListQueryKey(), []);
	const prefetch = vi.spyOn(queryClient, "prefetchQuery").mockResolvedValue(undefined);
	return {
		prefetch,
		open(route: typeof today | typeof documents, overrides = {}) {
			route.options.beforeLoad?.({
				context: { queryClient },
				preload: false,
				cause: "enter",
				search: route === documents ? documentsSearchDefaults : {},
				...overrides,
			} as never);
			return prefetch.mock.calls.map(([options]) => options.queryKey);
		},
	};
}

it("starts just the four unconditional Today reads, following a cached board when present", () => {
	for (const board of [false, true]) {
		const { open } = navigation(board);
		const keys = open(today);
		expect(keys).toHaveLength(4);
		expect(keys).toEqual(
			expect.arrayContaining([
				orpc.documents.navigationCounts.queryKey(),
				board ? applicationsListQueryKey() : orpc.applications.agenda.queryKey({ input: { scope: "today" } }),
				orpc.career.notifications.queryKey({ input: {} }),
				orpc.documents.list.queryKey({ input: { sort: "edited", limit: 2 } }),
			]),
		);
	}
});

it("only warms the short-lived first page with the two navigation reads", () => {
	const { open, prefetch } = navigation();
	const keys = open(documents);
	const input = documentPageInput(documentsSearchDefaults, 0);
	const first = orpc.documents.page.queryKey({ input });
	expect(keys).toHaveLength(3);
	expect(keys).toEqual(
		expect.arrayContaining([
			orpc.documents.navigationCounts.queryKey(),
			orpc.applications.navigation.queryKey(),
			first,
		]),
	);
	expect(prefetch).toHaveBeenCalledWith(
		expect.objectContaining({ queryKey: first, gcTime: 30_000, staleTime: 30_000 }),
	);
});

it("leaves hovers, URL updates, searches, filters and new-document actions to the page", () => {
	const { open, prefetch } = navigation();
	for (const route of [today, documents]) {
		open(route, { preload: true });
		open(route, { cause: "stay" });
	}
	for (const filter of [
		{ q: "bio" },
		{ type: "letter" },
		{ tags: ["recent"] },
		{ sort: "name" },
		{ public: true },
		{ new: "resume" },
		{ template: "onyx" },
	]) {
		open(documents, { search: { ...documentsSearchDefaults, ...filter } });
	}
	expect(prefetch).not.toHaveBeenCalled();
});
