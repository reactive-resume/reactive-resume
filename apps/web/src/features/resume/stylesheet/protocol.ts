import type { SemanticCssColorToken } from "./color-tokens";
import type { StyleTarget } from "./targets";
import type {
	AuthoredPageContext,
	BaseSettingsSnapshot,
	SemanticCssDiagnostic,
	SemanticNode,
} from "@reactive-resume/resume/stylesheet";
import type { StylesheetSource } from "@reactive-resume/schema/resume/stylesheet";

export type SemanticCssEditorMetadata = {
	semanticTree: SemanticNode;
	templateParts: readonly string[];
	/** Sections and entries by name, so autocomplete finds "Senior Developer" and inserts its selector. */
	targets?: readonly StyleTarget[];
};

export type CompileWorkerContext = {
	semanticTree: SemanticNode;
	baseSettings: BaseSettingsSnapshot;
	pages: readonly AuthoredPageContext[];
};

export type CompileWorkerRequest = {
	type: "compile";
	requestId: number;
	source: StylesheetSource;
	/** Omitted when the document structure and settings haven't changed since the last request. */
	context?: CompileWorkerContext;
};

export type CompileWorkerResponse = {
	type: "compile_result";
	requestId: number;
	ruleCount: number;
	diagnostics: readonly SemanticCssDiagnostic[];
	colorTokens: readonly SemanticCssColorToken[];
};
