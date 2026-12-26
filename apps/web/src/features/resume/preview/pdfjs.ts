import { getDocument, GlobalWorkerOptions, PDFWorker } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createWorkerLifetime } from "./worker-lifetime";

GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();

let shared: PDFWorker | undefined;
let documents = 0;
const lifetime = createWorkerLifetime(() => {
	shared?.destroy();
	shared = undefined;
});

export type PdfLoadingTask = Pick<ReturnType<typeof getDocument>, "promise" | "destroy">;
type Options = Omit<NonNullable<Parameters<typeof getDocument>[0]>, "worker">;

function acquire() {
	if (!shared || shared.destroyed) shared = new PDFWorker();
	lifetime.busy();
	documents++;
	return shared;
}

function release() {
	if (--documents === 0) lifetime.idle();
}

/** Start the reader alongside the PDF renderer. An abandoned render must still let the worker retire. */
export async function preparePdfReader() {
	const worker = acquire();
	try {
		await worker.promise;
	} catch (error) {
		if (shared === worker) {
			worker.destroy();
			shared = undefined;
		}
		throw error;
	} finally {
		release();
	}
}

/**
 * Reuse one worker across previews, attachments and thumbnails. A supplied worker outlives PDF.js's
 * loading task, so only retire it once the last document has finished tearing down.
 */
export function openPdfDocument(options: Options): PdfLoadingTask {
	const worker = acquire();
	try {
		const task = getDocument({ ...options, worker });
		let destruction: Promise<void> | undefined;
		return {
			promise: task.promise,
			// Cancellation, a failed load and unmount may all release the same task.
			destroy: () => (destruction ??= task.destroy().finally(release)),
		};
	} catch (error) {
		release();
		throw error;
	}
}

export { AnnotationMode, RenderingCancelledException, TextLayer } from "pdfjs-dist/legacy/build/pdf.mjs";
