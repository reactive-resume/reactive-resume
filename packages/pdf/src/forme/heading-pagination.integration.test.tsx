import type { ElementInfo } from "@formepdf/core";
import { expect, it } from "vite-plus/test";
import * as forme from "@formepdf/core";
import { act } from "react";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { renderResume } from "./render";

const website = { url: "", label: "", inlineLink: false };

type Template = "lapras" | "onyx" | "rhyhorn";

type Options = {
	template: Template;
	section: "awards" | "languages" | "projects";
	icons: boolean;
	lines: number;
};

/** The summary pushes the section after it down the page, one line at a time. */
const resumeWith = ({ template, section, icons, lines }: Options) => {
	const data = structuredClone(defaultResumeData);
	data.basics.name = "Synthetic Resume";
	data.picture.hidden = true;
	data.metadata.template = template;
	data.metadata.typography.body = { fontFamily: "Helvetica", fontWeights: ["400"], fontSize: 10, lineHeight: 1.5 };
	data.metadata.typography.heading = { fontFamily: "Helvetica", fontWeights: ["700"], fontSize: 14, lineHeight: 1.5 };
	data.metadata.page = { ...data.metadata.page, hideSectionIcons: !icons };
	data.metadata.layout.pages = [{ fullWidth: true, main: ["summary", section], sidebar: [] }];
	data.summary.title = "SUMMARY_TITLE";
	data.summary.content = Array.from({ length: lines }, (_, index) => `<p>FILLER_${index}</p>`).join("");
	data.sections[section].title = "SECTION_TITLE";
	data.sections.awards.items = [
		{
			id: "award",
			hidden: false,
			title: "FIRST_ENTRY",
			awarder: "Fictional Jury",
			date: "",
			description: "<p>Text</p>",
			website,
		},
	];
	data.sections.languages.columns = 3;
	data.sections.languages.items = ["FIRST_ENTRY", "SECOND_ENTRY", "THIRD_ENTRY"].map((language) => ({
		id: language,
		hidden: false,
		language,
		fluency: "Fluent",
		level: 4,
	}));
	data.sections.projects.items = [
		{
			id: "project",
			hidden: false,
			name: "FIRST_ENTRY",
			period: "",
			website,
			description: Array.from({ length: 80 }, (_, index) => `<p>PROJECT_LINE_${index}</p>`).join(""),
		},
	];
	return data;
};

/** Where a text is drawn: the bottom of a heading's last line, the top of an entry's first. */
const find = (pages: { elements: ElementInfo[] }[], content: string) => {
	for (const [page, { elements }] of pages.entries()) {
		const visit = (element: ElementInfo): ElementInfo | undefined =>
			element.kind === "Text" && element.textContent?.includes(content)
				? element
				: element.children.map(visit).find((found) => found !== undefined);
		const found = elements.map(visit).find((element) => element !== undefined);
		if (found) return { page, top: found.y, bottom: found.y + found.height };
	}
	throw new Error(`${content} is missing`);
};

// Onyx draws a plain heading, Rhyhorn one with a border, which Forme gets as a text in a box, and Lapras places it
// on the border of the section, out of the flow.
it.each(
	(["onyx", "rhyhorn", "lapras"] as const).flatMap((template) =>
		(["awards", "languages", "projects"] as const).flatMap((section) =>
			[false, true].map((icons) => ({ template, section, icons })),
		),
	),
)("keeps the $section heading above its first entry in $template (icons: $icons)", async (options) => {
	const headingPages = new Set<number>();
	// Every offset around the page's end: the heading has to fit there, then move together with its entry.
	for (let lines = 28; lines <= 44; lines++) {
		const result = await act(() => renderResume(forme, { data: resumeWith({ ...options, lines }) }));
		const heading = find(result.layout.pages, "SECTION_TITLE");
		const entry = find(result.layout.pages, "FIRST_ENTRY");
		expect(heading.page, `${lines} lines: page`).toBe(entry.page);
		expect(heading.bottom, `${lines} lines: position`).toBeLessThanOrEqual(entry.top + 0.1);
		expect(result.warnings).toEqual([]);
		headingPages.add(heading.page);
	}
	expect([...headingPages]).toEqual([0, 1]);
});

// Forme splits a text of four lines or more, so that at least two stay together on each page.
it.each(["onyx", "rhyhorn"] as const)("keeps a heading of five lines whole above its entry in %s", async (template) => {
	const headingPages = new Set<number>();
	for (let lines = 26; lines <= 36; lines++) {
		const data = resumeWith({ template, section: "awards", icons: false, lines });
		data.sections.awards.title = `HEADING_START ${"Honors and Distinctions ".repeat(9)}HEADING_END`;
		const { layout, warnings } = await act(() => renderResume(forme, { data }));
		const start = find(layout.pages, "HEADING_START");
		const end = find(layout.pages, "HEADING_END");
		expect(end.page, `${lines} lines: heading`).toBe(start.page);
		expect(end.top - start.top, `${lines} lines: height`).toBeGreaterThan(60);
		expect(find(layout.pages, "FIRST_ENTRY").page, `${lines} lines: entry`).toBe(start.page);
		expect(warnings).toEqual([]);
		headingPages.add(start.page);
	}
	expect([...headingPages]).toEqual([0, 1]);
});

it("keeps headings placed out of the flow above their first entries on three layout pages at once", async () => {
	const sections = ["awards", "languages", "projects"] as const;
	for (let lines = 36; lines <= 44; lines++) {
		const data = resumeWith({ template: "lapras", section: "awards", icons: false, lines });
		// The first page has the header, so the same filler ends at the same height on the three others.
		data.metadata.layout.pages = [
			{ fullWidth: true, main: [], sidebar: [] },
			...sections.map((section) => ({ fullWidth: true, main: [`filler-${section}`, section], sidebar: [] })),
		];
		data.customSections = sections.map((section) => ({
			...data.summary,
			id: `filler-${section}`,
			type: "summary",
			items: [{ id: `filler-item-${section}`, hidden: false, content: data.summary.content }],
		}));
		for (const section of sections) data.sections[section].title = `TITLE_${section}`;
		for (const award of data.sections.awards.items) award.title = "ENTRY_awards";
		for (const language of data.sections.languages.items) language.language = "ENTRY_languages";
		for (const project of data.sections.projects.items) project.name = "ENTRY_projects";

		const { layout, warnings } = await act(() => renderResume(forme, { data }));
		expect(warnings, `${lines} lines`).toEqual([]);
		for (const section of sections)
			expect(find(layout.pages, `TITLE_${section}`).page, `${lines} lines: ${section}`).toBe(
				find(layout.pages, `ENTRY_${section}`).page,
			);
	}
});

it("keeps the spacing of inline skills when another section's heading moves", async () => {
	const spacings = new Set<string>();
	for (let lines = 28; lines <= 44; lines++) {
		const data = resumeWith({ template: "onyx", section: "languages", icons: false, lines });
		data.metadata.layout.pages = [{ fullWidth: true, main: ["summary", "languages", "skills"], sidebar: [] }];
		data.sections.skills.layout = "inline";
		data.sections.skills.items = Array.from({ length: 23 }, (_, index) => ({
			id: `skill-${index}`,
			hidden: false,
			icon: "",
			iconColor: "",
			name: `SKILL_${index}_NAME`,
			proficiency: "",
			level: 0,
			keywords: ["Keyword"],
		}));
		const { layout } = await act(() => renderResume(forme, { data }));
		const previous = find(layout.pages, "SKILL_21_NAME");
		const last = find(layout.pages, "SKILL_22_NAME");
		if (previous.page === last.page) spacings.add((last.top - previous.top).toFixed(1));
	}
	expect(spacings.size).toBe(1);
});

// The long project splits over two pages, where the layout has no box for it or its container.
it.each(
	(["awards", "projects"] as const).flatMap((section) =>
		["item", "section-items"].map((selector) => ({ section, selector })),
	),
)("leaves the $section heading in place when a stylesheet breaks before $selector", async ({ section, selector }) => {
	const data = resumeWith({ template: "onyx", section, icons: false, lines: 6 });
	data.metadata.stylesheet = {
		mode: "semantic",
		source: { languageVersion: 1, text: `@version 1; section[type="${section}"] ${selector} { break-before: page; }` },
	};
	const { layout, warnings } = await act(() => renderResume(forme, { data }));
	expect(warnings).toEqual([]);
	expect(find(layout.pages, "SECTION_TITLE").page).toBe(0);
	expect(find(layout.pages, "FIRST_ENTRY").page).toBe(1);
});
