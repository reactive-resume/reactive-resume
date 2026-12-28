import { requireNativeModule } from "expo";

export type PageImage = { index: number; uri: string; width: number; height: number };
export type PageOutput = "pdf" | "thumbnail" | "page" | "all";
type PdfPages = {
	/** Read the cached PDF on the native worker. "pdf" only validates and counts pages. */
	render: (uri: string, output: PageOutput, index: number) => Promise<{ pageCount: number; pages: PageImage[] }>;
};

// Resolve on first use. An import alone shouldn't load PDFKit or create a worker.
export const pdfPages: PdfPages = {
	render: (uri, output, index) => requireNativeModule<PdfPages>("PdfPages").render(uri, output, index),
};
