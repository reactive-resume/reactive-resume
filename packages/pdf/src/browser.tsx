import type { ResumeRenderOptions } from "./context";
import type { PageMap } from "./page-map";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { Template } from "@reactive-resume/schema/templates";
import wasmUrl from "@formepdf/core/pkg-web/forme_bg.wasm?url";
import * as forme from "@formepdf/core/worker";
import subsetWasmUrl from "harfbuzzjs/dist/harfbuzz-subset.wasm?url";
import { parseResumeData } from "@reactive-resume/schema/resume/data";
import { createFontPreparer, createFontSubsetter } from "./forme/font-subset";
import { createPreviewImageLoader } from "./forme/preview-image";
import { assertPdfFonts, lostCharacters, renderResume } from "./forme/render";

export type CreateResumePdfBlobOptions = {
	/** Only for transient previews. Downloads, print and file-level checks must keep export repairs. */
	previewOnly?: boolean | undefined;
	data: ResumeData;
	fontMirrorUrl?: string | undefined;
	template?: Template | undefined;
	renderOptions?: ResumeRenderOptions | undefined;
	/** Receives the header, section and item boxes of this render (see `page-map.ts`). */
	onPageMap?: ((pageMap: PageMap) => void) | undefined;
	/**
	 * Receives the characters no font in the resume could draw (`"₹" (U+20B9)`), which print as "?"; empty when
	 * Forme didn't name them. Not called when every character rendered.
	 */
	onLostCharacters?: ((characters: string[]) => void) | undefined;
};

// Keep a failed fetch out of Forme's single, permanently memoized init promise. Some static hosts
// serve WASM as ordinary binary data; only the registered MIME type supports streaming compilation.
async function compileWasm(url: string) {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`Couldn't load the PDF engine (HTTP ${response.status}).`);
	if (response.headers.get("content-type") === "application/wasm" && typeof WebAssembly.compileStreaming === "function")
		return WebAssembly.compileStreaming(response);
	return WebAssembly.compile(await response.arrayBuffer());
}

// Fonts cut to each document's characters and encoded once: whole CJK faces, which Forme encodes byte by byte on
// every render, made each render of a CJK resume take seconds (#3593). If harfbuzz can't load, fonts go whole.
let fontPreparer: Promise<ReturnType<typeof createFontPreparer>> | undefined;
const loadFontPreparer = () =>
	(fontPreparer ??= compileWasm(subsetWasmUrl)
		.then(createFontSubsetter)
		.catch(() => null)
		.then(createFontPreparer));

// The engine downloads with the first PDF, not with the app, and while that PDF's fonts download.
let engine: Promise<void> | undefined;
const loadEngine = () =>
	(engine ??= compileWasm(wasmUrl)
		.then((module) => forme.init(module))
		.catch((error: unknown) => {
			// A failed download may succeed next time.
			engine = undefined;
			throw error;
		}));

const loadPreviewImage = createPreviewImageLoader();

export const createResumePdfBlob = async ({
	onPageMap,
	onLostCharacters,
	...input
}: CreateResumePdfBlobOptions): Promise<Blob> => {
	// One parse supplies the template and its font requests while the engine loads.
	const data = parseResumeData(input.data);
	const ready = loadEngine();
	// HarfBuzz can prepare each font while the larger layout engine is still downloading.
	const fonts = loadFontPreparer();
	// A failed engine download surfaces from the render; this only keeps it from being reported unhandled.
	ready.catch(() => undefined);
	const result = await renderResume(
		{
			renderSerializedDocWithLayout: async (document) => {
				await ready;
				return forme.renderSerializedDocWithLayout(document);
			},
			prepareFont: async (bytes, text) => (await fonts)(bytes, text),
		},
		{ ...input, data, loadImage: input.previewOnly ? loadPreviewImage : undefined },
	);
	assertPdfFonts(result, input.fontMirrorUrl);
	const { pdf, warnings } = result;
	onPageMap?.(result.pageMap);
	const lost = lostCharacters(warnings);
	if (lost) onLostCharacters?.(lost);
	return new Blob([pdf as Uint8Array<ArrayBuffer>], { type: "application/pdf" });
};
