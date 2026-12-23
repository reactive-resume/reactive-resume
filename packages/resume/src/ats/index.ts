import type { AtsRuleCode } from "./catalog";
import type { AtsRuleFinding, RuleContext } from "./rules";
import type { AtsCategory, AtsCategoryScore, AtsFinding, AtsReport, AtsSeverity } from "./types";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { ATS_CATEGORIES, ATS_RULE_CODES, atsRuleCategory } from "./catalog";
import { ATS_RULES, checksSectionTitles } from "./rules";
import { walkSections } from "./walk";

export type AtsLintOptions = {
	now?: Date;
};

const SEVERITY_ORDER: Readonly<Record<AtsSeverity, number>> = { error: 0, warning: 1, info: 2 };

const decodePointerToken = (token: string) => token.replace(/~1/g, "/").replace(/~0/g, "~");

/** The finding's key: its code and pointer, with array indexes swapped for entry ids (see {@link AtsFinding.key}). */
export function atsFindingKey(finding: Pick<AtsFinding, "code" | "pointer">, data: ResumeData): string {
	let node: unknown = data;

	const tokens = finding.pointer
		.split("/")
		.slice(1)
		.map((token) => {
			if (Array.isArray(node)) {
				const entry: unknown = node[Number(token)];
				node = entry;
				const id = (entry as { id?: unknown } | undefined)?.id;
				return typeof id === "string" ? `#${id}` : token;
			}

			node = (node as Record<string, unknown> | undefined)?.[decodePointerToken(token)];
			return token;
		});

	return `${finding.code}:/${tokens.join("/")}`;
}

/**
 * Where a pointer sits on the printed page, as numbers to compare: the header first, then sections in layout order
 * (each page's main column, then its sidebar), then each entry by its place, then anything not on the page.
 */
function pagePosition(pointer: string, data: ResumeData, order: ReadonlyMap<string, number>): number[] {
	const tokens = pointer.split("/").slice(1).map(decodePointerToken);
	const [head, next] = tokens;
	if (head === "basics" || head === "picture") return [0];
	const sectionId =
		head === "summary"
			? "summary"
			: head === "sections"
				? next
				: head === "customSections"
					? data.customSections[Number(next)]?.id
					: undefined;
	const section = sectionId ? order.get(sectionId) : undefined;
	if (section === undefined) return [Number.MAX_SAFE_INTEGER];
	// Every array index after the section, so items/2/roles/10 sorts after items/2/roles/9.
	const indexes = tokens.slice(2).flatMap((token) => (/^\d+$/.test(token) ? [Number(token)] : []));
	return [1 + section, ...indexes];
}

/** Most severe first; then in page order, so "Show on page" walks down the document; then by rule. */
function compareFindings(data: ResumeData) {
	// A sort compares each finding many times. Keep only the first occurrence of a repeated section.
	const order = new Map<string, number>();
	for (const page of data.metadata.layout.pages) {
		for (const column of [page.main, page.sidebar]) {
			for (const id of column) if (!order.has(id)) order.set(id, order.size);
		}
	}
	const positions = new Map<string, number[]>();
	const position = (pointer: string) => {
		const cached = positions.get(pointer);
		if (cached) return cached;
		const value = pagePosition(pointer, data, order);
		positions.set(pointer, value);
		return value;
	};
	return (a: AtsFinding, b: AtsFinding): number => {
		const bySeverity = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
		if (bySeverity !== 0) return bySeverity;
		const pa = position(a.pointer);
		const pb = position(b.pointer);
		for (let index = 0; index < Math.max(pa.length, pb.length); index++) {
			const difference = (pa[index] ?? -1) - (pb[index] ?? -1);
			if (difference !== 0) return difference;
		}
		if (a.pointer !== b.pointer) return a.pointer < b.pointer ? -1 : 1;
		if (a.code === b.code) return 0;
		return a.code < b.code ? -1 : 1;
	};
}

export function lintResumeForAts(data: ResumeData, options: AtsLintOptions = {}): AtsReport {
	const context: RuleContext = {
		data,
		sections: walkSections(data),
		locale: data.metadata.page.locale.trim() || "en-US",
		now: options.now ?? new Date(),
	};

	const ignoredKeys = new Set(data.metadata.check?.ignored ?? []);
	const all = ATS_RULES.flatMap((rule) => rule(context))
		.map((item: AtsRuleFinding): AtsFinding => ({ ...item, key: atsFindingKey(item, data) }))
		.sort(compareFindings(data));
	const findings: AtsFinding[] = [];
	const ignored: AtsFinding[] = [];
	const counts: Record<AtsSeverity, number> = { error: 0, warning: 0, info: 0 };
	const failed = new Set<AtsRuleCode>();

	for (const item of all) {
		if (ignoredKeys.has(item.key)) {
			ignored.push(item);
			continue;
		}
		findings.push(item);
		counts[item.severity] += 1;
		failed.add(item.code);
	}

	const categories = Object.fromEntries(
		ATS_CATEGORIES.map((category) => [category, { total: 0, passed: 0 }]),
	) as Record<AtsCategory, AtsCategoryScore>;
	let totalRules = 0;
	let passedRules = 0;
	for (const code of ATS_RULE_CODES) {
		if (code === "NON_STANDARD_SECTION_TITLE" && !checksSectionTitles(context.locale)) continue;
		const category = categories[atsRuleCategory(code)];
		category.total++;
		totalRules++;
		if (!failed.has(code)) {
			category.passed++;
			passedRules++;
		}
	}

	return {
		findings,
		ignored,
		counts,
		totalRules,
		passedRules,
		score: Math.round((passedRules / totalRules) * 100),
		categories,
	};
}

export type { AtsRuleCode } from "./catalog";
export type { AtsCategory, AtsCategoryScore, AtsFinding, AtsFindingParams, AtsReport, AtsSeverity } from "./types";
export type { SectionPlacement, WalkedItem, WalkedSection } from "./walk";
export { ATS_CATEGORIES, ATS_RULE_CODES, atsRuleCategory } from "./catalog";
export type { AtsVerdict } from "./merge";
export { atsVerdict, mergeIntoPreviousEntry } from "./merge";
