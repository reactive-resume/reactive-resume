import type { PdfFontRequest } from "../hooks/use-register-fonts";
import type { HostNode } from "./reconciler";
import type { StyleProp } from "./style-types";
import type { FormeDocument } from "@formepdf/react";
import { HOST } from "./primitives";
import { flattenStyle, toFontWeight } from "./style";
import { coversCharacters } from "./true-type";

/** Collect the sorted characters Forme can draw, including its text transforms. */
export function documentText(document: FormeDocument): string {
	const seen = new Set<string>();
	const characters = new Set<string>();
	const ascii = new Uint8Array(128);
	function visit(value: unknown, key?: string) {
		if (typeof value === "string") {
			// Skip image data URIs and count repeated styles, paths and labels just once.
			if (key === "src" || seen.has(value)) return;
			seen.add(value);
			for (let index = 0; index < value.length; index++) {
				const code = value.charCodeAt(index);
				if (code < ascii.length) {
					ascii[code] = 1;
					continue;
				}
				// Unicode casing can depend on the surrounding text, as with the Greek final sigma.
				for (const text of [value, value.toUpperCase(), value.toLowerCase()])
					for (const character of text) characters.add(character);
				return;
			}
		} else if (Array.isArray(value)) for (const item of value) visit(item);
		else if (value && typeof value === "object") for (const [name, item] of Object.entries(value)) visit(item, name);
	}
	visit(document);
	for (let code = 0; code < ascii.length; code++) {
		if (!ascii[code]) continue;
		const character = String.fromCharCode(code);
		characters.add(character).add(character.toUpperCase()).add(character.toLowerCase());
	}
	return [...characters].sort().join("");
}

/**
 * Stored weights include choices the template may never draw. Check the inherited styles of
 * its text and links, keeping the original order. Leave nearest-weight selection to Forme
 * whenever a requested weight isn't an exact match.
 */
export function usedFaces(tree: HostNode[], primary: PdfFontRequest[]): PdfFontRequest[] {
	const used = new Set<PdfFontRequest>();
	function visit(node: HostNode, family?: string, weight = 400, italic = false): boolean {
		if ("text" in node) return true;
		const style = flattenStyle(node.props.style as StyleProp);
		const stack = style.fontFamily;
		const name = (Array.isArray(stack) ? stack[0] : stack) ?? family;
		const requested = toFontWeight(style.fontWeight) ?? weight;
		if (style.fontStyle && style.fontStyle !== "normal" && style.fontStyle !== "italic") return false;
		const slanted = style.fontStyle ? style.fontStyle === "italic" : italic;
		if (node.type === HOST.text || node.type === HOST.link) {
			const exact = primary.find(
				(face) => face.family === name && face.weight === requested && face.italic === slanted,
			);
			if (!exact) return false;
			used.add(exact);
		}
		return node.children.every((child) => visit(child, name, requested, slanted));
	}
	if (!tree.every((node) => visit(node)) || !used.size) return primary;
	return primary.filter((face) => used.has(face));
}

/** A missing character can silently select Forme's own font. Check every face, including generated text. */
export function coversDocument(fonts: readonly { src: string | Uint8Array }[], text: string) {
	if (/[\u00ad\p{Mark}]/u.test(text)) return false;
	// A letter's address and signature include hard line breaks, which need no glyph.
	const printable = text.replace(/[\r\n]/g, "");
	const codes = Array.from(printable + "0123456789-?…", (ch) => ch.codePointAt(0) ?? 0).sort((a, b) => a - b);
	return fonts.every(({ src }) => src instanceof Uint8Array && coversCharacters(src, codes));
}
