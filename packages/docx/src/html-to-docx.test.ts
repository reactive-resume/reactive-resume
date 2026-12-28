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

	it("keeps ordered list paragraphs marked, matching the existing list rendering", () => {
		const [item] = paragraphXml("<ol><li><p>First</p></li></ol>");

		expect(item).toContain('"w:numPr"');
		expect(item).toContain("First");
	});
});

/** Every `tag` element below a node of the generated XML, without looking inside a match. */
function findAll(node: unknown, tag: string): unknown[] {
	if (Array.isArray(node)) return node.flatMap((child) => findAll(child, tag));
	if (typeof node !== "object" || !node) return [];
	return Object.entries(node).flatMap(([name, value]) => (name === tag ? [value] : findAll(value, tag)));
}

const xmlTree = (html: string): unknown[] => paragraphXml(html).map((block) => JSON.parse(block));

/** The text of each paragraph, by row and cell. */
const tableTexts = (html: string) =>
	findAll(xmlTree(html), "w:tr").map((row) =>
		findAll(row, "w:tc").map((cell) =>
			findAll(cell, "w:p").map((paragraph) =>
				findAll(paragraph, "w:t")
					.flat()
					.filter((text) => typeof text === "string")
					.join(""),
			),
		),
	);

describe("tables", () => {
	it("keeps the rows and cells", () => {
		const html =
			"<table><tbody><tr><th>Skill</th><th>Years</th></tr><tr><td><p>Go</p></td><td><p>4</p><p>since 2022</p></td></tr></tbody></table>";

		expect(tableTexts(html)).toEqual([
			[["Skill"], ["Years"]],
			[["Go"], ["4", "since 2022"]],
		]);
		const [header, body] = findAll(xmlTree(html), "w:tr");
		expect(findAll(header, "w:b")).toHaveLength(2);
		expect(findAll(body, "w:b")).toHaveLength(0);
	});

	it("keeps the inline content of a cell in one paragraph", () => {
		expect(tableTexts("<table><tr><td>Go <strong>and</strong> Rust</td></tr></table>")).toEqual([[["Go and Rust"]]]);
	});

	it("keeps lists and empty cells", () => {
		const html = "<table><tr><td><ul><li><p>One</p></li><li><p>Two</p></li></ul></td><td><p></p></td></tr></table>";

		expect(tableTexts(html)).toEqual([[["One", "Two"], [""]]]);
		expect(findAll(xmlTree(html), "w:numPr")).toHaveLength(2);
	});

	it("keeps merged cells", () => {
		const html =
			'<table><tr><td colspan="2">Wide</td></tr><tr><td rowspan="2">Tall</td><td>B</td></tr><tr><td>C</td></tr></table>';

		expect(findAll(xmlTree(html), "w:gridSpan")).toEqual([{ _attr: { "w:val": 2 } }]);
		expect(findAll(xmlTree(html), "w:vMerge")).toEqual([
			{ _attr: { "w:val": "restart" } },
			{ _attr: { "w:val": "continue" } },
		]);
		expect(tableTexts(html)).toEqual([[["Wide"]], [["Tall"], ["B"]], [[""], ["C"]]]);
	});

	it("draws only the borders that a cell has", () => {
		const drawn = (style: string) => {
			const [borders] = findAll(xmlTree(`<table><tr><td style="${style}">A</td></tr></table>`), "w:tcBorders");
			return ["top", "left", "bottom", "right"].filter((side) =>
				JSON.stringify(findAll(borders, `w:${side}`)).includes('"single"'),
			);
		};

		expect(drawn("")).toEqual([]);
		expect(JSON.stringify(xmlTree("<table><tr><td>A</td></tr></table>"))).not.toContain('"single"');
		expect(drawn("border: 1pt solid black")).toEqual(["top", "left", "bottom", "right"]);
		expect(drawn("border: none; border-bottom: 1px solid #000")).toEqual(["bottom"]);
	});

	it("separates two tables, which Word would join otherwise", () => {
		const table = "<table><tr><td>A</td></tr></table>";

		expect(xmlTree(table + table).map((block) => Object.keys(block as object)[0])).toEqual(["w:tbl", "w:p", "w:tbl"]);
	});
});
