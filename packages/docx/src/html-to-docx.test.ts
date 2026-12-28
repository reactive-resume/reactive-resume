// @vitest-environment happy-dom

import { describe, expect, it } from "vite-plus/test";
import { Document } from "docx";
import { htmlToParagraphs } from "./html-to-docx";

function paragraphXml(html: string) {
	const paragraphs = htmlToParagraphs(html);
	const file = new Document({ sections: [{ children: paragraphs }] });
	return paragraphs.map((paragraph) =>
		JSON.stringify(paragraph.prepForXml({ file, viewWrapper: file.Document, stack: [] })),
	);
}

describe("htmlToParagraphs", () => {
	it("converts plain text nodes at the body root into a paragraph", () => {
		const result = htmlToParagraphs("Just some plain text");
		expect(result).toHaveLength(1);
		expect(JSON.stringify(result[0])).toContain("Just some plain text");
	});

	it("reads custom background-color from <mark> style for shading fill", () => {
		const result = htmlToParagraphs('<p><mark style="background-color: rgba(204, 255, 204, 1)">green</mark></p>');
		const json = JSON.stringify(result[0]);
		expect(json).toContain("CCFFCC");
	});

	it("leaves script and style text out of the document", () => {
		const json = JSON.stringify(
			htmlToParagraphs("<p>Hello<style>.x { color: red }</style></p><script>alert(1)</script>"),
		);
		expect(json).toContain("Hello");
		expect(json).not.toContain("color: red");
		expect(json).not.toContain("alert(1)");
	});
});

describe("list paragraphs", () => {
	it("marks editor paragraphs inside list items as list paragraphs", () => {
		const [editor] = paragraphXml("<ul><li><p>Typed bullet</p></li></ul>");
		const [plain] = paragraphXml("<ul><li>Typed bullet</li></ul>");

		for (const xml of [editor, plain]) {
			expect(xml).toContain('"w:numPr"');
			expect(xml).toContain('"w:ilvl":{"_attr":{"w:val":0}');
			expect(xml).toContain('"w:numId"');
			expect(xml).toContain('"w:pStyle":{"_attr":{"w:val":"ListParagraph"}');
		}
		expect(editor).toBe(plain);
	});

	it("keeps nested list paragraphs at their own numbering level", () => {
		const [outer, inner] = paragraphXml("<ul><li><p>Outer</p><ul><li><p>Inner</p></li></ul></li></ul>");

		expect(outer).toContain('"w:ilvl":{"_attr":{"w:val":0}');
		expect(inner).toContain('"w:ilvl":{"_attr":{"w:val":1}');
		expect(outer).toContain("Outer");
		expect(inner).toContain("Inner");
	});

	it("keeps every paragraph of a multi-paragraph list item", () => {
		const xml = paragraphXml("<ul><li><p>First</p><p>Second</p></li></ul>");

		expect(xml).toHaveLength(2);
		expect(xml[0]).toContain("First");
		expect(xml[1]).toContain("Second");
		expect(xml.every((paragraph) => paragraph.includes('"w:numPr"'))).toBe(true);
	});

	it("keeps the quote inset of list paragraphs inside a quote", () => {
		const list = (text: string) => `<ul><li>${text}<ul><li>${text}</li></ul></li></ul>`;
		const editor = paragraphXml(`<blockquote>${list("<p>Quoted</p>")}</blockquote>`);

		expect(editor[0]).toContain('"w:start":1440');
		expect(editor[1]).toContain('"w:start":2160');
	});
});

describe("numbered lists", () => {
	/** Each paragraph's text with the list and level it takes its number from, or null without a number. */
	function numbers(html: string) {
		return paragraphXml(html).map((xml) => {
			const text = /"w:t":\[[^\]]*?"([^"]+)"\]/.exec(xml)?.[1];
			const level = /"w:ilvl":\{"_attr":\{"w:val":(\d)/.exec(xml)?.[1];
			const list = /"w:numId":\{"_attr":\{"w:val":"\{(ordered-list-\d+)\}"/.exec(xml)?.[1];
			return { text, list: list ?? null, level: level === undefined ? null : Number(level) };
		});
	}

	it.each([
		["with", "<ol><li><p>First</p></li><li><p>Second</p></li></ol>"],
		["without", "<ol><li>First</li><li>Second</li></ol>"],
	])("numbers items %s inner paragraphs in one sequence", (_name, html) => {
		const [first, second] = numbers(html);

		expect(first).toEqual({ text: "First", list: expect.any(String), level: 0 });
		expect(second).toEqual({ text: "Second", list: first?.list, level: 0 });
	});

	it("defines the numbering as decimal numbers that start at 1 in every list", () => {
		const paragraphs = htmlToParagraphs("<ol><li>First</li></ol><p>Between</p><ol><li>Again</li></ol>");
		const file = new Document({ sections: [{ children: paragraphs }] });
		const context = { file, viewWrapper: file.Document, stack: [] };
		file.Document.View.prepForXml(context);
		const xml = JSON.stringify(file.Numbering.prepForXml(context));

		expect(xml).toContain('"w:numFmt":{"_attr":{"w:val":"decimal"}}');
		expect(xml).toContain('"w:lvlText":{"_attr":{"w:val":"%1."}}');
		expect(file.Numbering.ConcreteNumbering.filter(({ reference }) => reference === "ordered-list")).toHaveLength(2);
	});

	it("starts again in a new list, and continues after a nested one", () => {
		const [outer, inner, innerNext, outerNext, other] = numbers(
			"<ol><li><p>Outer</p><ol><li><p>Inner</p></li><li><p>Inner 2</p></li></ol></li><li><p>Outer 2</p></li></ol>" +
				"<ol><li><p>Other</p></li></ol>",
		);

		expect(outer?.level).toBe(0);
		expect(inner?.level).toBe(1);
		expect(innerNext?.list).toBe(inner?.list);
		expect(outerNext?.list).toBe(outer?.list);
		expect(new Set([outer?.list, inner?.list, other?.list]).size).toBe(3);
	});

	it("keeps bullets for a bulleted list inside a numbered one", () => {
		const [outer, inner] = numbers("<ol><li><p>Outer</p><ul><li><p>Inner</p></li></ul></li></ol>");

		expect(outer?.list).not.toBeNull();
		expect(inner).toEqual({ text: "Inner", list: null, level: 1 });
	});

	it("numbers an item with several paragraphs once and lines up the rest", () => {
		const html = "<ol><li><p>First</p><p>More</p></li><li><p>Second</p></li></ol>";
		const [first, more, second] = numbers(html);

		expect(more).toEqual({ text: "More", list: null, level: null });
		expect(paragraphXml(html)[1]).toContain('"w:start":720');
		expect(second?.list).toBe(first?.list);
	});
});
