// @vitest-environment happy-dom

import { act, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { PdfCanvasDocument, PdfCanvasPage } from "./pdf-canvas";
import { openPdfDocument } from "./pdfjs";

vi.mock("./pdfjs", () => ({
	AnnotationMode: { DISABLE: 0 },
	RenderingCancelledException: Error,
	openPdfDocument: vi.fn(),
}));

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function mountPage() {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	let notify!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
	const created = vi.fn();
	const disconnect = vi.fn();
	const unobserve = vi.fn();
	vi.stubGlobal(
		"IntersectionObserver",
		class {
			constructor(callback: typeof notify) {
				created();
				notify = callback;
			}
			observe() {}
			unobserve = unobserve;
			disconnect = disconnect;
		},
	);
	const context = { drawImage: vi.fn() };
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
	const page = {
		getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
		render: vi.fn((_options: { canvas: HTMLCanvasElement }) => ({ promise: Promise.resolve(), cancel: vi.fn() })),
		cleanup: vi.fn(),
	};
	const document = { getPage: vi.fn(async () => page) };
	const ready = vi.fn();
	const size = { width: 600, height: 800 };
	const tree = (scale: number, suspended = false) => (
		<I18nProvider i18n={i18n}>
			<PdfCanvasPage
				document={suspended ? null : (document as never)}
				pageSize={size}
				pageNumber={2}
				pageScale={scale}
				totalPages={4}
				showPageNumbers={false}
				onReady={ready}
				renderOverlay={(near) => (
					<>
						<button type="button">Issue</button>
						{near && <span data-overlay />}
					</>
				)}
			/>
		</I18nProvider>
	);
	const view = render(tree(1));
	const canvas = view.container.querySelector("canvas");
	if (!canvas) throw new Error("Expected the page canvas");
	return {
		page,
		document,
		ready,
		canvas,
		intersect: (near: boolean) => act(() => notify([{ target: canvas, isIntersecting: near }])),
		notify,
		created,
		unobserve,
		mountAnother: () => render(tree(1)),
		disconnect,
		context,
		suspend: () => view.rerender(tree(1, true)),
		resume: () => view.rerender(tree(1)),
		resize: () => view.rerender(tree(0.5)),
		unmount: view.unmount,
	};
}

it("keeps the page tree across long tab switches and leaves a short switch alone", async () => {
	vi.useFakeTimers();
	const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	const change = (value: boolean) => {
		hidden.mockReturnValue(value);
		act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
		});
	};
	const destroy = vi.fn(async () => {});
	vi.mocked(openPdfDocument).mockReturnValue({ destroy, promise: Promise.resolve({ numPages: 4 } as never) });
	const view = render(
		<PdfCanvasDocument file={new Blob(["sample"])}>
			{(pdf, count) => <span data-ready={Boolean(pdf)}>{count}</span>}
		</PdfCanvasDocument>,
	);
	await act(() => vi.advanceTimersByTimeAsync(0));
	const pages = view.container.firstElementChild;
	expect(pages?.textContent).toBe("4");
	change(true);
	await act(() => vi.advanceTimersByTimeAsync(3_000));
	change(false);
	await act(() => vi.advanceTimersByTimeAsync(20_000));
	expect(destroy).not.toHaveBeenCalled();
	expect(openPdfDocument).toHaveBeenCalledOnce();

	change(true);
	await act(() => vi.advanceTimersByTimeAsync(20_000));
	expect(destroy).toHaveBeenCalledOnce();
	expect(pages?.getAttribute("data-ready")).toBe("false");
	expect(pages?.textContent).toBe("4");
	change(false);
	await act(() => vi.advanceTimersByTimeAsync(0));
	expect(view.container.firstElementChild).toBe(pages);
	expect(pages?.getAttribute("data-ready")).toBe("true");
	expect(openPdfDocument).toHaveBeenCalledTimes(2);
	change(true);
	view.unmount();
	await act(() => vi.advanceTimersByTimeAsync(20_000));
	expect(destroy).toHaveBeenCalledTimes(2);
	expect(openPdfDocument).toHaveBeenCalledTimes(2);
});

it("preserves visible pixels on suspension and repaints only evicted pages", async () => {
	const { page, canvas, intersect, suspend, resume, unmount } = mountPage();
	intersect(true);
	await waitFor(() => expect(page.cleanup).toHaveBeenCalledOnce());
	const rect = vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 600, 800));
	suspend();
	expect(canvas.width).toBe(1200);
	resume();
	expect(canvas.width).toBe(1200);
	expect(page.render).toHaveBeenCalledOnce();

	rect.mockReturnValue(new DOMRect(100, window.innerHeight + 10, 600, 800));
	suspend();
	expect(canvas.width).toBe(0);
	expect(canvas.parentElement?.style.height).toBe("800px");
	resume();
	await waitFor(() => expect(page.cleanup).toHaveBeenCalledTimes(2));
	expect(canvas.width).toBe(1200);
	unmount();
});

it("keeps distant pages sized, draws nearby pages directly and releases their bitmaps on departure", async () => {
	const { page, document, ready, canvas, intersect, disconnect, unmount } = mountPage();
	intersect(false);
	expect(ready).toHaveBeenCalledOnce();
	expect(document.getPage).not.toHaveBeenCalled();
	expect(canvas.width).toBe(0);
	expect(canvas.parentElement?.style.height).toBe("800px");
	expect(canvas.parentElement?.querySelector("button")?.textContent).toBe("Issue");
	expect(canvas.parentElement?.querySelector("[data-overlay]")).toBeNull();

	intersect(true);
	await waitFor(() => expect(page.cleanup).toHaveBeenCalledOnce());
	expect(canvas.width).toBe(1200);
	expect(page.render.mock.calls[0]?.[0].canvas).toBe(canvas);
	expect(canvas.parentElement?.querySelector("[data-overlay]")).toBeTruthy();
	intersect(false);
	expect(canvas.width).toBe(0);
	expect(canvas.height).toBe(0);
	expect(canvas.parentElement?.querySelector("[data-overlay]")).toBeNull();

	intersect(true);
	await waitFor(() => expect(page.cleanup).toHaveBeenCalledTimes(2));
	expect(canvas.width).toBe(1200);
	unmount();
	expect(canvas.width).toBe(0);
	expect(disconnect).toHaveBeenCalledOnce();
});

it("holds the previous bitmap during zoom and frees the temporary resize buffer after copying", async () => {
	const { page, canvas, intersect, resize, context, unmount } = mountPage();
	intersect(true);
	await waitFor(() => expect(page.cleanup).toHaveBeenCalledOnce());
	resize();
	expect(canvas.width).toBe(1200);
	await waitFor(() => expect(context.drawImage).toHaveBeenCalledOnce());
	expect(canvas.width).toBe(600);
	const buffer = page.render.mock.calls[1]?.[0].canvas;
	expect(buffer).not.toBe(canvas);
	expect(buffer?.width).toBe(0);
	unmount();
});

it("shares an observer across preview layers and removes each canvas independently", async () => {
	const first = mountPage();
	const second = first.mountAnother();
	const canvas = second.container.querySelector("canvas");
	if (!canvas) throw new Error("Expected a second page canvas");
	expect(first.created).toHaveBeenCalledOnce();
	act(() =>
		first.notify([
			{ target: first.canvas, isIntersecting: true },
			{ target: canvas, isIntersecting: false },
		]),
	);
	await waitFor(() => expect(first.page.cleanup).toHaveBeenCalledOnce());
	expect(first.canvas.width).toBe(1200);
	expect(canvas.width).toBe(0);

	first.unmount();
	expect(first.unobserve).toHaveBeenCalledWith(first.canvas);
	expect(first.disconnect).not.toHaveBeenCalled();
	act(() =>
		first.notify([
			{ target: first.canvas, isIntersecting: true },
			{ target: canvas, isIntersecting: true },
		]),
	);
	await waitFor(() => expect(first.page.cleanup).toHaveBeenCalledTimes(2));
	expect(first.canvas.width).toBe(0);
	expect(canvas.width).toBe(1200);
	second.unmount();
	expect(first.unobserve).toHaveBeenCalledWith(canvas);
	expect(first.disconnect).toHaveBeenCalledOnce();
	expect(canvas.width).toBe(0);
});
