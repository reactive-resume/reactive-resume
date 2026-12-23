import type { ResumeRenderOptions } from "./context";
import type { FormeEngine } from "./forme/render";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { Template } from "@reactive-resume/schema/templates";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as forme from "@formepdf/core";
import { parseResumeData } from "@reactive-resume/schema/resume/data";
import { createFontPreparer, createFontSubsetter } from "./forme/font-subset";
import { configureFontReader } from "./forme/fonts";
import { loadServerImage } from "./forme/images.node.ts";
import { assertPdfFonts, renderResume } from "./forme/render";

// The `.ts` matters: Node reads a bare `.node` ending as a native addon, so dev (tsx) can't resolve it without one.
export { configureOwnPictureReader } from "./forme/images.node.ts";

export type CreateResumePdfFileOptions = {
	data: ResumeData;
	filename: string;
	template?: Template | undefined;
	renderOptions?: ResumeRenderOptions | undefined;
	/** Operator-configured app origin; only its public picture upload paths may use private addresses. */
	uploadOrigin?: string | undefined;
};

let compiledSubsetter: WebAssembly.Module | undefined;

/** Workerd accepts only precompiled Wasm. Share finished fonts within a fraction of the 128 MB isolate budget. */
export function configureWorkerPdf(wasm: WebAssembly.Module, request: () => object | undefined) {
	compiledSubsetter = wasm;
	// Two Noto Sans SC faces and their Latin fallbacks use just under 23 MiB together.
	configureFontReader(undefined, { request, cacheBytes: 24 * 1024 * 1024 });
}

// Fonts cut to each document's characters, as in the browser (#3593): Forme takes every font as base64 in the JSON
// of each layout pass, so whole CJK faces cost seconds and hundreds of megabytes per export. If harfbuzz can't
// load, fonts go whole as before.
let engine: FormeEngine | undefined;
let loading: Promise<FormeEngine> | undefined;

function getEngine() {
	return (
		engine ??
		(loading ??= createEngine()
			.then((value) => {
				engine = value;
				return value;
			})
			.finally(() => {
				loading = undefined;
			}))
	);
}

async function createEngine(): Promise<FormeEngine> {
	try {
		// A built server carries the file beside its bundle (a Vercel Function has no node_modules entry for a file
		// that is only read). From source, and in tests, it comes from the package.
		const wasm =
			compiledSubsetter ??
			(await readFile(new URL("./wasm/harfbuzz-subset.wasm", import.meta.url)).catch(() =>
				readFile(fileURLToPath(import.meta.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm"))),
			));
		return {
			renderSerializedDocWithLayout: forme.renderSerializedDocWithLayout,
			prepareFont: createFontPreparer(await createFontSubsetter(wasm)),
		};
	} catch (error) {
		console.warn("[pdf] Font subsetting is unavailable; PDFs render from whole fonts.", {
			name: error instanceof Error ? error.name : "Unknown",
		});
		return forme;
	}
}

/** Creates a server PDF using deployment font mirroring and the server image reader. */
export const createResumePdfFile = async ({
	filename,
	uploadOrigin,
	...input
}: CreateResumePdfFileOptions): Promise<File> => {
	const result = await renderResume(await getEngine(), {
		...input,
		data: parseResumeData(input.data),
		loadImage: (source) => loadServerImage(source, uploadOrigin),
		webFontBaseUrl: process.env.WEB_FONT_BASE_URL,
		fontMirrorUrl: process.env.FONT_MIRROR_URL,
	});
	// Characters no font can draw print as "?" rather than failing the file; the editor names them.
	assertPdfFonts(result, process.env.FONT_MIRROR_URL);
	return new File([result.pdf as Uint8Array<ArrayBuffer>], filename, { type: "application/pdf" });
};
