import { afterEach, expect, it, vi } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";

const createPdf = vi.hoisted(() => vi.fn(async () => new Blob()));
vi.mock("@reactive-resume/pdf/browser", () => ({ createResumePdfBlob: createPdf }));
afterEach(() => vi.unstubAllGlobals());

it("forwards the request's mirror to the renderer once", async () => {
	let receive: ((event: { data: unknown }) => Promise<void>) | undefined;
	vi.stubGlobal("self", {
		addEventListener: (_type: string, callback: typeof receive) => {
			receive = callback;
		},
		postMessage: vi.fn(),
	});
	await import("./pdf.worker");
	const input = { data: sampleResumeData, fontMirrorUrl: "https://fonts.example/instance" };
	await receive?.({ data: { id: 1, ...input } });
	expect(createPdf).toHaveBeenCalledTimes(1);
	expect(createPdf).toHaveBeenCalledWith(expect.objectContaining(input));
});
