// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { FontDisplay } from "./font-display";
import { configureFontMirror } from "@/libs/font-source";

vi.mock("motion/react", () => ({ useInView: () => true }));

afterEach(() => {
	cleanup();
	configureFontMirror(undefined);
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it("loads mirror preview bytes with redirects disabled and isolates CSS faces by source", async () => {
	const faces: { family: string; source: string | ArrayBuffer }[] = [];
	vi.stubGlobal(
		"FontFace",
		class {
			readonly family: string;
			readonly source: string | ArrayBuffer;

			constructor(family: string, source: string | ArrayBuffer) {
				this.family = family;
				this.source = source;
				faces.push(this);
			}
			load() {
				return Promise.resolve(this);
			}
		},
	);
	const registered = new Set<FontFace>();
	Object.defineProperty(document, "fonts", { configurable: true, value: registered });
	const fetcher = vi.fn(async () => new Response(new Uint8Array([0, 1, 0, 0])));
	vi.stubGlobal("fetch", fetcher);
	const props = {
		family: "Preview Test",
		label: "Preview Test",
		type: "web" as const,
		url: "https://fonts.gstatic.com/s/test/preview.ttf",
	};
	configureFontMirror("https://fonts.example/first");
	const view = render(<FontDisplay {...props} />);
	await waitFor(() => expect(faces).toHaveLength(1));
	expect(fetcher).toHaveBeenCalledWith(
		"https://fonts.example/first/fonts.gstatic.com/s/test/preview.ttf",
		expect.objectContaining({ redirect: "error" }),
	);
	expect(faces[0]?.source).toBeInstanceOf(ArrayBuffer);
	configureFontMirror("https://fonts.example/second");
	await act(async () => view.rerender(<FontDisplay {...props} />));
	await waitFor(() => expect(faces).toHaveLength(2));
	expect(faces[0]?.family).not.toBe(faces[1]?.family);
	expect([...registered]).toEqual([faces[1]]);
	view.unmount();
	expect(registered.size).toBe(0);

	// Returning to the same source uses bytes, without keeping the old CSS face attached.
	const again = render(<FontDisplay {...props} />);
	await waitFor(() => expect(registered.size).toBe(1));
	expect(fetcher).toHaveBeenCalledTimes(2);
	expect(faces[2]?.family).toBe(faces[1]?.family);
	again.unmount();
	expect(registered.size).toBe(0);
});

it("bounds simultaneous previews and drops queued and active downloads when the picker closes", async () => {
	vi.useFakeTimers();
	const signals: AbortSignal[] = [];
	vi.stubGlobal("fetch", (_: string, { signal }: { signal: AbortSignal }) => {
		signals.push(signal);
		return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
	});
	const rows = Array.from({ length: 20 }, (_, index) => (
		<FontDisplay
			key={index}
			family={String(index)}
			label={String(index)}
			type="web"
			url={`https://fonts.gstatic.com/s/${index}.ttf`}
		/>
	));
	const view = render(<>{rows}</>);
	await act(async () => vi.advanceTimersByTimeAsync(200));
	expect(signals).toHaveLength(4);
	view.unmount();
	await vi.runAllTimersAsync();
	expect(signals).toHaveLength(4);
	expect(signals.every((signal) => signal.aborted)).toBe(true);
});

it("shows a failed mirror preview as settled instead of still loading", async () => {
	const FontFaceStub = vi.fn();
	vi.stubGlobal("FontFace", FontFaceStub);
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(null, { status: 404 })),
	);
	configureFontMirror("https://fonts.example/missing");
	const view = render(
		<FontDisplay family="Missing" label="Missing" type="web" url="https://fonts.gstatic.com/s/test/missing.ttf" />,
	);
	await waitFor(() => expect(view.getByText("Missing").className).toContain("opacity-100"));
	expect(FontFaceStub).not.toHaveBeenCalled();
});
