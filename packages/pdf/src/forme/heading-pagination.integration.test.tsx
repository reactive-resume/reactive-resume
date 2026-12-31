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
