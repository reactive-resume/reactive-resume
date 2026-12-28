import type { PageRenderRequest } from "@/render/page-renderer";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { act, render } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Text } from "react-native";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { RENDER_SETTLE_MS, useRenderedPage } from "./document";

let mockScope = "account";
let mockFocused = true;
const mockRender = jest.fn(async ({ id, page, output }: PageRenderRequest) => ({
	pdfFile: `${mockScope}/${id}/${output === "thumbnail" ? "band" : page}`,
	pageCount: 2,
	pages: [],
	stale: false,
}));
jest.mock("expo-router", () => ({ useIsFocused: () => mockFocused }));
jest.mock("@/data", () => ({ useDataBackend: () => ({ scope: mockScope, backend: { kind: "real" } }) }));
jest.mock("../shared/document", () => ({}));
jest.mock("@/ui", () => ({}));
jest.mock("@/render/page-renderer", () => ({
	pageRenderer: { render: (request: PageRenderRequest) => mockRender(request) },
}));

type Props = { data?: ResumeData; id?: string; page?: number; output?: "thumbnail" | "page" };
function Preview({ data = defaultResumeData, id = "document", page = 0, output = "page" }: Props) {
	const result = useRenderedPage({ kind: "resume", id, revision: 1, data, output, page });
	return <Text>{result.data?.pdfFile ?? "empty"}</Text>;
}
function screen(client: QueryClient, props: Props) {
	return (
		<QueryClientProvider client={client}>
			<Preview {...props} />
		</QueryClientProvider>
	);
}
const tick = (ms: number) =>
	act(async () => {
		await jest.advanceTimersByTimeAsync(ms);
	});

beforeEach(() => {
	mockFocused = true;
	mockScope = "account";
	mockRender.mockClear();
	jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

test("first-page transition can use only the thumbnail belonging to the same immutable draft", async () => {
	const client = new QueryClient();
	const band = await render(screen(client, { output: "thumbnail" }));
	await tick(5);
	expect(band.getByText("account/document/band")).toBeTruthy();
	await band.unmount();
	const other = await render(screen(client, { data: structuredClone(defaultResumeData) }));
	expect(other.queryByText("account/document/band")).toBeNull();
	await other.unmount();
	const full = await render(screen(client, {}));
	expect(full.getByText("account/document/band")).toBeTruthy();
	await tick(5);
	expect(full.getByText("account/document/0")).toBeTruthy();
	await full.unmount();
	client.clear();
});

test("first open and page turns are immediate, only draft edits reset the debounce", async () => {
	const client = new QueryClient();
	const view = await render(screen(client, {}));
	expect(mockRender).toHaveBeenCalledTimes(1);
	await tick(5);
	expect(view.getByText("account/document/0")).toBeTruthy();
	await view.rerender(screen(client, { page: 1 }));
	expect(mockRender).toHaveBeenCalledTimes(2);
	await tick(5);
	expect(view.getByText("account/document/1")).toBeTruthy();
	const edit = structuredClone(defaultResumeData);
	edit.basics.name = "An intermediate draft";
	await view.rerender(screen(client, { page: 1, data: edit }));
	await tick(500);
	const latest = structuredClone(edit);
	latest.basics.name = "Current document";
	await view.rerender(screen(client, { page: 1, data: latest }));
	await tick(500);
	// Unrelated parent render with a new object enclosing the same immutable draft.
	await view.rerender(screen(client, { page: 1, data: latest }));
	await tick(RENDER_SETTLE_MS - 501);
	expect(mockRender).toHaveBeenCalledTimes(2);
	await tick(1);
	expect(mockRender).toHaveBeenCalledTimes(3);
	expect(mockRender).toHaveBeenLastCalledWith(expect.objectContaining({ data: latest, page: 1 }));
	for (const entry of client.getQueryCache().getAll()) {
		expect(entry.queryHash).not.toMatch(/basics|Current document/);
		expect(entry.meta?.persist).toBe(false);
	}
	await view.unmount();
	client.clear();
});

test("hidden views skip work and switching documents or accounts cannot show the old page", async () => {
	const client = new QueryClient();
	mockFocused = false;
	const view = await render(screen(client, {}));
	await tick(1000);
	expect(mockRender).not.toHaveBeenCalled();
	mockFocused = true;
	await view.rerender(screen(client, {}));
	await tick(5);
	expect(view.getByText("account/document/0")).toBeTruthy();
	await view.rerender(screen(client, { id: "different" }));
	expect(view.queryByText("account/document/0")).toBeNull();
	await tick(5);
	expect(view.getByText("account/different/0")).toBeTruthy();
	mockScope = "other";
	await view.rerender(screen(client, { id: "different" }));
	expect(view.queryByText("account/different/0")).toBeNull();
	await tick(5);
	expect(view.getByText("other/different/0")).toBeTruthy();
	await view.unmount();
	client.clear();
});

test("returning to a preview after a hidden edit fetches only the latest draft, immediately", async () => {
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: 0 } } });
	const view = await render(screen(client, {}));
	await tick(5);
	mockFocused = false;
	const latest = structuredClone(defaultResumeData);
	latest.basics.name = "Last edit";
	await view.rerender(screen(client, { data: latest }));
	await tick(RENDER_SETTLE_MS + 1);
	expect(mockRender).toHaveBeenCalledTimes(1);
	mockFocused = true;
	await view.rerender(screen(client, { data: latest }));
	expect(mockRender).toHaveBeenCalledTimes(2);
	expect(mockRender).toHaveBeenLastCalledWith(expect.objectContaining({ data: latest }));
	await tick(RENDER_SETTLE_MS + 1);
	expect(mockRender).toHaveBeenCalledTimes(2);
	await view.unmount();
	client.clear();
});
