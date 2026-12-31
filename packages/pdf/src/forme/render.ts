import type { ResumeRenderOptions } from "../context";
import type { ResumeDocumentProps } from "../document";
import type { PageMap } from "../page-map";
import type { ImageLoader } from "./images";
import type { ConvertedDocument } from "./to-forme";
import type { ElementInfo, RenderWithLayoutResult } from "@formepdf/core";
import type { FormeDocument, FormeNode, FormeStyle } from "@formepdf/react";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { Template } from "@reactive-resume/schema/templates";
import type { ReactElement } from "react";
import { createElement } from "react";
import { ResumeDocument } from "../document";
import { resumeFonts } from "../hooks/use-register-fonts";
import { extractPageMap, NODE_CONTENT_PREFIX, NODE_SOURCE_PREFIX, parseResumeNodeKey } from "../page-map";
import { semanticNodeKeys } from "../semantic/node-keys";
import { repairEmbeddedFonts } from "./embedded-fonts";
import { coversDocument, documentText, usedFaces } from "./font-usage";
import { loadFonts } from "./fonts";
import { loadRequestedIcons } from "./icons";
import { imageSources, loadImages } from "./images";
import { renderHostTree } from "./reconciler";
import { paintTextBackgrounds } from "./text-backgrounds";
import { FIT_WIDTH_PREFIX, FIXED_SOURCE, FREE_FORM_MEASURE_HEIGHT, LIST_ROLE, toFormeDocument } from "./to-forme";

/** The Forme entry point for this runtime: `@formepdf/core` in Node, `@formepdf/core/worker` in browsers. */
export type FormeEngine = {
	renderSerializedDocWithLayout: (document: Record<string, unknown>) => Promise<RenderWithLayoutResult>;
	/** What to hand Forme for a font's bytes, given every character the document draws (see `browser.tsx`). */
	prepareFont?: ((bytes: Uint8Array, text: string) => Uint8Array | string | Promise<Uint8Array | string>) | undefined;
};

export type RenderResumeInput = {
	/** Layout, thumbnails and the editor canvas need no export-only font repair. */
	previewOnly?: boolean | undefined;
	/** Parsed with `parseResumeData`: the entry points check data at their boundary. */
	data: ResumeData;
	template?: Template | undefined;
	renderOptions?: ResumeRenderOptions | undefined;
	loadImage?: ImageLoader | undefined;
	/** Computer Modern mirror supplied by the server entry; browser callers leave it unset. */
	webFontBaseUrl?: string | undefined;
	/** Full catalog mirror, including browser/native rendering and Google fallback fonts. */
	fontMirrorUrl?: string | undefined;
};

export type RenderedResume = {
	pdf: Uint8Array;
	/** Header, section and item boxes, for click-to-edit, Check and Fit (see `page-map.ts`). */
	pageMap: PageMap;
	/** Forme's layout of every page, for tests and diagnostics. */
	layout: RenderWithLayoutResult["layout"];
	/** Font families that couldn't be downloaded; their text falls back to the standard PDF fonts. */
	missingFonts: string[];
	/** Rendering diagnostics; `lostCharacters` reads the characters no font could draw from them. */
	warnings: string[];
};

/**
 * A failed font download would print the resume in other fonts: the file waits for a retry instead. With a mirror,
 * a retry rarely helps (the file is usually absent), so the error names the mirror for its administrator.
 */
export function assertPdfFonts({ missingFonts }: Pick<RenderedResume, "missingFonts">, fontMirrorUrl?: string) {
	if (missingFonts.length === 0) return;
	const families = missingFonts.join(", ");
	if (fontMirrorUrl)
		throw new Error(`Fonts could not be loaded from the font mirror: ${families}. Add them to the mirror.`, {
			cause: "pdf-font-mirror",
		});
	throw new Error(`Fonts could not be loaded: ${families}. Retry the export.`, { cause: "pdf-text-loss" });
}

/**
 * The characters no font in the resume can draw, as Forme names them (`"₹" (U+20B9)`); Forme draws them as "?".
 * Null when every character rendered; empty when text was lost without Forme naming the characters.
 */
export function lostCharacters(warnings: readonly string[]): string[] | null {
	const lost = warnings.filter(
		(warning) =>
			warning.includes('was rendered as "?"') || warning.includes("character(s) of source text did not render"),
	);
	if (lost.length === 0) return null;
	return [...new Set(lost.flatMap((warning) => warning.match(/"[^"]*" \(U\+[0-9A-F]+\)/g) ?? []))];
}

const uncoveredCharacters = (warnings: readonly string[]) =>
	new Set((lostCharacters(warnings) ?? []).map((character) => character.slice(1, character.lastIndexOf('"'))));

/** Substitute in render-owned text only, asking the same engine which fonts actually need the replacement. */
async function substituteMissingGlyphs(
	document: FormeDocument,
	characters: ReadonlySet<string>,
	draw: (document: FormeDocument) => Promise<RenderWithLayoutResult>,
	cache: Map<string, Set<string>>,
) {
	const groups = new Map<string, { style: FormeStyle; characters: Set<string>; text: { content: string }[] }>();
	const collect = (text: { content: string }, inherited: FormeStyle) => {
		const candidates = [...text.content].filter((character) => characters.has(character));
		if (candidates.length === 0) return;
		const style = {
			fontFamily: inherited.fontFamily ?? "Helvetica",
			fontWeight: inherited.fontWeight ?? 400,
			fontStyle: inherited.fontStyle ?? "Normal",
		};
		const key = JSON.stringify(style);
		let group = groups.get(key);
		if (!group) groups.set(key, (group = { style, characters: new Set(), text: [] }));
		for (const character of candidates) group.characters.add(character);
		group.text.push(text);
	};
	const visit = (node: FormeNode, inherited: FormeStyle) => {
		const style = { ...inherited, ...node.style };
		const { kind } = node;
		if (kind.type === "Text" || kind.type === "Heading") {
			if (kind.runs?.length) for (const run of kind.runs) collect(run, { ...style, ...run.style });
			else collect(kind, style);
		}
		for (const child of node.children) visit(child, style);
	};
	for (const child of document.children) visit(child, document.defaultStyle ?? {});
	let changed = false;
	for (const [key, group] of groups) {
		const content = [...group.characters].sort().join("");
		const cacheKey = `${key}:${content}`;
		let missing = cache.get(cacheKey);
		if (!missing) {
			const probe = await draw({
				...document,
				children: [
					{
						kind: { type: "Page", config: document.defaultPage },
						style: {},
						children: [{ kind: { type: "Text", content }, style: group.style, children: [] }],
					},
				],
			});
			missing = uncoveredCharacters(probe.warnings);
			cache.set(cacheKey, missing);
		}
		for (const text of group.text) {
			const replacement = [...text.content].map((character) => (missing.has(character) ? "?" : character)).join("");
			changed ||= replacement !== text.content;
			text.content = replacement;
		}
	}
	return changed;
}

// A4 height: a free-form page is never shorter than a sheet of paper, as before.
const FREE_FORM_MIN_HEIGHT = 841.89;

type PageKind = Extract<FormeDocument["children"][number]["kind"], { type: "Page" }>;

// Forme leaves a box it failed to place at ±Number.MAX_VALUE; the page is then likely wrong.
const offPage = (value: number) => !(Math.abs(value) < 1e6);
const misplacesABox = (result: RenderWithLayoutResult) =>
	result.layout.pages.some((page) =>
		page.elements.some(function bad(element): boolean {
			return offPage(element.y) || offPage(element.height) || element.children.some(bad);
		}),
	);

/** Missing sections and items with text Forme failed to place while splitting a column. */
function unplacedBlocks(layout: RenderWithLayoutResult["layout"]): string[] {
	const placed = new Set(
		extractPageMap(layout)
			.nodes.filter((node) => node.kind === "section")
			.map((node) => node.key),
	);
	const missing = new Set<string>();
	const visit = (element: ElementInfo, itemKey?: string) => {
		let ownerItemKey = itemKey;
		const source = element.sourceLocation?.file;
		if (source?.startsWith(NODE_SOURCE_PREFIX) || source?.startsWith(NODE_CONTENT_PREFIX)) {
			const key = source.slice(source.indexOf(":") + 1);
			if (parseResumeNodeKey(key)?.kind === "item") ownerItemKey = key;
		}
		if (source?.startsWith(NODE_SOURCE_PREFIX) && (offPage(element.y) || offPage(element.height))) {
			const key = source.slice(NODE_SOURCE_PREFIX.length);
			if (parseResumeNodeKey(key)?.kind === "section" && !placed.has(key)) missing.add(key);
		}
		if (element.kind === "Text" && offPage(element.y) && ownerItemKey) missing.add(ownerItemKey);
		for (const child of element.children) visit(child, ownerItemKey);
	};
	for (const page of layout.pages) for (const element of page.elements) visit(element);
	return [...missing];
}

/** Sections with a page break of their own below the heading. The layout omits boxes that split, the document doesn't. */
function sectionsBrokenAfterHeading(document: FormeDocument | undefined): Set<string> {
	const headed = new Set<string>();
	const entered = new Set<string>();
	const broken = new Set<string>();
	const visit = (node: FormeNode, parentFile = "") => {
		const file = node.sourceLocation?.file ?? parentFile;
		const key = file.replace(/^(rr-node:|rr-in:)/, "");
		const section = key.replace(/\/section-items(\/.*)?$/, "");
		if (node.style.breakBefore && headed.has(section) && !entered.has(section)) broken.add(section);
		if (node.kind.type === "Text") (section === key ? headed : entered).add(section);
		for (const child of node.children) visit(child, file);
	};
	for (const page of document?.children ?? []) visit(page);
	return broken;
}

/** Measure stable keep-with-next space for section headings and entry headers; oversized descriptions still split. */
function entryPaginationRepairs(
	layout: RenderWithLayoutResult["layout"],
	document: FormeDocument | undefined,
	splitItems: ReadonlySet<number>,
) {
	// A header and its first line can only land on different pages in a multi-page layout.
	if (layout.pages.length < 2) return { orphans: [], strandedSections: [], presenceAhead: new Map<string, number>() };
	const headers = new Map<
		string,
		{ page: number; lastPage: number; top: number; bottom: number; height: number; available: number }
	>();
	const bodies = new Map<string, { page: number; y: number; height: number; lineHeight: number }>();
	// A section's heading and the box of its first entry, by section key.
	// A long heading can split: `page` is its first page, `height` what earlier pages hold of it.
	const headings = new Map<
		string,
		{ page: number; lastPage: number; top: number; bottom: number; height: number; lineHeight: number }
	>();
	const firstItems = new Map<string, { item: string; page: number; y: number; height: number }>();
	const brokenSections = sectionsBrokenAfterHeading(document);
	for (const [pageIndex, page] of layout.pages.entries()) {
		const visit = (element: ElementInfo, parentSource?: ElementInfo["sourceLocation"]) => {
			const source = element.sourceLocation ?? parentSource;
			if (source && !offPage(element.y) && !offPage(element.height)) {
				const key = source.file.replace(/^(rr-node:|rr-in:)/, "");
				const item = key.match(/^(.+\/section-items\/item-[^/]+)/)?.[1];
				const section = item?.slice(0, item.indexOf("/section-items/")) ?? key;
				if (item) {
					if (!firstItems.has(section))
						firstItems.set(section, { item, page: pageIndex, y: element.y, height: element.height });
				} else if (element.kind === "Text" && parseResumeNodeKey(key)?.kind === "section" && !firstItems.has(section)) {
					const heading = headings.get(section);
					const continued = heading?.lastPage === pageIndex;
					headings.set(section, {
						page: heading?.page ?? pageIndex,
						lastPage: pageIndex,
						top: continued ? Math.min(heading.top, element.y) : element.y,
						bottom: element.y + element.height,
						height: heading ? heading.height + (continued ? 0 : heading.bottom - heading.top) : 0,
						lineHeight: element.style.fontSize * element.style.lineHeight,
					});
				}
				if (item && element.kind === "Text" && key.startsWith(`${item}/item-header`)) {
					const header = headers.get(item);
					if (!header)
						headers.set(item, {
							page: pageIndex,
							lastPage: pageIndex,
							top: element.y,
							bottom: element.y + element.height,
							height: 0,
							available: page.contentHeight,
						});
					else {
						if (header.lastPage === pageIndex) {
							header.top = Math.min(header.top, element.y);
							header.bottom = Math.max(header.bottom, element.y + element.height);
						} else {
							header.height += header.bottom - header.top;
							header.lastPage = pageIndex;
							header.top = element.y;
							header.bottom = element.y + element.height;
						}
					}
				} else if (
					item &&
					!key.startsWith(`${item}/item-header`) &&
					!bodies.has(item) &&
					(source.column === LIST_ROLE.item || (element.kind === "Text" && source.column !== LIST_ROLE.marker))
				) {
					const lineHeight = element.style.fontSize * element.style.lineHeight;
					bodies.set(item, {
						page: pageIndex,
						y: element.y,
						lineHeight,
						height:
							source.column === LIST_ROLE.item && !splitItems.has(source.line - 1)
								? element.height + element.style.margin.top + element.style.margin.bottom
								: lineHeight,
					});
				}
			}
			for (const child of element.children) visit(child, source);
		};
		for (const element of page.elements) visit(element);
	}
	const presenceAhead = new Map<string, number>();
	const orphans: string[] = [];
	for (const [key, header] of headers) {
		const body = bodies.get(key);
		if (!body) continue;
		const headerKey = `${key}/item-header`;
		const gap = body.page === header.lastPage ? Math.max(0, body.y - header.bottom) : body.lineHeight;
		const ahead = body.height + gap;
		if (header.height + header.bottom - header.top + ahead <= header.available) {
			presenceAhead.set(headerKey, ahead);
			if (body.page > header.page) orphans.push(headerKey);
		}
	}
	const strandedSections: string[] = [];
	for (const [section, heading] of headings) {
		const first = firstItems.get(section);
		if (!first || brokenSections.has(section)) continue;
		const header = headers.get(first.item);
		// What the entry keeps together itself: its header with the first line below it, or without a header, its first line.
		const fragment = header
			? header.height + header.bottom - header.top + (presenceAhead.get(`${first.item}/item-header`) ?? 0)
			: (bodies.get(first.item)?.height ?? first.height);
		const gap = first.page === heading.lastPage ? Math.max(0, first.y - heading.bottom) : heading.lineHeight;
		const ahead = fragment + gap;
		const available = layout.pages[heading.page]?.contentHeight ?? 0;
		if (heading.height + heading.bottom - heading.top + ahead > available) continue;
		const headingKey = semanticNodeKeys.sectionHeading(section);
		presenceAhead.set(headingKey, ahead);
		if (first.page > heading.page) {
			orphans.push(headingKey);
			strandedSections.push(section);
		}
	}
	return { orphans, strandedSections, presenceAhead };
}

const isFixed = (element: ElementInfo): boolean =>
	element.sourceLocation?.file === FIXED_SOURCE || element.children.some(isFixed);

/** Flow constraints for large items, and marker/row repairs for items that still split (see `LIST_ROLE`). */
function listPaginationRepairs(layout: RenderWithLayoutResult["layout"]) {
	const markerPage = new Map<number, number>();
	const contentPage = new Map<number, number>();
	const itemPage = new Map<number, number>();
	const split = new Set<number>();
	const oversized = new Set<number>();
	const contentPages = new Map<number, Set<number>>();
	layout.pages.forEach((page, pageIndex) => {
		const visit = (element: ElementInfo, availableHeight: number, parentSource?: ElementInfo["sourceLocation"]) => {
			const source = element.sourceLocation;
			const inheritedSource = source ?? parentSource;
			if (inheritedSource?.column === LIST_ROLE.content && element.kind === "Text" && !offPage(element.y)) {
				const pages = contentPages.get(inheritedSource.line) ?? new Set<number>();
				pages.add(pageIndex);
				contentPages.set(inheritedSource.line, pages);
			}
			const { margin, padding, borderWidth } = element.style;
			if (source?.column === LIST_ROLE.item) {
				const height = element.height + margin.top + margin.bottom;
				// Prefer splitting large rows for page fill; only rows exceeding a fresh page cannot stay whole.
				if (height > availableHeight / 4) split.add(source.line - 1);
				if (height > availableHeight) oversized.add(source.line - 1);
			}
			const pages =
				source?.column === LIST_ROLE.marker
					? markerPage
					: source?.column === LIST_ROLE.content
						? contentPage
						: source?.column === LIST_ROLE.item
							? itemPage
							: null;
			// Forme leaves some fragments of a splitting box at y ±Number.MAX_VALUE; they aren't on this page.
			if (source && pages && !pages.has(source.line) && !offPage(element.y)) pages.set(source.line, pageIndex);
			const innerHeight = availableHeight - padding.top - padding.bottom - borderWidth.top - borderWidth.bottom;
			for (const child of element.children) visit(child, innerHeight, inheritedSource);
		};
		for (const element of page.elements) visit(element, page.contentHeight);
	});
	const breakBefore = [...markerPage]
		.flatMap(([line, page]) => {
			const content = contentPage.get(line) ?? page;
			// Forme can move both companions to a new page but drop their row, reserving only the marker's line height.
			const detached = page > 0 && content === page && itemPage.get(line) !== page;
			return content > page || detached ? [line - 1] : [];
		})
		.sort((a, b) => a - b);
	const unsplit = [...contentPages].flatMap(([line, pages]) => (pages.size === 1 ? [line - 1] : []));
	return { split, oversized, breakBefore, unsplit };
}

/**
 * Narrower widths for `fitWidthGroup` views, by group: how far the widest group member's content reaches across it,
 * when that is less than the width the member was laid out at. The margin keeps float noise from rewrapping a line
 * at the measured width; a wrapped line fits again, as greedy breaking at a width its lines already fit is stable.
 */
const FIT_WIDTH_MARGIN = 0.5;
function fitWidths(layout: RenderWithLayoutResult["layout"]): Map<string, number> {
	const groups = new Map<string, { content: number; laidOut: number }>();
	const extent = (element: ElementInfo, span = { left: Infinity, right: -Infinity }) => {
		if (element.children.length === 0 && element.width > 0 && !offPage(element.x) && !offPage(element.y)) {
			span.left = Math.min(span.left, element.x);
			span.right = Math.max(span.right, element.x + element.width);
		}
		for (const child of element.children) extent(child, span);
		return span;
	};
	const visit = (element: ElementInfo) => {
		const file = element.sourceLocation?.file;
		if (file?.startsWith(FIT_WIDTH_PREFIX) && !offPage(element.x) && !offPage(element.y)) {
			const group = file.slice(FIT_WIDTH_PREFIX.length);
			const { left, right } = extent(element);
			const current = groups.get(group) ?? { content: 0, laidOut: element.width };
			groups.set(group, {
				content: Math.max(current.content, right > left ? right - left : 0),
				laidOut: Math.min(current.laidOut, element.width),
			});
		}
		for (const child of element.children) visit(child);
	};
	for (const page of layout.pages) for (const element of page.elements) visit(element);
	const widths = new Map<string, number>();
	for (const [group, { content, laidOut }] of groups) {
		const width = Math.ceil((content + FIT_WIDTH_MARGIN) * 100) / 100;
		if (content > 0 && width < laidOut) widths.set(group, width);
	}
	return widths;
}

/**
 * Where a box's content ends on a free-form measuring page. A box reaching the bottom of the space it sits in was
 * stretched to fill the measuring page (the content box around repeated backgrounds, a row page's columns,
 * `minHeight: "100%"`), so it ends where its own children do instead.
 */
function contentBottom(element: ElementInfo, limit: number): number {
	const bottom = element.y + element.height;
	if (bottom + element.style.margin.bottom < limit - 0.5) return bottom;
	const { padding, borderWidth } = element.style;
	const end = padding.bottom + borderWidth.bottom;
	const content = element.children.reduce(
		(lowest, child) => Math.max(lowest, contentBottom(child, bottom - end) + child.style.margin.bottom),
		element.y + padding.top + borderWidth.top,
	);
	return content + end;
}

/** A free-form page's content height: where its content ends plus the page's bottom margin. */
function measuredHeight(result: RenderWithLayoutResult, pageIndex: number, marginBottom: number) {
	const page = result.layout.pages[pageIndex];
	if (!page) return FREE_FORM_MIN_HEIGHT;
	// Repeated backgrounds span the page they're measured on, so they don't count.
	const content = page.elements.filter((element) => !isFixed(element));
	const pageBottom = page.contentY + page.contentHeight;
	const bottom = content.reduce((lowest, element) => Math.max(lowest, contentBottom(element, pageBottom)), 0);
	return Math.max(FREE_FORM_MIN_HEIGHT, Math.ceil(bottom + marginBottom));
}

/**
 * Renders a resume or letter to PDF bytes with its page map. Every PDF in the app goes through here: the live
 * preview, downloads, thumbnails, the public page and the server export.
 */
export function renderResume(engine: FormeEngine, input: RenderResumeInput): Promise<RenderedResume> {
	const { data } = input;
	return renderResumeElement(
		engine,
		createElement(ResumeDocument, {
			data,
			resolvedFonts: resumeFonts(data),
			template: input.template ?? data.metadata.template,
			...(input.renderOptions ? { renderOptions: input.renderOptions } : {}),
		}),
		input.loadImage,
		input.webFontBaseUrl,
		input.fontMirrorUrl,
		input.previewOnly,
	);
}

/**
 * Renders an element tree (normally a `ResumeDocument`) to PDF. The fonts come from the `data` prop of the root
 * element when it has one; without it, only the standard PDF fonts are available.
 */
export async function renderResumeElement(
	engine: FormeEngine,
	element: ReactElement,
	loadImage?: ImageLoader,
	webFontBaseUrl?: string,
	fontMirrorUrl?: string,
	previewOnly = false,
): Promise<RenderedResume> {
	const { data, resolvedFonts } = element.props as Partial<ResumeDocumentProps>;
	let tree = renderHostTree(element);
	const prepared = element.type === ResumeDocument ? resolvedFonts : undefined;
	const { fonts: requests, eagerCount } = prepared ?? (data ? resumeFonts(data) : { fonts: [], eagerCount: 0 });
	const selective =
		eagerCount < requests.length &&
		element.type === ResumeDocument &&
		!data?.metadata.stylesheet?.source.text &&
		!data?.metadata.styleRules.length;
	// Start the template's faces alongside images and icons. Drawing a newly loaded icon adds no text.
	const first = selective ? usedFaces(tree, requests.slice(0, eagerCount)) : requests;
	const fontsLoaded = loadFonts(first, webFontBaseUrl, fontMirrorUrl);
	// Icons load on first use: a tree that asked for new ones is drawn again once they arrive.
	if (await loadRequestedIcons()) tree = renderHostTree(element);
	const [initial, { images, warnings: imageWarnings }] = await Promise.all([
		fontsLoaded,
		loadImages(imageSources(tree), loadImage),
	]);
	let { fonts, warnings: fontWarnings, missing } = initial;

	const breakBeforeListItems = new Set<number>();
	const splitListItems = new Set<number>();
	const breakBeforeNodes = new Set<string>();
	const presenceAheadNodes = new Map<string, number>();
	// Measured once, from the first layout: a view's content width doesn't change with where its page breaks fall.
	const fitWidthGroups = new Map<string, number>();
	let fitWidthsMeasured = false;
	// Every pass draws the same text, so the fonts are prepared once, from the first pass's document.
	let formeFonts: typeof fonts | undefined;
	let renderedDocument: FormeDocument | undefined;
	const missingGlyphs = new Set<string>();
	const missingGlyphWarnings = new Set<string>();
	const glyphSubstitutions = new Map<string, Set<string>>();
	const layOutOnce = async (keepNestedRowsWhole: boolean) => {
		const convert = (freeFormHeights?: (number | undefined)[]) =>
			toFormeDocument(tree, {
				images,
				keepNestedRowsWhole,
				breakBeforeListItems,
				splitListItems,
				breakBeforeNodes,
				presenceAheadNodes,
				freeFormHeights,
				fitWidths: fitWidthGroups,
			});
		// Forme rewrites the font entries it's given (bytes to base64), so each render gets its own.
		const render = async ({ document }: ConvertedDocument) => {
			if (!formeFonts) {
				const { prepareFont } = engine;
				const text = prepareFont || selective ? documentText(document) : "";
				if (selective && !missing.length && !coversDocument(fonts, text)) {
					// Restore the complete stack in its original order. The primary faces are already cached.
					({ fonts, warnings: fontWarnings, missing } = await loadFonts(requests, webFontBaseUrl, fontMirrorUrl));
				}
				formeFonts = prepareFont
					? await Promise.all(
							fonts.map(async (font) => ({ ...font, src: await prepareFont(font.src as Uint8Array, text) })),
						)
					: fonts;
			}
			const preparedFonts = formeFonts;
			const draw = (input: FormeDocument) =>
				engine.renderSerializedDocWithLayout({ ...input, fonts: preparedFonts.map((font) => ({ ...font })) });
			if (missingGlyphs.size) await substituteMissingGlyphs(document, missingGlyphs, draw, glyphSubstitutions);
			let result = await draw(document);
			const uncovered = uncoveredCharacters(result.warnings);
			if (uncovered.size) {
				for (const character of uncovered) missingGlyphs.add(character);
				for (const warning of result.warnings)
					if (uncoveredCharacters([warning]).size) missingGlyphWarnings.add(warning);
				// shortcut: Forme 0.29 measures missing glyphs before substituting "?"; remove this retry when fixed upstream.
				if (await substituteMissingGlyphs(document, missingGlyphs, draw, glyphSubstitutions))
					result = await draw(document);
			}
			renderedDocument = { ...document, fonts: preparedFonts.map((font) => ({ ...font })) };
			return result;
		};
		let converted = convert();
		let result = await render(converted);

		// Shared columns (inline skill names) start at their styled width; narrow them to their widest content.
		if (!fitWidthsMeasured) {
			fitWidthsMeasured = true;
			for (const [group, width] of fitWidths(result.layout)) fitWidthGroups.set(group, width);
			if (fitWidthGroups.size > 0) {
				converted = convert();
				result = await render(converted);
			}
		}

		// Free-form pages grow with their content: measure it, then convert and render once more at that height, so
		// what spans the page (repeated backgrounds, percentages of it) spans the measured one.
		const heights = converted.document.children.map((page, index) => {
			const kind = page.kind as PageKind;
			if (kind.type !== "Page" || typeof kind.config.size !== "object") return undefined;
			if (kind.config.size.Custom.height !== FREE_FORM_MEASURE_HEIGHT) return undefined;
			return measuredHeight(result, index, kind.config.margin.bottom);
		});
		if (heights.some((height) => height !== undefined)) {
			converted = convert(heights);
			result = await render(converted);
		}
		return { result, warnings: converted.warnings };
	};

	// Flow constraints remain valid when earlier rows move: batch repairs of rows that fit a fresh page. Only
	// oversized rows need positional repairs, whose later break positions must be rechecked after each move.
	const layOut = async (keepNestedRowsWhole: boolean) => {
		breakBeforeListItems.clear();
		splitListItems.clear();
		const whole = new Set<number>();
		let measuredOversized: ReadonlySet<number> | undefined;
		for (;;) {
			const laidOut = await layOutOnce(keepNestedRowsWhole);
			const repairs = listPaginationRepairs(laidOut.result.layout);
			// Capture full intrinsic heights before reopening rows; later fragments do not measure the whole row.
			const oversized = (measuredOversized ??= repairs.oversized);
			let changed = false;
			for (const item of repairs.split) {
				if (whole.has(item) || splitListItems.has(item)) continue;
				splitListItems.add(item);
				changed = true;
			}
			if (changed) continue;
			if (repairs.breakBefore.some((item) => !oversized.has(item))) {
				// Reserve fitting rows already in one piece too, so later rows do not repeat the same defect after reflow.
				// Preserve genuine continuations: their content already spans pages without leaving its marker behind.
				for (const item of [...repairs.breakBefore, ...repairs.unsplit]) {
					if (oversized.has(item) || whole.has(item) || !splitListItems.has(item)) continue;
					whole.add(item);
					splitListItems.delete(item);
					changed = true;
				}
			}
			if (changed) continue;
			// shortcut: oversized rows need sequential marker repair until Forme supports atomic first fragments.
			const first = repairs.breakBefore.find((item) => oversized.has(item) && !breakBeforeListItems.has(item));
			if (first === undefined) {
				if (repairs.breakBefore.some((item) => !oversized.has(item)) && !misplacesABox(laidOut.result))
					throw new Error("The PDF engine could not keep a list marker with its content.");
				return laidOut;
			}
			breakBeforeListItems.add(first);
		}
	};

	let { result, warnings } = await layOut(false);
	let keepNestedRowsWhole = misplacesABox(result);
	if (keepNestedRowsWhole) ({ result, warnings } = await layOut(true));
	let misplaced = keepNestedRowsWhole && misplacesABox(result);
	let headers = entryPaginationRepairs(result.layout, renderedDocument, splitListItems);
	// shortcut: three repairs cap rendering cost until Forme supports keep-with-next and reliable nested pagination.
	for (let pass = 0; pass < 3; pass++) {
		// Only a misplaced box can result in an unplaced item or section. Finding which one
		// requires a full page map, so leave it off the ordinary rendering path.
		const unplaced = misplaced ? unplacedBlocks(result.layout).find((key) => !breakBeforeNodes.has(key)) : undefined;
		const reserveHeaders = headers.orphans.length > 0 && presenceAheadNodes.size === 0;
		// A heading placed out of the flow (Lapras) can't reserve space, so its section starts the next page instead.
		// A break moves what follows it on the same layout page only, so each of those pages gets its first one at once.
		const breaks = new Map<string, string>();
		if (unplaced) breaks.set("", unplaced);
		else if (!reserveHeaders)
			for (const section of headers.strandedSections) {
				const layoutPage = section.slice(0, section.indexOf("/"));
				if (!breakBeforeNodes.has(section) && !breaks.has(layoutPage)) breaks.set(layoutPage, section);
			}
		if (breaks.size === 0 && !reserveHeaders) break;
		// Reserve all first fragments together: the constraint remains valid after earlier entries move.
		if (reserveHeaders) for (const [key, height] of headers.presenceAhead) presenceAheadNodes.set(key, height);
		for (const key of breaks.values()) breakBeforeNodes.add(key);
		keepNestedRowsWhole ||= misplaced;
		({ result, warnings } = await layOut(keepNestedRowsWhole));
		misplaced = misplacesABox(result);
		headers = entryPaginationRepairs(result.layout, renderedDocument, splitListItems);
	}
	if (headers.orphans.length > 0) warnings.push("render defect: the engine couldn't keep a heading with its content");
	if (misplaced) warnings.push("render defect: the engine couldn't place a box; a page may be laid out wrong");

	const paintedPdf = renderedDocument ? await paintTextBackgrounds(engine, renderedDocument, result.pdf) : result.pdf;
	const pdf =
		!previewOnly && fonts.length > 0
			? await repairEmbeddedFonts(
					paintedPdf,
					fonts.map((font) => font.src as Uint8Array),
				).catch(() => {
					warnings.push("Could not repair the PDF's embedded fonts.");
					return paintedPdf;
				})
			: paintedPdf;
	const rendered: RenderedResume = {
		pdf,
		// Only interactive previews and Fit need element boxes. Avoid walking the entire
		// layout for every thumbnail, download and public export.
		get pageMap() {
			return extractPageMap(this.layout);
		},
		missingFonts: [...new Set(missing)],
		layout: result.layout,
		warnings: [
			...new Set([...fontWarnings, ...imageWarnings, ...warnings, ...result.warnings, ...missingGlyphWarnings]),
		],
	};
	return rendered;
}
