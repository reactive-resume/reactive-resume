import { afterEach, expect, it, vi } from "vite-plus/test";
import { loadImages, prepareImage, toBase64 } from "./images";
import { createPreviewImageLoader } from "./preview-image";

const sample = "/photos/sample-picture.jpg";
const portrait = "/api/uploads/user_1/pictures/e99adbac-8fca-4226-9136-b6c2fdebca24.jpeg";
const image = { width: 1, height: 1, src: "data:image/png;base64,AA==" };

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("shares only the latest preview portrait, including its in-flight load, for 30 seconds", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("location", { origin: "https://example.org" });
	const load = vi.fn(async () => image);
	const preview = createPreviewImageLoader(load);
	const source = "https://example.org" + portrait;
	await Promise.all([preview(source), preview(source)]);
	await preview(source);
	expect(load).toHaveBeenCalledOnce();
	await preview(portrait.replace("e99a", "c9d0"));
	await preview(source);
	expect(load).toHaveBeenCalledTimes(3);
	vi.advanceTimersByTime(30_000);
	await preview(source);
	expect(load).toHaveBeenCalledTimes(4);
});

it("does not keep external, signed or private sources", async () => {
	vi.stubGlobal("location", { origin: "https://example.org" });
	for (const source of [
		"https://example.org.evil.test" + portrait,
		portrait + "?token=example",
		"/api/uploads/me/private.png",
		"data:image/png;base64,AA==",
	]) {
		const load = vi.fn(async () => image);
		const preview = createPreviewImageLoader(load);
		await preview(source);
		await preview(source);
		expect(load).toHaveBeenCalledTimes(2);
	}
});

it("warns on a failed picture, retries it and releases large images", async () => {
	vi.useFakeTimers();
	const load = vi
		.fn(async () => image)
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValueOnce({ ...image, src: "x".repeat(2 * 1024 * 1024 + 1) });
	const preview = createPreviewImageLoader(load);
	const failed = await loadImages([sample], preview);
	expect(failed.warnings).toEqual(["Picture /photos/sample-picture.jpg: offline"]);
	expect(failed.images.size).toBe(0);
	await preview(sample);
	expect(await preview(sample)).toBe(image);
	await preview(sample);
	expect(load).toHaveBeenCalledTimes(3);
	expect(() => prepareImage(new Uint8Array(0))).toThrow("not a PNG");
});

it("encodes the exact view with the same padding in native and fallback implementations", () => {
	for (const length of [0, 1, 2, 3, 65_539]) {
		const bytes = Uint8Array.from({ length: length + 2 }, (_, i) => 255 - i).subarray(1, length + 1);
		const expected = Buffer.from(bytes).toString("base64");
		expect(toBase64(bytes)).toBe(expected);
		Object.defineProperty(bytes, "toBase64", { value: undefined });
		expect(toBase64(bytes)).toBe(expected);
	}
});
