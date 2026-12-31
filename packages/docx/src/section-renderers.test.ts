// @vitest-environment happy-dom

import type { CustomSection, ResumeData } from "@reactive-resume/schema/resume/data";
import { describe, expect, it } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { getDefaultSectionIconName } from "@reactive-resume/schema/resume/section-icons";
import { renderBuiltInSection, renderCustomSection, renderSummary, setRenderConfig } from "./section-renderers";

const baseConfig = {
	headingFont: "Inter",
	headingSizeHalfPt: 28,
	bodyFont: "Inter",
	bodySizeHalfPt: 20,
	textColorHex: "111111",
	primaryColorHex: "0563C1",
};

setRenderConfig(baseConfig);

const HEX = "#0563C1";

describe("renderSummary", () => {
	it("returns [] when the section is hidden", () => {
		const summary: ResumeData["summary"] = {
			title: "Summary",
			icon: getDefaultSectionIconName("summary"),
			content: "<p>Hello</p>",
			hidden: true,
			showHeading: true,
			columns: 1,
			keepTogether: false,
			startOnNewPage: false,
		};
		expect(renderSummary(summary, HEX)).toEqual([]);
	});

	it("includes a heading paragraph when both title and content are present", () => {
		const summary: ResumeData["summary"] = {
			title: "Summary",
			icon: getDefaultSectionIconName("summary"),
			content: "<p>Hello world</p>",
			hidden: false,
			showHeading: true,
			columns: 1,
			keepTogether: false,
			startOnNewPage: false,
		};
		const paragraphs = renderSummary(summary, HEX);
		// One heading + the htmlToParagraphs output for one <p>.
		expect(paragraphs).toHaveLength(2);
	});

	it("omits a disabled heading while retaining summary content", () => {
		const summary: ResumeData["summary"] = {
			title: "Summary",
			icon: getDefaultSectionIconName("summary"),
			content: "<p>Hello world</p>",
			hidden: false,
			showHeading: false,
			columns: 1,
			keepTogether: false,
			startOnNewPage: false,
		};

		const paragraphs = renderSummary(summary, HEX);

		expect(paragraphs).toHaveLength(1);
	});
});

describe("renderCustomSection", () => {
	const baseCustom: CustomSection = {
		id: "custom-1",
		type: "summary",
		title: "Notes",
		icon: getDefaultSectionIconName("summary"),
		columns: 1,
		hidden: false,
		showHeading: true,
		keepTogether: false,
		startOnNewPage: false,
		items: [],
	};

	it("returns [] when every item is hidden", () => {
		const section: CustomSection = {
			...baseCustom,
			items: [{ id: "x", hidden: true } as never],
		};
		expect(renderCustomSection(section, HEX)).toEqual([]);
	});

	it("renders recipient + content for a cover-letter custom section", () => {
		const section: CustomSection = {
			...baseCustom,
			type: "cover-letter",
			title: "Cover Letter",
			items: [
				{
					id: "x",
					hidden: false,
					recipient: "<p>Dear Jane,</p>",
					content: "<p>Body</p>",
				} as never,
			],
		};
		const paragraphs = renderCustomSection(section, HEX);
		expect(paragraphs).toHaveLength(2);
	});
});

describe("experience", () => {
	it("prints the company description after the company, with or without roles", () => {
		const section = structuredClone(sampleResumeData.sections.experience);
		const [item] = section.items;
		if (!item) throw new Error("Missing experience fixture");
		section.items = [item];
		item.companyDescription = "Independent design studio";
		const text = () => JSON.stringify(renderBuiltInSection("experience", section, HEX));
		expect(text()).toContain("Independent design studio");
		item.roles = [{ id: "role", position: "Lead", period: "2024", description: "" }];
		expect(text()).toContain("Independent design studio");
		item.companyDescription = "  ";
		expect(text()).not.toContain('"  "');
	});

	it("prints the entry's position above its roles unless a role repeats it", () => {
		const section = structuredClone(sampleResumeData.sections.experience);
		const [item] = section.items;
		if (!item) throw new Error("Missing experience fixture");
		section.items = [item];
		item.position = "Software Engineer";
		item.roles = [{ id: "role", position: "Team Lead", period: "2024", description: "" }];
		const text = () => JSON.stringify(renderBuiltInSection("experience", section, HEX));
		expect(text()).toContain(" — Software Engineer");
		expect(text().indexOf("Software Engineer")).toBeLessThan(text().indexOf("Team Lead"));
		item.position = "Team Lead";
		expect(text()).toContain("Team Lead");
		expect(text()).not.toContain(" — Team Lead");
	});
});

describe("draft entries", () => {
	it("prints named entries without the drafts beside them in built-in and custom sections", () => {
		const item = sampleResumeData.sections.projects.items[0];
		if (!item) throw new Error("Missing project fixture");
		const website = { ...item.website, url: "" };
		const draft = { ...item, id: "draft", name: " ", website, description: "<p>Draft text</p>" };
		const named = { ...item, id: "named", name: "Named project", website, description: "<p>Finished text</p>" };
		const section = { ...sampleResumeData.sections.projects, title: "Projects", items: [draft, named] };

		for (const paragraphs of [
			renderBuiltInSection("projects", section, HEX),
			renderCustomSection({ ...section, id: "custom-projects", type: "projects" }, HEX),
		]) {
			const xml = JSON.stringify(paragraphs.map((paragraph) => paragraph.prepForXml({ stack: [] } as never)));
			expect(xml).toContain("Finished text");
			expect(xml).not.toContain("Draft text");
		}
		expect(renderBuiltInSection("projects", { ...section, items: [draft] }, HEX)).toEqual([]);
	});
});
