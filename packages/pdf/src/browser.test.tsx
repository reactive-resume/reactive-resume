import type { FormeEngine } from "./forme/render";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";

const rendered = {
	pdf: new TextEncoder().encode("%PDF"),
	pageMap: { pages: [], nodes: [] },
	layout: { pages: [] },
	missingFonts: [] as string[],
	warnings: [],
};
const renderResume = vi.hoisted(() => vi.fn<(engine: FormeEngine) => Promise<typeof rendered>>());

vi.mock("./forme/render", async (importOriginal) => ({
	...(await importOriginal<typeof import("./forme/render")>()),
	renderResume,
}));
vi.mock("@formepdf/core/worker", () => ({ init: vi.fn(async () => {}), renderSerializedDocWithLayout: vi.fn() }));

afterEach(() => {
	renderResume.mockReset();
	vi.unstubAllGlobals();
	vi.resetModules();
});

describe("createResumePdfBlob", () => {
	it("prepares fonts during a slow engine download and can retry after that download fails", async () => {
		const pending = Promise.withResolvers<Response>();
		const prepared = Promise.withResolvers<void>();
		const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]); // Empty WebAssembly module.
		let attempts = 0;
		vi.stubGlobal("fetch", async (url: string) => {
			if (url.includes("harfbuzz")) return new Response(null, { status: 503 });
			if (++attempts === 1) return pending.promise;
			return new Response(wasm, { headers: { "Content-Type": "application/octet-stream" } });
		});
		const { createResumePdfBlob } = await import("./browser");
		const { init } = await import("@formepdf/core/worker");
		renderResume.mockImplementation(async (engine) => {
			await engine.prepareFont?.(new Uint8Array([1]), "a");
			prepared.resolve();
			await engine.renderSerializedDocWithLayout({});
			return rendered;
		});
		const first = createResumePdfBlob({ data: sampleResumeData });
		await prepared.promise;
		pending.resolve(new Response(null, { status: 503 }));
		await expect(first).rejects.toThrow("503");
		expect(init).not.toHaveBeenCalled();

		const retry = () => createResumePdfBlob({ data: sampleResumeData });
		const files = await Promise.all([retry(), retry()]);
		expect(await files[0].text()).toBe("%PDF");
		expect(attempts).toBe(2);
		expect(init).toHaveBeenCalledExactlyOnceWith(expect.any(WebAssembly.Module));
	});

	it("rejects when a font can't be downloaded, so callers fall back to the server's PDF", async () => {
		renderResume.mockResolvedValueOnce({ ...rendered, missingFonts: ["Source Sans 3"] });
		const { createResumePdfBlob } = await import("./browser");

		await expect(createResumePdfBlob({ data: sampleResumeData })).rejects.toThrow("Source Sans 3");
	});
});
