import type { PdfRenderer } from "@reactive-resume/api/features/documents/pdf";
import Tinypool from "tinypool";

export function createPdfRenderer(filename: URL): PdfRenderer {
	// Forme runs synchronously inside its async API. Share one engine, WASM heap and font
	// cache across exports, permitting a second job to progress while the first awaits I/O.
	const pool = new Tinypool({
		filename,
		minThreads: 0,
		maxThreads: 1,
		concurrentTasksPerWorker: 2,
		idleTimeout: 60_000,
		useAtomics: false,
		resourceLimits: { maxYoungGenerationSizeMb: 8 },
	});
	// Job failures reject their caller. The pool reports failures outside a job separately.
	pool.on("error", (error: Error) => console.error("[pdf] Worker failed", error));
	return async (input) => {
		const file: unknown = await pool.run(input);
		if (!(file instanceof File)) throw new Error("The PDF worker did not return a file.");
		return file;
	};
}
