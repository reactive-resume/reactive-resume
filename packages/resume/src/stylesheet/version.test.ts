import { describe, expect, it } from "vite-plus/test";
import { compileStylesheet } from "./compile";

describe("compileStylesheet", () => {
	it("reuses validated source text only for the same language version", () => {
		const source = { languageVersion: 1, text: "section { color: red; }" };
		const result = compileStylesheet(source);
		expect(compileStylesheet({ ...source })).toBe(result);
		const unknown = compileStylesheet({ ...source, languageVersion: 2 });
		expect(unknown.program).toBeNull();
		expect(unknown.diagnostics).toContainEqual(expect.objectContaining({ code: "UNSUPPORTED_VERSION" }));
	});

	it("compiles plain CSS without a version line", () => {
		const result = compileStylesheet({ languageVersion: 1, text: "section { color: #123456; }\n" });

		expect(result.program?.languageVersion).toBe(1);
		expect(result.diagnostics).toEqual([]);
	});

	it("ignores the @version line older stylesheets start with", () => {
		const result = compileStylesheet({ languageVersion: 1, text: "@version 1;\nsection { color: #123456; }\n" });

		expect(result.program?.rules).toHaveLength(1);
		expect(result.diagnostics).toEqual([]);
	});
});
