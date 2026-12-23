declare module "css-tree" {
	export type CssLocation = {
		start: { line: number; column: number; offset: number };
		end: { line: number; column: number; offset: number };
	};

	export type CssNode = {
		type: string;
		name?: string;
		prelude?: CssNode | null;
		block?: CssNode | null;
		children?: Iterable<CssNode>;
		loc?: CssLocation | null;
	};

	export type ParseOptions = {
		context?: string;
		positions?: boolean;
		parseCustomProperty?: boolean;
		onParseError?: (error: unknown, node: CssNode) => void;
		onComment?: (value: string, location: CssLocation) => void;
		onToken?: (...args: unknown[]) => void;
	};
}

declare module "css-tree/generator" {
	import type { CssNode } from "css-tree";
	export default function generate(node: CssNode): string;
}

declare module "css-tree/parser" {
	import type { CssNode, ParseOptions } from "css-tree";
	export default function parse(source: string, options?: ParseOptions): CssNode;
}

declare module "css-tree/utils" {
	export const ident: {
		decode(value: string): string;
	};
}

declare module "css-tree/walker" {
	import type { CssNode } from "css-tree";
	export default function walk(node: CssNode, enter: (node: CssNode) => void): void;
}
