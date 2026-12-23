// @vitest-environment happy-dom
import type { Rendered } from "../export/render";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { PreviewRenderer } from "./editor-preview";
import { ResumePreviewClient } from "./preview.browser";

vi.mock("../builder/draft", () => ({ usePreviewPausedStore: () => false }));
vi.mock("./pdfjs", () => ({ preparePdfReader: vi.fn() }));
vi.mock("./pdf-canvas", () => ({ PdfCanvasDocument: () => null, PdfCanvasPage: () => null }));
vi.mock("./resume-reflow", () => ({ ResumeReflow: () => null }));

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

const complete: Rendered = { blob: new Blob(), pageMap: undefined, lostCharacters: undefined };
const settle = () =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(350);
	});

function slowPreview() {
	vi.useFakeTimers();
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	let resolve!: (rendered: Rendered) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<Rendered>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	const draw = vi.fn(() => promise);
	const tree = (name: string) => (
		<I18nProvider i18n={i18n}>
			<PreviewRenderer value={draw}>
				<ResumePreviewClient data={{ ...defaultResumeData, basics: { ...defaultResumeData.basics, name } }} />
			</PreviewRenderer>
		</I18nProvider>
	);
	const view = render(tree("Initial"));
	return {
		pending: { resolve, reject },
		draw,
		change: (name: string) => view.rerender(tree(name)),
		unmount: view.unmount,
	};
}

it.each(["success", "failure"])("sends only the last waiting draft after a slow preview (%s)", async (outcome) => {
	const { pending, draw, change } = slowPreview();
	await settle();
	for (const name of ["One", "Two", "Latest"]) {
		change(name);
		await settle();
	}
	expect(draw).toHaveBeenCalledTimes(1);
	draw.mockImplementation(() => new Promise<Rendered>(() => {}));
	await act(async () => {
		if (outcome === "success") pending.resolve(complete);
		else pending.reject(new Error("Obsolete"));
	});
	expect(draw).toHaveBeenCalledTimes(2);
	expect(draw).toHaveBeenLastCalledWith(
		expect.objectContaining({ basics: expect.objectContaining({ name: "Latest" }) }),
		false,
	);
});

it("drops a waiting render on unmount", async () => {
	const { pending, draw, change, unmount } = slowPreview();
	await settle();
	change("Do not send");
	await settle();
	unmount();
	pending.resolve(complete);
	await settle();
	expect(draw).toHaveBeenCalledTimes(1);
});
