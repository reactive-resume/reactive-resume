import { describe, expect, it } from "vite-plus/test";
import { parseLanguageLevel, parseLevel } from "./level";

describe("parseLevel", () => {
	it.each([
		["Native or bilingual proficiency", 5],
		["Full professional proficiency", 4],
		["Professional working proficiency", 3],
		["Limited working proficiency", 2],
		["Elementary proficiency", 1],
	])("reads LinkedIn's %s option", (level, expected) => {
		expect(parseLanguageLevel(level)).toBe(expected);
	});

	it("keeps reading free-text and CEFR levels", () => {
		expect(parseLevel("Elementary")).toBe(2);
		expect(parseLanguageLevel("Elementary")).toBe(1);
		expect(parseLevel("Master")).toBe(5);
		expect(parseLevel("Intermediate")).toBe(3);
		expect(parseLevel("B1")).toBe(2);
		expect(parseLevel("3")).toBe(3);
	});
});
