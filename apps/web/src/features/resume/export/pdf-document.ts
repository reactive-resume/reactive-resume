import type { RenderInput, Rendered } from "./render";
import type { PageMap } from "@reactive-resume/pdf/page-map";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { createWorkerLifetime } from "../preview/worker-lifetime";
import { getFontMirrorUrl } from "@/libs/font-source";

type CreateResumePdfBlobExtras = {
	/** Skip export-only work for previews. Never pass this when saving or printing a file. */
	previewOnly?: boolean;
	/** Receives the page map (header, section and item boxes) of this render; used by the editor canvas. */
	onPageMap?: (pageMap: PageMap) => void;
	/** Receives the characters no font could draw (they print as "?"); not called when every character rendered. */
	onLostCharacters?: (characters: string[]) => void;
};

export type PdfWorkerRequest = RenderInput & { id: number };
export type PdfWorkerResponse =
	| ({ id: number } & Rendered)
	// `cause` survives the worker boundary so callers can still tell text loss apart (see `getReadableErrorMessage`).
	| { id: number; error: string; cause: string | undefined };

/** The same render on the main thread: where workers aren't available, or the worker failed to start. */
const renderHere = async (input: RenderInput) => (await import("./render")).renderResumePdf(input);

type Pending = { input: RenderInput; resolve(value: Rendered): void; reject(error: Error): void };

// ponytail: one worker renders in order, so a preview can wait behind one thumbnail (~0.25 s); a second worker
// for thumbnails costs another engine and font set in memory.
let worker: Worker | null | undefined;
let nextId = 0;
const pending = new Map<number, Pending>();
// WebAssembly retains its high-water memory and the loaded fonts for the worker's lifetime.
const lifetime = createWorkerLifetime(() => {
	worker?.terminate();
	worker = undefined;
});

function getWorker(): Worker | null {
	if (worker !== undefined) return worker;
	worker = null;
	if (typeof Worker === "undefined") return worker;
	try {
		worker = new Worker(new URL("./pdf.worker.ts", import.meta.url), { type: "module", name: "resume-pdf" });
	} catch {
		return worker;
	}
	worker.addEventListener("message", ({ data: response }: MessageEvent<PdfWorkerResponse>) => {
		const request = pending.get(response.id);
		if (!request) return;
		pending.delete(response.id);
		if (pending.size === 0) lifetime.idle();
		if ("error" in response) request.reject(new Error(response.error, { cause: response.cause }));
		else request.resolve(response);
	});
	// Every render is caught inside the worker, so an error here means it couldn't start: render here instead.
	worker.addEventListener("error", (event) => {
		if (worker !== event.currentTarget) return;
		lifetime.cancel();
		worker?.terminate();
		worker = null;
		for (const request of pending.values()) renderHere(request.input).then(request.resolve, request.reject);
		pending.clear();
	});
	return worker;
}

/** An editor with a document can start the renderer while its canvas code is still loading. */
export function preparePdfRenderer() {
	if (worker === undefined && getWorker()) {
		lifetime.busy();
		lifetime.idle();
	}
}

function render(input: RenderInput): Promise<Rendered> {
	const target = getWorker();
	if (!target) return renderHere(input);
	lifetime.busy();
	const id = ++nextId;
	return new Promise((resolve, reject) => {
		pending.set(id, { input, resolve, reject });
		try {
			target.postMessage({ ...input, id } satisfies PdfWorkerRequest);
		} catch (error) {
			pending.delete(id);
			if (pending.size === 0) lifetime.idle();
			reject(error);
		}
	});
}

/** Editor previews consume the page map and missing glyphs alongside the file. */
export function renderEditorPreview(data: ResumeData, includeCoverLetterHeader: boolean) {
	return render({
		data,
		includePageMap: true,
		renderOptions: includeCoverLetterHeader ? { includeCoverLetterHeader } : undefined,
		previewOnly: true,
		fontMirrorUrl: getFontMirrorUrl(),
	});
}

export const createResumePdfBlob = async (
	data: ResumeData,
	renderOptions?: RenderInput["renderOptions"],
	{ onPageMap, onLostCharacters, previewOnly = false }: CreateResumePdfBlobExtras = {},
) => {
	const { blob, pageMap, lostCharacters } = await render({
		data,
		includePageMap: Boolean(onPageMap),
		renderOptions,
		previewOnly,
		fontMirrorUrl: getFontMirrorUrl(),
	});
	if (pageMap) onPageMap?.(pageMap);
	if (lostCharacters) onLostCharacters?.(lostCharacters);
	return blob;
};
