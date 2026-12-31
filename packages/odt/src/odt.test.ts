import { describe, expect, it } from "vite-plus/test";
import { strFromU8, unzipSync } from "fflate";
import { getResumeExportData } from "@reactive-resume/resume/export-sections";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { buildOdtFiles, ODT_MIME_TYPE } from "./builder";
import { htmlToOdtBlocks } from "./html-to-odt";
import { buildOdt } from "./index";

const resolveTitle = (sectionId: string) => ({ experience: "Experience", education: "Education" })[sectionId];

/** The document's text in reading order, without markup. */
const contentText = (data: typeof sampleResumeData) =>
	(buildOdtFiles(data, resolveTitle)["content.xml"] ?? "")
		.replace(/<\/text:(p|h)>/g, "\n")
		.replace(/<[^>]+>/g, "")
		.trim();

describe("buildOdt", () => {
	it("writes an OpenDocument archive with an uncompressed mimetype first", async () => {
		const bytes = new Uint8Array(await (await buildOdt(sampleResumeData, resolveTitle)).arrayBuffer());

		// Office suites sniff the type from the fixed offset after the first local header (ODF 1.3, part 2, §3.3).
		expect(strFromU8(bytes.subarray(30, 38 + ODT_MIME_TYPE.length))).toBe(`mimetype${ODT_MIME_TYPE}`);
		const files = unzipSync(bytes);
		expect(Object.keys(files)).toEqual(["mimetype", "META-INF/manifest.xml", "content.xml", "styles.xml", "meta.xml"]);
		expect(strFromU8(files["content.xml"] ?? new Uint8Array())).toContain("Cascade Studios");
	});
});

describe("buildOdtFiles", () => {
	it("sets each page margin from the resume's sides", () => {
		const data = structuredClone(sampleResumeData);
		Object.assign(data.metadata.page, { marginX: 16, marginY: 16, marginTop: 36, marginLeft: 72 });
		const styles = buildOdtFiles(data, resolveTitle)["styles.xml"] ?? "";

		expect(styles).toContain(
			'fo:margin-top="1.27cm" fo:margin-bottom="0.564cm" fo:margin-left="2.54cm" fo:margin-right="0.564cm"',
		);
	});

	// The builder lays out every template the same way, so one document covers them all.
	it("puts the header first, once", () => {
		const data = structuredClone(sampleResumeData);
		const text = contentText(data);

		expect(text.startsWith(data.basics.name)).toBe(true);
		expect(text.split(data.basics.name)).toHaveLength(2);
	});

	it("prints an experience entry's company description under its company", () => {
		const data = structuredClone(sampleResumeData);
		const item = data.sections.experience.items[0];
		if (!item) throw new Error("Missing experience fixture");
		item.companyDescription = "Independent design studio";
		const text = contentText(data);
		expect(text.indexOf("Independent design studio")).toBeGreaterThan(text.indexOf(item.company));
	});

	it("drops characters XML forbids, so pasted control characters can't corrupt the file", () => {
		const data = structuredClone(sampleResumeData);
		data.basics.email = "david\u0002@email.com";
		data.summary.content = "<p>Ships\u0001 games\uFFFE</p>";
		const content = buildOdtFiles(data, resolveTitle)["content.xml"] ?? "";

		for (const character of ["\u0001", "\u0002", "\uFFFE"]) expect(content).not.toContain(character);
		expect(content).toContain("mailto:david@email.com");
		expect(content).toContain("Ships games");
	});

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

		const text = contentText(data);
		expect(text).not.toContain("Draft text");
		expect(text.split("Finished text")).toHaveLength(3);
	});

	it("prints only the letter, without the resume header, for a cover-letter export", () => {
		const data = structuredClone(sampleResumeData);
		data.customSections.push({
			id: "letter",
			type: "cover-letter",
			title: "Cover Letter",
			icon: "mail",
			columns: 1,
			hidden: false,
			showHeading: true,
			keepTogether: false,
			startOnNewPage: false,
			items: [
				{ id: "item", hidden: false, recipient: "<p>Hiring Manager</p>", content: "<p>Dear Hiring Manager,</p>" },
			],
		});
		data.metadata.layout.pages.push({ fullWidth: true, main: ["letter"], sidebar: [] });

		expect(contentText(getResumeExportData(data, "cover-letter"))).toBe("Hiring Manager\nDear Hiring Manager,");
	});
});

describe("experience roles", () => {
	it("prints the entry's position above its roles unless a role repeats it", () => {
		const data = structuredClone(sampleResumeData);
		const [item] = data.sections.experience.items;
		if (!item) throw new Error("Missing experience fixture");
		data.sections.experience.items = [item];
		data.metadata.layout.pages = [{ fullWidth: true, main: ["experience"], sidebar: [] }];
		Object.assign(item, { company: "Acme", position: "Software Engineer", period: "2018" });
		item.roles = [{ id: "role", position: "Team Lead", period: "2021", description: "" }];
		expect(contentText(data)).toMatch(/Acme — Software Engineer2018\n[^]*Team Lead — 2021/);
		data.metadata.design.entry = { layout: "stacked", lead: "role", accent: "none" };
		expect(contentText(data)).toContain("Software Engineer — Acme2018");
		item.position = "Team Lead";
		expect(contentText(data).split("Team Lead")).toHaveLength(2);
	});
});

describe("htmlToOdtBlocks", () => {
	it("maps TipTap blocks and keeps only safe links", () => {
		const blocks = htmlToOdtBlocks(
			'<h2>Sub</h2><ul><li><p>One</p><ul><li><p>Nested</p></li></ul></li></ul><ol><li><p>First</p></li></ol><blockquote><p>Quoted</p></blockquote><pre>a\nb</pre><hr><p data-indent="2"><a href="javascript:alert(1)">bad</a> <a href="https://example.com">good</a></p>',
		);

		expect(blocks.map((block) => (block.type === "paragraph" ? (block.style ?? block.indent) : block.type))).toEqual([
			"heading",
			"list",
			"list",
			"Quote",
			"CodeBlock",
			"rule",
			2,
		]);
		expect(blocks[4]).toMatchObject({ children: [{ text: "a" }, { type: "break" }, { text: "b" }] });
		const nested = blocks[1]?.type === "list" ? blocks[1].items[0]?.blocks[1] : undefined;
		expect(nested?.type).toBe("list");
		expect(blocks.at(-1)).toMatchObject({
			children: [
				{ type: "text", text: "bad" },
				{ type: "text", text: " " },
				{ type: "link", href: "https://example.com/" },
			],
		});
	});
});
