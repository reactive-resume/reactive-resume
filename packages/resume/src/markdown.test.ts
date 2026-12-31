import type { SectionType } from "@reactive-resume/schema/resume/data";
import { describe, expect, it } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { copyCoverLetterStyle, createCoverLetterResumeData } from "./cover-letter";
import { createEntry } from "./entries";
import { getResumeExportData } from "./export-sections";
import { buildMarkdown, htmlToMarkdown } from "./markdown";

// A letter's document, as the letter export builds it: resume data with one cover-letter section.
const withLetter = () => {
	const data = structuredClone(sampleResumeData);
	const letter = createCoverLetterResumeData({
		name: "Cover Letter",
		recipient: "<p>Hiring Manager</p>",
		content: "<p>Dear Hiring Manager,</p><p>I'm excited to apply.</p>",
		style: copyCoverLetterStyle(data, "letter-section", "letter-item"),
	});
	data.customSections.push(...letter.customSections);
	data.metadata.layout.pages.push({ fullWidth: true, main: ["letter-section"], sidebar: [] });
	return data;
};

describe("htmlToMarkdown", () => {
	it("bounds repeated work and indentation across nested lists", () => {
		const rows = "<li>line</li>".repeat(1000);
		const nested = "<ul><li>parent".repeat(30) + `<ul>${rows}</ul>` + "</li></ul>".repeat(30);
		expect(() => htmlToMarkdown(nested)).toThrow("too complex");
	});
	it("preserves numbered-list starts and inline formatting", () => {
		expect(
			htmlToMarkdown(
				'<ol start="3"><li><p><strong>Lead</strong> <em>work</em> with <a href="https://example.com"><strong>proof</strong></a></p></li><li><p><s>Old</s> <u>New</u></p></li></ol>',
			),
		).toBe("3. **Lead** _work_ with [**proof**](https://example.com/)\n4. ~~Old~~ <u>New</u>");
	});
	it("keeps nested list markers beneath their parent", () => {
		expect(htmlToMarkdown("<ul><li><p>Parent</p><ol><li><p>Child</p></li></ol></li></ul>")).toBe(
			"- Parent\n\n  1. Child",
		);
	});
	it("converts the constrained tiptap tag set", () => {
		const html = "<p>Led <strong>teams</strong> of <em>engineers</em>.</p><ul><li>Shipped X</li><li>Owned Y</li></ul>";
		expect(htmlToMarkdown(html)).toBe("Led **teams** of _engineers_.\n\n- Shipped X\n- Owned Y");
	});

	it("converts anchors to Markdown links and decodes entities", () => {
		expect(htmlToMarkdown('<p>See <a href="https://x.com">Tom &amp; Jerry</a></p>')).toBe(
			"See [Tom & Jerry](https://x.com/)",
		);
	});

	it("keeps angle brackets that are part of the text in lists and links", () => {
		const item = (text: string) => `<li><p>${text}</p></li>`;
		expect(
			htmlToMarkdown(
				`<ul>${item("Cut p95 latency to &lt;100 ms")}${item("Hired 4 engineers")}${item("Grew revenue by &gt;50%")}</ul>`,
			),
		).toBe("- Cut p95 latency to <100 ms\n- Hired 4 engineers\n- Grew revenue by >50%");
		expect(htmlToMarkdown(`<ul><li><p>Java</p><ol>${item("List&lt;String&gt;")}</ol></li></ul>`)).toBe(
			"- Java\n\n  1. List<String>",
		);
		expect(htmlToMarkdown('<p><a href="https://x.com">Map&lt;K, V&gt;</a></p>')).toBe("[Map<K, V>](https://x.com/)");
	});

	it("decodes entities once at any depth", () => {
		const html = "<p>&amp;lt;b&amp;gt;</p>";
		expect(htmlToMarkdown(html)).toBe("&lt;b&gt;");
		expect(htmlToMarkdown(`<ul><li>${html}</li></ul>`)).toBe("- &lt;b&gt;");
	});
});

describe("buildMarkdown", () => {
	it("leaves out the sidebar of a full-width page, as the PDF, DOCX and ODT exports do", () => {
		const withSidebar = (fullWidth: boolean) => {
			const data = structuredClone(sampleResumeData);
			const skill = data.sections.skills.items[0];
			if (!skill) throw new Error("Missing skill fixture");
			skill.name = "Zymurgy";
			data.metadata.layout.pages = [{ fullWidth, main: ["experience"], sidebar: ["skills"] }];
			return buildMarkdown(data);
		};
		expect(withSidebar(false)).toContain("- **Zymurgy**");
		expect(withSidebar(true)).not.toContain("Zymurgy");
	});

	it("keeps experience descriptions when visible or blank roles are present", () => {
		const data = structuredClone(sampleResumeData);
		const item = data.sections.experience.items[0];
		if (!item) throw new Error("Missing experience fixture");
		item.description = "<p>Company-wide impact</p>";
		item.roles = [{ id: "role", position: "Lead", period: "", description: "<p>Role impact</p>" }];
		expect(buildMarkdown(data)).toContain("Company-wide impact");
		expect(buildMarkdown(data)).toContain("Role impact");
		item.roles = [{ id: "blank-role", position: " ", period: "", description: "<p>Role impact</p>" }];
		expect(buildMarkdown(data)).toContain(`### ${item.company} — ${item.position}`);
		expect(buildMarkdown(data)).not.toContain("Role impact");
	});

	it.each([
		["Software Engineer", "### Acme — Software Engineer (2018)\n\n_Team Lead_"],
		[" Team Lead ", "### Acme (2018)\n\n_Team Lead_"],
		["  ", "### Acme (2018)\n\n_Team Lead_"],
	])("prints an entry's position %j above its roles unless a role repeats it", (position, expected) => {
		const data = structuredClone(sampleResumeData);
		const [item] = data.sections.experience.items;
		if (!item) throw new Error("Missing experience fixture");
		Object.assign(item, { company: "Acme", position, location: "", companyDescription: "", period: "2018" });
		item.roles = [{ id: "role", position: "Team Lead", period: "", description: "" }];
		data.customSections = [{ ...data.sections.experience, id: "custom", type: "experience", title: "Custom" }];
		data.metadata.layout.pages = [{ fullWidth: true, main: ["experience", "custom"], sidebar: [] }];
		expect(buildMarkdown(data).split(expected)).toHaveLength(3);
	});

	it.each([
		["", ""],
		["<p>Reliable <strong>teammate</strong>.</p>", "\n\n  Reliable **teammate**."],
		["<p>Reliable teammate.</p><p>Strong leader.</p>", "\n\n  Reliable teammate.\n\n  Strong leader."],
		["<ul><li><p>Leadership</p><ol><li><p>Mentoring</p></li></ol></li></ul>", "\n\n  - Leadership\n\n    1. Mentoring"],
	])("keeps reference descriptions inside their list item: %s", (description, expected) => {
		const data = structuredClone(sampleResumeData);
		const item = data.sections.references.items[0];
		if (!item) throw new Error("Missing reference fixture");
		item.name = "Alex Example";
		item.description = description;
		data.sections.references.items.push({ ...item, id: "second-reference", name: "Next reference", description: "" });
		data.metadata.layout.pages = [{ fullWidth: true, main: ["references"], sidebar: [] }];
		expect(buildMarkdown(data)).toContain(`- **Alex Example**${expected}\n- **Next reference**\n`);
	});

	it("renders volunteer location below the heading", () => {
		const data = structuredClone(sampleResumeData);
		const item = data.sections.volunteer.items[0];
		if (!item) throw new Error("Missing volunteer fixture");
		item.location = "Remote";
		data.metadata.layout.pages = [{ fullWidth: true, main: ["volunteer"], sidebar: [] }];
		expect(buildMarkdown(data)).toContain(`### ${item.organization} (${item.period})\n\n_Remote_\n\n`);
	});

	it("renders descriptions in custom references sections", () => {
		const data = structuredClone(sampleResumeData);
		const item = data.sections.references.items[0];
		if (!item) throw new Error("Missing reference fixture");
		data.customSections.push({
			...data.sections.references,
			id: "custom-references",
			type: "references",
			title: "Testimonials",
			items: [{ ...item, name: "Alex Example", description: "<p>Excellent collaborator.</p>" }],
		});
		data.metadata.layout.pages = [{ fullWidth: true, main: ["custom-references"], sidebar: [] }];
		expect(buildMarkdown(data)).toContain("## Testimonials\n\n- **Alex Example**\n\n  Excellent collaborator.\n");
	});

	it("prints an experience entry's company description under its heading", () => {
		const data = structuredClone(sampleResumeData);
		const item = data.sections.experience.items[0];
		if (!item) throw new Error("Missing experience fixture");
		item.companyDescription = "Independent design studio";
		const md = buildMarkdown(data);
		expect(md.indexOf("Independent design studio")).toBeGreaterThan(md.indexOf(`### ${item.company}`));
		// Plain text: a leading "#" isn't a heading.
		item.companyDescription = "# Independent design studio";
		expect(buildMarkdown(data)).toContain("\n\n_# Independent design studio_\n\n");
		item.roles = [{ id: "role", position: "Lead", period: "", description: "" }];
		expect(buildMarkdown(data)).toContain("Independent design studio");
	});

	it("renders experience entries read straight from storage without a company description", () => {
		const data = structuredClone(sampleResumeData);
		for (const item of data.sections.experience.items as Partial<(typeof data.sections.experience.items)[number]>[])
			delete item.companyDescription;
		data.metadata.layout.pages = [{ fullWidth: true, main: ["experience"], sidebar: [] }];
		expect(() => buildMarkdown(data)).not.toThrow();
	});

	it.each(Object.keys(sampleResumeData.sections) as SectionType[])(
		"leaves out %s and its heading while its only entry is a draft",
		(type) => {
			const data = structuredClone(sampleResumeData);
			Object.assign(data.sections[type], { items: [createEntry(type)] });
			data.metadata.layout.pages = [{ fullWidth: true, main: [type], sidebar: [] }];
			expect(buildMarkdown(data, () => "Section heading")).not.toContain("Section heading");
		},
	);

	it("prints named entries without the drafts beside them in built-in and custom sections", () => {
		const data = structuredClone(sampleResumeData);
		const item = data.sections.projects.items[0];
		if (!item) throw new Error("Missing project fixture");
		data.sections.projects.items = [
			{ ...item, id: "draft", name: " ", description: "<p>Draft text</p>" },
			{ ...item, id: "named", name: "Named project", description: "<p>Finished text</p>" },
		];
		data.customSections.push({ ...data.sections.projects, id: "custom-projects", type: "projects" });
		data.metadata.layout.pages = [{ fullWidth: true, main: ["projects", "custom-projects"], sidebar: [] }];

		const markdown = buildMarkdown(data);
		expect(markdown).not.toContain("Draft text");
		expect(markdown.split("Finished text")).toHaveLength(3);
	});

	// Section titles are stored empty and resolved by the caller; mimic that with a simple resolver.
	const resolveTitle = (sectionId: string) =>
		({ summary: "Summary", experience: "Experience", education: "Education" })[sectionId];
	const md = buildMarkdown(getResumeExportData(sampleResumeData, "resume"), resolveTitle);

	it("renders resolved section headings as H2", () => {
		expect(md).toContain("## Experience");
	});

	it("ends with a single trailing newline and never contains raw HTML tags", () => {
		expect(md.endsWith("\n")).toBe(true);
		expect(md.endsWith("\n\n")).toBe(false);
		expect(md).not.toMatch(/<[a-z][^>]*>/i);
	});

	it("renders the cover-letter scope without resume header or section heading", () => {
		const cover = buildMarkdown(getResumeExportData(withLetter(), "cover-letter"));

		expect(cover).toContain("Dear Hiring Manager");
		expect(cover).not.toContain(`# ${sampleResumeData.basics.name}`);
		expect(cover).not.toContain(`_${sampleResumeData.basics.headline}_`);
		expect(cover).not.toContain("## Cover Letter");
	});

	it("renders the sender block for a standalone letter export that asks for it", () => {
		const cover = buildMarkdown(getResumeExportData(withLetter(), "cover-letter"), undefined, {
			includeCoverLetterHeader: true,
		});

		expect(cover).toContain(`# ${sampleResumeData.basics.name}`);
		expect(cover).toContain(`_${sampleResumeData.basics.headline}_`);
		for (const value of [
			"david.kowalski@email.com",
			"+1 (555) 291-4756",
			"Seattle, WA",
			"davidkowalski.games",
			"github.com/dkowalski-dev",
			"itch.io/dkowalski",
		]) {
			expect(cover).toContain(value);
		}
		expect(cover.indexOf(`# ${sampleResumeData.basics.name}`)).toBeLessThan(cover.indexOf("Hiring Manager"));
		expect(cover).toContain("Dear Hiring Manager");
		expect(cover).not.toContain("## Cover Letter");
	});
});
