// @vitest-environment happy-dom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ResumeThumbnail } from "./resume-thumbnail";

vi.hoisted(() => vi.stubGlobal("__APP_VERSION__", "test"));
const mocks = vi.hoisted(() => ({ visible: true, read: vi.fn(), store: vi.fn(), create: vi.fn() }));
vi.mock("./use-thumbnail-visibility", () => ({ useThumbnailVisibility: () => mocks.visible }));
vi.mock("@/libs/orpc/client", () => ({ orpc: {} }));
vi.mock("./thumbnail-store", () => ({ readStoredThumbnail: mocks.read, storeThumbnail: mocks.store }));
vi.mock("@/features/resume/preview/pdf-thumbnail", () => ({
	createPdfFirstPageImage: mocks.create,
	releaseThumbnailUrls: vi.fn(),
}));

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("abandons offscreen PDF work and reuses the completed image when a card returns", async () => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const queue: Array<() => void> = [];
	vi.stubGlobal("requestIdleCallback", (callback: () => void) => queue.push(callback));
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(320);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(440);
	vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
	mocks.create.mockResolvedValue(new Blob(["image"]));
	const renderPdf = vi.fn(async () => new Blob(["%PDF"]));
	const resume = { id: "test", updatedAt: new Date(), editedAt: new Date() };
	const card = () => (
		<QueryClientProvider client={client}>
			<ResumeThumbnail resume={resume} renderPdf={renderPdf} />
		</QueryClientProvider>
	);
	const { rerender, container } = render(card());
	await waitFor(() => expect(queue).toHaveLength(1));
	mocks.visible = false;
	rerender(card());
	queue.shift()?.();
	await waitFor(() => expect(client.isFetching()).toBe(0));
	expect(renderPdf).not.toHaveBeenCalled();
	mocks.visible = true;
	rerender(card());
	await waitFor(() => expect(queue).toHaveLength(1));
	queue.shift()?.();
	const image = () => container.querySelector('[style*="blob:preview"]');
	await waitFor(() => expect(image()).not.toBeNull());
	mocks.visible = false;
	rerender(card());
	expect(image()).toBeNull();
	mocks.visible = true;
	rerender(card());
	expect(image()).not.toBeNull();
	expect(renderPdf).toHaveBeenCalledTimes(1);
	expect(mocks.store).toHaveBeenCalledTimes(1);
	client.clear();
});
