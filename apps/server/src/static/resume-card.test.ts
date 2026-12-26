import { beforeEach, expect, it, vi } from "vite-plus/test";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";

const getCard = vi.hoisted(() => vi.fn());
const wasm = vi.hoisted(() => ({
	render: vi.fn(),
	encode: vi.fn(() => Uint8Array.of(1)),
	freeImage: vi.fn(),
	freeRenderer: vi.fn(),
}));
vi.mock("@reactive-resume/api/features/resume/social-meta", () => ({ getPublicResumeCardData: getCard }));
vi.mock("@reactive-resume/env/server", () => ({ env: { APP_URL: "https://resume.example" } }));
vi.mock("@reactive-resume/pdf/web-page-card-assets", () => ({
	loadResumeCardAssets: async () => ({ fonts: [], headingFamily: "Fixture", bodyFamily: "Fixture", picture: null }),
}));
vi.mock("@resvg/resvg-wasm", () => ({
	initWasm: vi.fn(),
	Resvg: class {
		render() {
			wasm.render();
			return { asPng: wasm.encode, free: wasm.freeImage };
		}
		free = wasm.freeRenderer;
	},
}));

const { handleResumeCard } = await import("./resume-card");
beforeEach(() => {
	getCard.mockReset();
	vi.clearAllMocks();
});

it.each([false, true])("uses the current alias cache policy even for cached images (released=%s)", async (released) => {
	getCard.mockResolvedValue({
		data: structuredClone(defaultResumeData),
		isPrimary: false,
		customDomain: null,
		isReleasedUsername: released,
	});
	const url = "https://resume.example/cards/jane/resume.png";
	const response = await handleResumeCard(new Request(url), "jane", "resume");
	expect(response.status).toBe(200);
	expect(response.headers.get("Cache-Control")).toBe(released ? "no-store" : "public, max-age=3600");
	const etag = response.headers.get("ETag");
	if (!etag) throw new Error("Missing card ETag");
	const unchanged = await handleResumeCard(new Request(url, { headers: { "If-None-Match": etag } }), "jane", "resume");
	expect(unchanged.status).toBe(304);
	expect(unchanged.headers.get("Cache-Control")).toBe(released ? "no-store" : "public, max-age=3600");
});

it("checks each visitor, shares a cold card render and releases both WebAssembly handles", async () => {
	getCard.mockResolvedValue({ data: defaultResumeData, isPrimary: false, customDomain: null });
	const url = "https://resume.example/cards/shared/test.png";
	const visit = () => handleResumeCard(new Request(url), "shared", "test");
	const cards = await Promise.all([visit(), visit(), visit()]);
	expect(cards.every((card) => card.status === 200)).toBe(true);
	expect(getCard).toHaveBeenCalledTimes(3);
	expect(wasm.render).toHaveBeenCalledTimes(1);
	expect(wasm.freeImage).toHaveBeenCalledTimes(1);
	expect(wasm.freeRenderer).toHaveBeenCalledTimes(1);
	getCard.mockResolvedValue(null);
	expect((await visit()).status).toBe(302);
});

it("caches hidden pictures as absent and retries missing visible pictures without a shared validator", async () => {
	const data = structuredClone(defaultResumeData);
	data.picture.url = "https://resume.example/uploads/portrait.png";
	data.picture.hidden = true;
	getCard.mockResolvedValue({ data, isPrimary: false, customDomain: null });
	const url = "https://resume.example/cards/portrait/test.png";
	const hidden = await handleResumeCard(new Request(url), "portrait", "test");
	const etag = hidden.headers.get("ETag");
	if (!etag) throw new Error("Missing card ETag");
	await handleResumeCard(new Request(url), "portrait", "test");
	expect(wasm.render).toHaveBeenCalledTimes(1);

	data.picture.hidden = false;
	for (let i = 0; i < 2; i++) {
		const request = new Request(url, { headers: { "If-None-Match": etag } });
		const fallback = await handleResumeCard(request, "portrait", "test");
		expect(fallback.status).toBe(200);
		expect(fallback.headers.get("Cache-Control")).toBe("no-store");
		expect(fallback.headers.get("ETag")).toBeNull();
	}
	expect(wasm.render).toHaveBeenCalledTimes(3);
});

it("releases the image and renderer if PNG encoding fails and retries the next request", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	try {
		getCard.mockResolvedValue({ data: defaultResumeData, isPrimary: false, customDomain: null });
		wasm.encode.mockImplementationOnce(() => {
			throw new Error("encode");
		});
		const visit = () => handleResumeCard(new Request("https://resume.example/cards/retry/test.png"), "retry", "test");
		expect((await visit()).status).toBe(302);
		expect(wasm.freeImage).toHaveBeenCalledTimes(1);
		expect(wasm.freeRenderer).toHaveBeenCalledTimes(1);
		expect((await visit()).status).toBe(200);
		expect(wasm.freeImage).toHaveBeenCalledTimes(2);
		expect(wasm.freeRenderer).toHaveBeenCalledTimes(2);
	} finally {
		log.mockRestore();
	}
});
