// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const pdfjsMock = vi.hoisted(() => {
	const terminate = vi.fn();
	const launched = vi.fn();
	const page = {
		cleanup: vi.fn(),
		getViewport: vi.fn(({ scale }: { scale: number }) => ({ height: 200 * scale, width: 100 * scale })),
		render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
	};

	const pdfDocument = {
		getPage: vi.fn(async () => page),
		numPages: 1,
	};

	const loadingTask = {
		destroy: vi.fn(async () => {}),
		promise: Promise.resolve(pdfDocument),
	};

	return {
		terminate,
		launched,
		createObjectURL: vi.fn(() => "blob:thumbnail"),
		legacyModule: {
			AnnotationMode: { DISABLE: 0 },
			getDocument: vi.fn(() => loadingTask),
			GlobalWorkerOptions: {} as { workerSrc?: string },
			PDFWorker: class PDFWorker {
				constructor() {
					launched();
				}
				promise = Promise.resolve();
				destroyed = false;
				destroy = terminate;
			},
			RenderingCancelledException: class RenderingCancelledException extends Error {},
		},
		loadingTask,
		page,
		pdfDocument,
	};
});

vi.mock("pdfjs-dist", () => {
	throw new Error("Modern pdfjs-dist runtime should not be imported by browser preview code.");
});

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => pdfjsMock.legacyModule);

describe("PDF.js browser entrypoints", () => {
	beforeEach(() => {
		delete pdfjsMock.legacyModule.GlobalWorkerOptions.workerSrc;
		pdfjsMock.legacyModule.getDocument.mockClear();
		pdfjsMock.loadingTask.destroy.mockClear();
		pdfjsMock.pdfDocument.getPage.mockClear();
		pdfjsMock.page.cleanup.mockClear();
		pdfjsMock.page.getViewport.mockClear();
		pdfjsMock.page.render.mockClear();
		pdfjsMock.createObjectURL.mockClear();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("keeps the shared worker alive through concurrent loads, teardown and reuse, then retires it", async () => {
		vi.useFakeTimers();
		const { openPdfDocument, preparePdfReader } = await import("./pdfjs");
		await preparePdfReader();
		expect(pdfjsMock.launched).toHaveBeenCalledOnce();
		expect(pdfjsMock.legacyModule.getDocument).not.toHaveBeenCalled();
		const a = openPdfDocument({ data: new Uint8Array(1) });
		const b = openPdfDocument({ data: new Uint8Array(1) });
		expect(pdfjsMock.launched).toHaveBeenCalledOnce();
		await Promise.all([a.destroy(), a.destroy()]);
		vi.advanceTimersByTime(60_000);
		expect(pdfjsMock.terminate).not.toHaveBeenCalled();
		expect(pdfjsMock.loadingTask.destroy).toHaveBeenCalledOnce();
		await b.destroy();
		vi.advanceTimersByTime(15_000);
		const c = openPdfDocument({ data: new Uint8Array(1) });
		vi.advanceTimersByTime(60_000);
		expect(pdfjsMock.terminate).not.toHaveBeenCalled();
		await c.destroy();
		vi.advanceTimersByTime(30_000);
		expect(pdfjsMock.terminate).toHaveBeenCalledOnce();
	});

	it("cancels obsolete thumbnail rasterization and releases the PDF loading task", async () => {
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
		vi.spyOn(URL, "createObjectURL").mockImplementation(pdfjsMock.createObjectURL);
		let rejectRender!: (error: Error) => void;
		const promise = new Promise<never>((_resolve, reject) => {
			rejectRender = reject;
		});
		const cancel = vi.fn(() => rejectRender(new pdfjsMock.legacyModule.RenderingCancelledException("cancelled")));
		pdfjsMock.page.render.mockReturnValueOnce({ promise, cancel });
		const controller = new AbortController();
		const { createPdfFirstPageImage } = await import("./pdf-thumbnail");
		const pending = createPdfFirstPageImage(
			Promise.resolve(new Blob(["%PDF"])),
			{ width: 600, height: 900 },
			controller.signal,
		);
		const outcome = Promise.allSettled([pending]);
		await vi.waitFor(() => expect(pdfjsMock.page.render).toHaveBeenCalledTimes(1));
		try {
			controller.abort();
			expect(cancel).toHaveBeenCalledTimes(1);
		} finally {
			rejectRender(new DOMException("cancelled", "AbortError"));
			expect(await outcome).toMatchObject([{ status: "rejected", reason: { name: "AbortError" } }]);
		}
		expect(pdfjsMock.loadingTask.destroy).toHaveBeenCalledTimes(1);
		expect(pdfjsMock.createObjectURL).not.toHaveBeenCalled();
	});
});
