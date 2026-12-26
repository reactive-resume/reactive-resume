import type { CreateResumePdfFileOptions } from "@reactive-resume/pdf/server";

export type PdfRenderer = (input: CreateResumePdfFileOptions) => Promise<File>;

let renderer: PdfRenderer = async (input) => {
	const { createResumePdfFile } = await import("@reactive-resume/pdf/server");
	return createResumePdfFile(input);
};

/** Standalone Node can move the CPU-bound layout off its HTTP event loop. */
export function configurePdfRenderer(render: PdfRenderer) {
	renderer = render;
}

export const renderPdf: PdfRenderer = (input) => renderer(input);
