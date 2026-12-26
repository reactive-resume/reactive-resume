import type { CompiledStyleRule, CompileStylesheetResult, StyleProgram } from "./types";
import type { StylesheetSource } from "@reactive-resume/schema/resume/stylesheet";
import { createStylesheetCache } from "./cache";
import { createDiagnostic, isFatalStylesheetDiagnostic } from "./diagnostics";
import { SEMANTIC_CSS_LIMITS_V1 } from "./limits";
import { parseStylesheet } from "./parse";
import { compileProgram, cssFunctionDepth } from "./values";

const compileVersionOne = (rules: readonly CompiledStyleRule[]): StyleProgram =>
	Object.freeze({ languageVersion: 1, rules: Object.freeze([...rules]) });

// The in-memory cache is scoped to the compiler and its fixed registries. Only sources that
// passed validation and compilation can be reused, and only within their language version.
const versionOne = { compile: compileVersionOne, cache: createStylesheetCache() };

export function compileStylesheet(source: StylesheetSource): CompileStylesheetResult {
	const compiler = source.languageVersion === 1 ? versionOne : undefined;
	const cached = compiler?.cache.get(source.text);
	if (cached) return cached;

	if (new TextEncoder().encode(source.text).byteLength > SEMANTIC_CSS_LIMITS_V1.maxSourceBytes) {
		return {
			program: null,
			diagnostics: [
				createDiagnostic("RESOURCE_LIMIT", "error", "The stylesheet source exceeds the Semantic CSS byte limit."),
			],
		};
	}

	if (cssFunctionDepth(source.text) > SEMANTIC_CSS_LIMITS_V1.maxFunctionDepth) {
		return {
			program: null,
			diagnostics: [
				createDiagnostic("RESOURCE_LIMIT", "error", "CSS function nesting exceeds the Semantic CSS limit."),
			],
		};
	}

	const stylesheet = parseStylesheet(source.text);
	const diagnostics = [...stylesheet.diagnostics];
	if (!compiler) {
		diagnostics.push(
			createDiagnostic(
				"UNSUPPORTED_VERSION",
				"error",
				`Semantic CSS version ${source.languageVersion} is not supported.`,
			),
		);
	}

	if (!compiler || diagnostics.some(isFatalStylesheetDiagnostic)) {
		return { program: null, diagnostics };
	}

	const compiled = compileProgram(stylesheet, source.languageVersion);
	diagnostics.push(...compiled.diagnostics);
	if (!compiled.program || diagnostics.some(isFatalStylesheetDiagnostic)) {
		return { program: null, diagnostics };
	}

	const result = { program: compiler.compile(compiled.program.rules), diagnostics };
	compiler.cache.set(source.text, result);
	return result;
}
