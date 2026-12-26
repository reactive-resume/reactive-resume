import type { SemanticNode } from "@reactive-resume/resume/stylesheet";
import { expect, it } from "vite-plus/test";
import { createRuleHighlighter } from "./highlight";

const tree: SemanticNode = {
	key: "document",
	kind: "resume",
	attributes: {},
	roles: [],
	children: [{ key: "experience", kind: "section", attributes: {}, roles: [], children: [] }],
};

it("reuses the current selector across cursor moves and declaration changes, then switches rules", () => {
	const highlight = createRuleHighlighter(tree);
	const first = "section { color: red; }";
	const keys = highlight(first, 3);
	expect(keys).toEqual(["experience"]);
	expect(highlight(first, 12)).toBe(keys);
	expect(highlight("section { color: blue; }", 15)).toBe(keys);
	const second = first + "resume { color: red; }";
	expect(highlight(second, first.length)).toEqual(["document"]);
	expect(highlight(second, 1)).toEqual(["experience"]);
	expect(highlight("section {", 1)).toEqual([]);
});

it("matches the inner rule and separates instances for different document trees", () => {
	const text = "@media screen { /* label } */ section { color: red; } }";
	const cursor = text.indexOf("label");
	const first = createRuleHighlighter(tree);
	expect(first(text, cursor)).toEqual(["experience"]);
	expect(first(text, 0)).toEqual([]);
	const next = createRuleHighlighter({ ...tree, children: [] });
	expect(next(text, cursor)).toEqual([]);
});
