import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { coversDocument } from "./font-usage";
import { CMAP, coversCharacters, tableDirectory } from "./true-type";

const source = readFileSync(new URL("../../../../apps/web/public/fonts/ibm-plex-serif-400.ttf", import.meta.url));

it("checks every face, ignoring hard line breaks but keeping fallback for discretionary hyphens and combining marks", () => {
	const face = { src: source };
	expect(coversDocument([face], "Résumé\n2026\r\n• Work")).toBe(true);
	expect(coversDocument([face], "Κατάλογος")).toBe(false);
	expect(coversDocument([face], "e\u0301")).toBe(false);
	expect(coversDocument([face], "ex\u00adample")).toBe(false);
	expect(coversDocument([face, { src: source.subarray(0, 24) }], "Résumé")).toBe(false);
});

it("keeps fallbacks if the character map is truncated or points outside its table", () => {
	const bytes = Uint8Array.from(source);
	const font = new DataView(bytes.buffer);
	const cmap = tableDirectory(font).get(CMAP);
	if (!cmap) throw new Error("No fixture cmap");
	const a = [65];
	expect(coversCharacters(bytes, a)).toBe(true);
	const record = cmap.offset + 8;
	const subtable = cmap.offset + font.getUint32(record);
	font.setUint16(subtable + 2, 0xffff);
	expect(coversCharacters(bytes, a)).toBe(false);
	font.setUint32(record, 0xffffffff);
	expect(coversCharacters(bytes, a)).toBe(false);
});
