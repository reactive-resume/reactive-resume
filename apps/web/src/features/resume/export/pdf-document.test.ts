import type { PdfWorkerRequest } from "./pdf-document";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";

const mocks = vi.hoisted(() => ({ renderHere: vi.fn() }));
vi.mock("@reactive-resume/pdf/browser", () => ({ createResumePdfBlob: mocks.renderHere }));

const pageMap = { pages: [{ width: 595, height: 842 }], nodes: [] };

/** Stands in for the browser's Worker: `reply` decides what it sends back for each request. */
function stubWorker(reply: (request: PdfWorkerRequest, worker: EventTarget) => void) {
	const terminate = vi.fn();
	class FakeWorker extends EventTarget {
		postMessage(request: PdfWorkerRequest) {
			queueMicrotask(() => reply(request, this));
		}
		terminate = terminate;
	}
	vi.stubGlobal("Worker", FakeWorker);
	return terminate;
}

beforeEach(() => {
	vi.resetModules();
	mocks.renderHere.mockReset();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("createResumePdfBlob", () => {
	it("releases a preloaded renderer when the visit ends before the first render", async () => {
		vi.useFakeTimers();
		const reply = vi.fn();
		const terminate = stubWorker(reply);
		const { preparePdfRenderer } = await import("./pdf-document");
		preparePdfRenderer();
		preparePdfRenderer();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(reply).not.toHaveBeenCalled();
		expect(terminate).toHaveBeenCalledOnce();
	});

	it("keeps a visible thumbnail renderer warm but releases it when the tab stays hidden", async () => {
		vi.useFakeTimers();
		const tab = Object.assign(new EventTarget(), { hidden: false });
		vi.stubGlobal("document", tab);
		const terminate = stubWorker(({ id }, worker) => {
			worker.dispatchEvent(new MessageEvent("message", { data: { id, blob: new Blob(["PDF"]) } }));
		});
		const { createResumePdfBlob } = await import("./pdf-document");
		await createResumePdfBlob(sampleResumeData, undefined, { previewOnly: true });
		vi.advanceTimersByTime(10_000);
		expect(terminate).not.toHaveBeenCalled();
		tab.hidden = true;
		tab.dispatchEvent(new Event("visibilitychange"));
		vi.advanceTimersByTime(12_000);
		expect(terminate).toHaveBeenCalledOnce();
		vi.advanceTimersByTime(30_000);
		expect(terminate).toHaveBeenCalledOnce();
	});

	it("retires the renderer between bursts, never during a pending render", async () => {
		vi.useFakeTimers();
		const workers = new Set<EventTarget>();
		const terminate = stubWorker(({ id }, worker) => {
			workers.add(worker);
			setTimeout(
				() => worker.dispatchEvent(new MessageEvent("message", { data: { id, blob: new Blob(["PDF"]) } })),
				40_000,
			);
		});
		const { createResumePdfBlob } = await import("./pdf-document");
		const first = createResumePdfBlob(sampleResumeData);
		await vi.advanceTimersByTimeAsync(40_000);
		await first;
		const second = createResumePdfBlob(sampleResumeData);
		await vi.advanceTimersByTimeAsync(40_000);
		await second;
		expect(workers.size).toBe(1);
		expect(terminate).not.toHaveBeenCalled();
		vi.advanceTimersByTime(30_000);
		expect(terminate).toHaveBeenCalledOnce();
		const third = createResumePdfBlob(sampleResumeData);
		await vi.advanceTimersByTimeAsync(40_000);
		await third;
		expect(workers.size).toBe(2);
	});

	it("captures the instance mirror in worker messages and preserves it when falling back to the main thread", async () => {
		const blob = new Blob(["%PDF"], { type: "application/pdf" });
		mocks.renderHere.mockResolvedValue(blob);
		const { configureFontMirror } = await import("@/libs/font-source");
		configureFontMirror("https://fonts.example/first");
		stubWorker((request, worker) => {
			expect(request.fontMirrorUrl).toBe("https://fonts.example/first");
			configureFontMirror("https://fonts.example/second");
			worker.dispatchEvent(new Event("error"));
		});
		const { createResumePdfBlob } = await import("./pdf-document");
		await createResumePdfBlob(sampleResumeData);
		expect(mocks.renderHere).toHaveBeenCalledWith(
			expect.objectContaining({ fontMirrorUrl: "https://fonts.example/first" }),
		);
		await createResumePdfBlob(sampleResumeData);
		expect(mocks.renderHere).toHaveBeenLastCalledWith(
			expect.objectContaining({ fontMirrorUrl: "https://fonts.example/second" }),
		);
	});
	it("keeps previews distinct from downloads through the worker and its fallback", async () => {
		mocks.renderHere.mockResolvedValue(new Blob(["%PDF"]));
		stubWorker((request, worker) => {
			expect(request.previewOnly).toBe(true);
			expect(request.includePageMap).toBe(false);
			worker.dispatchEvent(new Event("error"));
		});
		const { createResumePdfBlob } = await import("./pdf-document");
		await createResumePdfBlob(sampleResumeData, undefined, { previewOnly: true });
		expect(mocks.renderHere).toHaveBeenLastCalledWith(expect.objectContaining({ previewOnly: true }));
		expect(mocks.renderHere.mock.lastCall?.[0].onPageMap).toBeUndefined();
		await createResumePdfBlob(sampleResumeData);
		expect(mocks.renderHere).toHaveBeenLastCalledWith(expect.objectContaining({ previewOnly: false }));
		expect(mocks.renderHere.mock.lastCall?.[0].onPageMap).toBeUndefined();
	});
	it("requests element boxes for the interactive editor and passes them back to Fit", async () => {
		const blob = new Blob(["%PDF"]);
		stubWorker(({ id, includePageMap }, worker) => {
			worker.dispatchEvent(
				new MessageEvent("message", { data: { id, blob, pageMap: includePageMap ? pageMap : undefined } }),
			);
		});
		const { createResumePdfBlob, renderEditorPreview } = await import("./pdf-document");
		const onPageMap = vi.fn();
		expect((await renderEditorPreview(sampleResumeData, false)).pageMap).toEqual(pageMap);
		await createResumePdfBlob(sampleResumeData, undefined, { previewOnly: true, onPageMap });
		expect(onPageMap).toHaveBeenCalledWith(pageMap);
	});
	it("renders on the main thread when the worker can't start", async () => {
		const blob = new Blob(["%PDF"], { type: "application/pdf" });
		mocks.renderHere.mockImplementation(({ onPageMap }) => {
			onPageMap?.(pageMap);
			return Promise.resolve(blob);
		});
		stubWorker((_request, worker) => worker.dispatchEvent(new Event("error")));
		const { createResumePdfBlob } = await import("./pdf-document");
		const onPageMap = vi.fn();

		await expect(createResumePdfBlob(sampleResumeData, undefined, { onPageMap })).resolves.toBe(blob);
		expect(onPageMap).toHaveBeenCalledWith(pageMap);
		// Later renders skip the broken worker.
		await createResumePdfBlob(sampleResumeData);
		expect(mocks.renderHere).toHaveBeenCalledTimes(2);
	});
});
