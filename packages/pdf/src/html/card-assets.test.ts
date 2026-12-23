import { readFileSync } from "node:fs";
import { afterEach, expect, it } from "vite-plus/test";
import { getWebFontSource } from "@reactive-resume/fonts";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { configureFontReader, downloadFont } from "../forme/fonts";
import { loadResumeCardAssets } from "./card-assets";

const face = readFileSync(new URL("../../../../apps/web/public/fonts/ibm-plex-serif-400.ttf", import.meta.url));
const labels = { name: "Jane", headline: "Developer", address: "example.com/jane" };

afterEach(() => {
	configureFontReader((src, options) => downloadFont(src, fetch, options));
});

it("loads only the card's upright faces even when the resume uses other scripts and italics", async () => {
	const data = structuredClone(defaultResumeData);
	data.summary.content = "<em>경력과 학력</em>";
	const sources: string[] = [];
	configureFontReader(async (src) => {
		sources.push(src);
		return face;
	});
	const card = await loadResumeCardAssets(data, "https://example.com", labels);
	expect(card.fonts).toHaveLength(4);
	expect(sources.toSorted()).toEqual(
		(["400", "500", "600", "700"] as const).map((weight) => getWebFontSource("IBM Plex Serif", weight)).toSorted(),
	);

	// A visible glyph absent from the primary faces restores the fallbacks.
	await loadResumeCardAssets(data, "https://example.com", { ...labels, name: "Σοφία" });
	expect(sources).toContain(getWebFontSource("Noto Serif", "400"));
	expect(sources).toHaveLength(new Set(sources).size);
});

it("requires the selected fonts so a failed read cannot cache a card in the wrong typeface", async () => {
	configureFontReader(async () => {
		throw new Error("Font mirror offline");
	});
	await expect(loadResumeCardAssets(defaultResumeData, "https://example.com", labels)).rejects.toThrow(
		"Fonts could not be loaded",
	);
});
