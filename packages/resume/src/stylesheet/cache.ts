import type { CompileStylesheetResult } from "./types";

const MAX_ENTRIES = 128;
// A long editing session can produce hundreds of large, almost-identical syntax trees.
// Keep at most one full-sized sheet's worth of source text, measured in UTF-16 code units.
const MAX_SOURCE_UNITS = 128 * 1024;

export function createStylesheetCache() {
	const cache = new Map<string, CompileStylesheetResult>();
	let sourceUnits = 0;

	return {
		get(source: string) {
			const value = cache.get(source);
			if (!value) return;
			cache.delete(source);
			cache.set(source, value);
			return value;
		},
		set(source: string, value: CompileStylesheetResult) {
			if (source.length > MAX_SOURCE_UNITS) return;
			if (!cache.delete(source)) sourceUnits += source.length;
			cache.set(source, value);

			while (cache.size > MAX_ENTRIES || sourceUnits > MAX_SOURCE_UNITS) {
				const oldest = cache.keys().next().value;
				if (oldest === undefined) break;
				cache.delete(oldest);
				sourceUnits -= oldest.length;
			}
		},
	};
}
