import type { Rendered } from "../export/render";
import { expect, it, vi } from "vite-plus/test";
import { withSavedMetadata } from "@reactive-resume/schema/resume/data";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { createPreviewRenderer, thumbnailPreview } from "./editor-preview";
import { invalidateAccountScope } from "@/libs/auth/account-scope";
import { configureFontMirror } from "@/libs/font-source";

const rendered = (): Rendered => ({ blob: new Blob(), pageMap: undefined, lostCharacters: undefined });

it("shares a preview with only the matching saved card in the same account", async () => {
	const create = vi.fn(async () => rendered());
	const render = createPreviewRenderer(create, "first");
	const saved = withSavedMetadata(structuredClone(sampleResumeData));
	const pending = render(sampleResumeData, false);
	const drawing = thumbnailPreview("first", saved);
	expect(await drawing).toBe((await pending).blob);
	expect(create).toHaveBeenCalledTimes(1);
	expect(thumbnailPreview("other", saved)).toBeUndefined();
	expect(thumbnailPreview("first", { ...saved, basics: { ...saved.basics, name: "Unsaved" } })).toBeUndefined();
	configureFontMirror("https://example.org/fonts/");
	try {
		expect(thumbnailPreview("first", saved)).toBeUndefined();
	} finally {
		configureFontMirror(undefined);
	}
	await render(sampleResumeData, true);
	expect(thumbnailPreview("first", saved)).toBeUndefined();
	await render(sampleResumeData, false);
	invalidateAccountScope();
	expect(thumbnailPreview("first", saved)).toBeUndefined();
});

it("discards a failed preview so drawing a thumbnail can retry", async () => {
	const render = createPreviewRenderer(async () => {
		throw new Error("Unavailable");
	}, "unavailable");
	await expect(render(sampleResumeData, false)).rejects.toThrow("Unavailable");
	expect(thumbnailPreview("unavailable", sampleResumeData)).toBeUndefined();
});

it("shares the current preview only within one editor and never across distinct drafts or headers", async () => {
	const create = vi.fn(async () => rendered());
	const render = createPreviewRenderer(create);
	const first = render(sampleResumeData, false);
	expect(render(sampleResumeData, false)).toBe(first);
	const result = await first;
	expect(await render(sampleResumeData, false)).toBe(result);
	expect(await render(sampleResumeData, true)).not.toBe(result);
	expect(await render({ ...sampleResumeData }, true)).not.toBe(result);
	expect(await render(sampleResumeData, false)).not.toBe(result);
	expect(await createPreviewRenderer(create)(sampleResumeData, false)).not.toBe(result);
	expect(create).toHaveBeenCalledTimes(5);
});

it("retries failures without evicting a newer render when the old one rejects", async () => {
	const create = vi
		.fn(async () => rendered())
		.mockRejectedValueOnce(new Error("first"))
		.mockRejectedValueOnce(new Error("second"));
	const render = createPreviewRenderer(create);
	await expect(render(sampleResumeData, false)).rejects.toThrow("first");
	const older = render(sampleResumeData, false);
	const data = { ...sampleResumeData };
	const current = render(data, false);
	await expect(older).rejects.toThrow("second");
	expect(render(data, false)).toBe(current);
	expect(create).toHaveBeenCalledTimes(3);
});
