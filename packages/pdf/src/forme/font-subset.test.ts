import { expect, it, vi } from "vite-plus/test";
import { createFontPreparer } from "./font-subset";

it("reuses embedded fonts across edits with the same required glyphs and prepares new scripts", () => {
	const subset = vi.fn((bytes: Uint8Array, _text: string) => bytes);
	const prepare = createFontPreparer(subset);
	const font = new Uint8Array([0, 1, 0, 0]);
	const initial = prepare(font, "aé");
	expect(prepare(font, "2AZé…")).toBe(initial);
	expect(subset).toHaveBeenCalledOnce();
	prepare(font, "2AZé日");
	expect(subset).toHaveBeenCalledTimes(2);
	expect(subset.mock.lastCall?.[1]).toContain("日");
	expect(subset.mock.lastCall?.[1]).toContain("Z");
	prepare(new Uint8Array(font), "2AZé日");
	expect(subset).toHaveBeenCalledTimes(3);
});
