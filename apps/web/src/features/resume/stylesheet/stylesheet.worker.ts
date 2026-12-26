/// <reference lib="webworker" />

import type { CompileWorkerContext, CompileWorkerRequest, CompileWorkerResponse } from "./protocol";
import { compileStylesheet, isFatalStylesheetDiagnostic, resolveStylesheet } from "@reactive-resume/resume/stylesheet";
import { collectCompiledColorTokens } from "./color-tokens";

let context: CompileWorkerContext | undefined;

self.addEventListener("message", ({ data }: MessageEvent<CompileWorkerRequest>) => {
	if (data.type !== "compile") return;
	context = data.context ?? context;
	if (!context) throw new Error("Stylesheet compiler requires a document context.");
	const compiled = compileStylesheet(data.source);
	const diagnostics = compiled.program
		? [
				...compiled.diagnostics,
				...resolveStylesheet(compiled.program, context.semanticTree, {
					baseStyles: {},
					baseSettings: context.baseSettings,
					pages: context.pages,
				}).diagnostics,
			]
		: compiled.diagnostics;
	const response: CompileWorkerResponse = {
		type: "compile_result",
		requestId: data.requestId,
		ruleCount: compiled.program?.rules.length ?? 0,
		diagnostics: diagnostics.filter(isFatalStylesheetDiagnostic),
		colorTokens: collectCompiledColorTokens(data.source.text, compiled.program),
	};
	self.postMessage(response);
});
