import type { RenderedNode } from "../../forme/testing";
import type { Template } from "@reactive-resume/schema/templates";
import type { TextItem } from "pdfjs-dist/types/src/display/api";
import { describe, expect, it } from "vite-plus/test";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { act, createElement } from "react";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { templateSchema } from "@reactive-resume/schema/templates";
import { ResumeDocument } from "../../document";
import { pdf, renderToBuffer } from "../../forme/testing";

type HeaderOptions = { css?: string; locale?: string; photo?: boolean };

const headerElement = (template: Template, { css = "", locale = "en-US", photo = false }: HeaderOptions = {}) => {
	const data = structuredClone(defaultResumeData);
	Object.assign(data.basics, { name: "Ada", headline: "Pioneer", email: "ada@example.com", location: "London" });
	data.picture.hidden = !photo;
	if (photo) data.picture.url = createCanvas(10, 10).toDataURL("image/png");
	data.metadata.typography.body.fontFamily = "Helvetica";
	data.metadata.typography.heading.fontFamily = "Helvetica";
	data.metadata.page.locale = locale;
	data.metadata.page.marginX = 30;
	data.metadata.layout.pages = [{ fullWidth: false, main: [], sidebar: [] }];
	data.metadata.stylesheet = { mode: "semantic", source: { languageVersion: 1, text: `@version 1; ${css}` } };
	return createElement(ResumeDocument, { data, template }) as unknown as Parameters<typeof renderToBuffer>[0];
};

const svgContents = (node: RenderedNode | null): string[] => {
	if (!node || !("children" in node)) return [];
	return [...(node.type === "SVG" ? [String(node.props.content)] : []), ...node.children.flatMap(svgContents)];
};

/** The fill of each contact icon, the only icons these resumes draw. */
const iconFills = (template: Template, css?: string) =>
	svgContents(pdf(headerElement(template, css ? { css } : {})).container.document).map(
		(content) => /fill="([^"]+)"/.exec(content)?.[1],
	);

const headerText = async (template: Template, options: HeaderOptions) => {
	let bytes: Uint8Array = new Uint8Array();
	await act(async () => {
		bytes = new Uint8Array(await renderToBuffer(headerElement(template, options)));
	});
	const loadingTask = getDocument({ data: bytes, useSystemFonts: true });
	try {
		const page = await (await loadingTask.promise).getPage(1);
		const items = (await page.getTextContent()).items.filter((item): item is TextItem => "str" in item);
		const edges = (text: string) => {
			const item = items.find(({ str }) => str.toLowerCase() === text);
			if (!item) throw new Error(`Missing PDF text: ${text}`);
			const left: number = item.transform[4];
			return { left, right: left + item.width, center: left + item.width / 2 };
		};
		return { name: edges("ada"), headline: edges("pioneer") };
	} finally {
		await loadingTask.destroy();
	}
};

describe("custom styles over a template's header (#4006)", () => {
	it.each(templateSchema.options)("recolors %s contact icons only through a rule on the icon", (template) => {
		const defaults = iconFills(template);
		expect(defaults).toHaveLength(2);
		expect(iconFills(template, "header icon { color: #12ab34; }")).toEqual(["#12ab34", "#12ab34"]);
		expect(iconFills(template, "header { color: #12ab34; }")).toEqual(defaults);
	});

	describe.each(["glalie", "azurill", "bronzor", "persian"] as const)("%s", (template) => {
		it.each([
			{ locale: "en-US", photo: false },
			{ locale: "en-US", photo: true },
			{ locale: "ar-SA", photo: false },
			{ locale: "ar-SA", photo: true },
		])("moves the name and headline with text-align ($locale, photo: $photo)", async (options) => {
			const centered = await headerText(template, options);
			const left = await headerText(template, { ...options, css: "name, headline { text-align: left; }" });
			const right = await headerText(template, { ...options, css: "header { text-align: right; }" });

			expect(Math.abs(centered.name.center - centered.headline.center)).toBeLessThan(1);
			expect(left.name.left).toBeLessThan(centered.name.left - 20);
			expect(left.headline.left).toBeCloseTo(left.name.left, 0);
			expect(right.name.right).toBeGreaterThan(centered.name.right + 20);
			expect(Math.abs(right.headline.right - right.name.right)).toBeLessThan(2);
		});
	});

	it.each(["onyx", "lapras"] as const)("moves the right-to-left %s name to the left", async (template) => {
		const start = await headerText(template, { locale: "ar-SA" });
		const left = await headerText(template, { locale: "ar-SA", css: "name, headline { text-align: left; }" });

		expect(start.name.right).toBeCloseTo(start.headline.right, 0);
		expect(left.name.left).toBeLessThan(start.name.left - 20);
		expect(left.headline.left).toBeCloseTo(left.name.left, 0);
	});
});
