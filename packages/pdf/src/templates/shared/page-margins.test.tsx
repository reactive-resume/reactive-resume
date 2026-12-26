import type { Template } from "@reactive-resume/schema/templates";
import type { TextItem } from "pdfjs-dist/types/src/display/api";
import { describe, expect, it } from "vite-plus/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { act, createElement } from "react";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { templateSchema } from "@reactive-resume/schema/templates";
import { ResumeDocument } from "../../document";
import { renderToBuffer } from "../../forme/testing";
import { rasterizePdf } from "../../semantic/test/rasterize-pdf";

const renderOverflow = async (
	template: Template,
	placement: "main" | "sidebar",
	locale = "en-US",
	explicitPage?: { fullWidth: boolean },
) => {
	const data = structuredClone(defaultResumeData);
	data.basics.name = "Margin Audit";
	data.metadata.stylesheet = { mode: "semantic", source: { languageVersion: 1, text: "@version 1;" } };
	data.metadata.typography.body.fontFamily = "Helvetica";
	data.metadata.typography.heading.fontFamily = "Helvetica";
	data.metadata.page.marginY = 48;
	data.metadata.page.locale = locale;
	data.metadata.page.marginX = 30;
	data.metadata.layout.pages = [
		{
			fullWidth: explicitPage?.fullWidth ?? false,
			main: placement === "main" ? ["experience"] : [],
			sidebar: placement === "sidebar" ? ["experience"] : [],
		},
	];
	if (explicitPage) data.metadata.layout.pages.unshift({ fullWidth: false, main: [], sidebar: [] });
	data.sections.experience.items = [
		{
			id: "experience",
			hidden: false,
			company: "Company",
			companyDescription: "",
			position: "Engineer",
			location: "City",
			period: "2020",
			roles: [],
			website: { url: "", label: "", inlineLink: false },
			description: Array.from(
				{ length: explicitPage ? 1 : 60 },
				(_, index) => `<p>Body line ${index} with work details and sample content for page flow.</p>`,
			).join(""),
		},
	];
	const element = createElement(ResumeDocument, { data, template }) as unknown as Parameters<typeof renderToBuffer>[0];
	let bytes: Uint8Array = new Uint8Array();
	await act(async () => {
		bytes = new Uint8Array(await renderToBuffer(element));
	});
	const rasters =
		!explicitPage && placement === "main" && template !== "pikachu" && template !== "onyx"
			? await rasterizePdf(bytes.slice())
			: [];
	const loadingTask = getDocument({ data: bytes, useSystemFonts: true });
	try {
		const document = await loadingTask.promise;
		const pages: { height: number; lines: TextItem[] }[] = [];
		for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
			const page = await document.getPage(pageNumber);
			const text = await page.getTextContent();
			pages.push({
				height: page.getViewport({ scale: 1 }).height,
				lines: text.items.filter((item): item is TextItem => "str" in item && Boolean(item.str.trim())),
			});
		}
		return { pages, rasters };
	} finally {
		await loadingTask.destroy();
	}
};

describe("physical page margins (#3337, #3175)", () => {
	it.each(["ditgar", "glalie"] as const)(
		"keeps overflowing main content inside vertical margins (%s)",
		async (template) => {
			const { pages, rasters } = await renderOverflow(template, "main");
			expect(pages.length).toBeGreaterThan(1);
			const firstPage = pages[0];
			if (!firstPage) throw new Error("Missing first PDF page");
			const name = firstPage.lines.find((line) => line.str === "Margin Audit");
			if (!name) throw new Error("Missing first-page header");
			// The header's box starts at the 48pt margin; its first baseline sits by the font's ascent below that.
			expect(firstPage.height - name.transform[5] - name.height).toBeCloseTo(47.93, 1);
			const corner = (pageIndex: number, right: boolean, bottom: boolean) => {
				const raster = rasters[pageIndex];
				if (!raster) throw new Error("Missing rasterized PDF page");
				const x = right ? raster.width - 4 : 3;
				const y = bottom ? raster.height - 4 : 3;
				// oxlint-disable-next-line unicorn/no-useless-spread -- Convert the Uint8Array pixel to a plain RGB array for assertions.
				return [...raster.data.slice((y * raster.width + x) * 4, (y * raster.width + x) * 4 + 3)];
			};
			const white = [255, 255, 255];
			const red = [220, 38, 38];
			const tint = [248, 212, 212];
			// Glalie's single 36% band: what its former pair of 20% layers added up to.
			const doubleTint = [242, 177, 177];
			expect(corner(0, false, false)).toEqual(template === "glalie" ? doubleTint : red);
			for (let index = 0; index < rasters.length; index++) {
				const sidebarColor = template === "ditgar" ? tint : doubleTint;
				expect(corner(index, false, true)).toEqual(sidebarColor);
				expect(corner(index, true, true)).toEqual(white);
				if (index > 0) {
					expect(corner(index, false, false)).toEqual(sidebarColor);
					expect(corner(index, true, false)).toEqual(white);
				}
			}
			const bodyLines = pages.flatMap((page) => page.lines.filter((line) => line.str.startsWith("Body line")));
			expect(bodyLines).toHaveLength(60);
			for (const [index, page] of pages.entries()) {
				for (const line of page.lines) {
					// Standard Helvetica glyph bounds can extend about 2pt above the line box.
					expect(
						page.height - line.transform[5] - line.height,
						`${template} page ${index + 1}: ${line.str}`,
					).toBeGreaterThanOrEqual(45.8);
					expect(line.transform[5], `${template} page ${index + 1}: ${line.str}`).toBeGreaterThanOrEqual(47);
				}
			}
		},
	);
	it.each(["glalie"] as const)(
		"starts explicit headerless pages at the margin (fullWidth: false, %s)",
		async (template) => {
			const { pages } = await renderOverflow(template, "main", "en-US", { fullWidth: false });
			expect(pages).toHaveLength(2);
			const page = pages[1];
			if (!page) throw new Error("Missing explicit second page");
			expect(page.lines.some((line) => line.str === "Margin Audit")).toBe(false);
			const top = Math.min(...page.lines.map((line) => page.height - line.transform[5] - line.height));
			expect(top).toBeGreaterThanOrEqual(45.8);
			expect(top).toBeLessThanOrEqual(54);
			expect(page.lines.some((line) => line.str.startsWith("Body line 0"))).toBe(true);
		},
	);
});

const renderSides = async (template: Template, locale: string) => {
	const data = structuredClone(defaultResumeData);
	data.basics.name = "Margin Audit";
	data.metadata.template = template;
	data.metadata.typography.body.fontFamily = "Helvetica";
	data.metadata.typography.heading.fontFamily = "Helvetica";
	data.metadata.page.locale = locale;
	Object.assign(data.metadata.page, { marginTop: 60, marginRight: 20, marginBottom: 40, marginLeft: 72 });
	data.metadata.layout.pages = [{ fullWidth: true, main: ["experience"], sidebar: [] }];
	data.sections.experience.items = [
		{
			id: "experience",
			hidden: false,
			company: "Company",
			position: "Engineer",
			location: "City",
			period: "2020",
			roles: [],
			website: { url: "", label: "", inlineLink: false },
			description:
				"<p>Body line with work details and sample content that is long enough to wrap across the full line width of the page.</p>",
		},
	];
	const element = createElement(ResumeDocument, { data, template }) as unknown as Parameters<typeof renderToBuffer>[0];
	let bytes: Uint8Array = new Uint8Array();
	await act(async () => {
		bytes = new Uint8Array(await renderToBuffer(element));
	});
	const loadingTask = getDocument({ data: bytes, useSystemFonts: true });
	try {
		const page = await (await loadingTask.promise).getPage(1);
		const { width, height } = page.getViewport({ scale: 1 });
		const lines = (await page.getTextContent()).items.filter(
			(item): item is TextItem => "str" in item && Boolean(item.str.trim()),
		);
		return {
			left: Math.min(...lines.map((line) => line.transform[4])),
			right: width - Math.max(...lines.map((line) => line.transform[4] + line.width)),
			top: Math.min(...lines.map((line) => height - line.transform[5] - line.height)),
		};
	} finally {
		await loadingTask.destroy();
	}
};

describe("individual page margins", () => {
	// Margins of 60 top, 20 right, 40 bottom and 72 left points. Text may start a few points inside a template's own
	// insets (Lapras' card, Porygon's frame); right-to-left runs report up to about 5pt of glyph overshoot.
	it.each(templateSchema.options)("keeps text inside each margin and reaches the start one (%s)", async (template) => {
		const ltr = await renderSides(template, "en-US");
		expect(ltr.top).toBeGreaterThanOrEqual(55);
		expect(ltr.left).toBeGreaterThanOrEqual(71.5);
		expect(ltr.right).toBeGreaterThanOrEqual(19.5);
		// Glalie centers its first-page header in a column beside the main one, so nothing starts at its left edge.
		if (template !== "glalie") expect(ltr.left).toBeLessThanOrEqual(78);

		const rtl = await renderSides(template, "ar-SA");
		expect(rtl.left).toBeGreaterThanOrEqual(71.5);
		expect(rtl.right).toBeGreaterThanOrEqual(15);
		expect(rtl.right).toBeLessThanOrEqual(26);
	});
});
