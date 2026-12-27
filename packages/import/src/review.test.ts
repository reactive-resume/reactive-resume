import { describe, expect, it } from "vite-plus/test";
import { zipSync } from "fflate";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { extractDocxText } from "./docx-text";
import { reviewImport, withLeftoverSection, withLinkTargets } from "./review";

const resume = () => {
	const data = structuredClone(defaultResumeData);
	data.basics.name = "Priya Raman";
	data.summary.content = "<p>Product designer focused on accessible checkout flows.</p>";
	data.sections.experience.items = [
		{
			id: "1",
			hidden: false,
			company: "Northwind Labs",
			position: "Senior Designer",
			location: "Berlin",
			period: "2021 – Present",
			website: { url: "", label: "", inlineLink: false },
			description: "<ul><li><p>Improved checkout-flow accessibility.</p></li></ul>",
			roles: [],
		} as never,
	];
	return data;
};

describe("reviewImport lines not imported", () => {
	it("lists a missing Chinese sentence once without treating short headings as missing content", () => {
		const missing = "负责订单系统的设计与维护。";
		const lines = ["工作经历", missing, "项目经验", "负 责 订 单 系 统 的 设 计 与 维 护。"];
		expect(reviewImport(resume(), lines).notImported).toEqual([missing]);
	});

	it("recognizes Chinese text even when the reader changes the spacing between characters", () => {
		const data = resume();
		data.summary.content = "<p>负责订单系统的设计与维护。</p>";
		expect(reviewImport(data, ["负责订单系统 的设计与维护。"]).notImported).toEqual([]);
	});

	it("does not assemble a missing sentence from characters scattered across the summary", () => {
		const data = resume();
		data.summary.content = "<p>负 责 订 单 系 统 的 设 计。</p><p>参 与 维 护 用 户 权 限。</p>";
		const missing = "负责订单系统 的设计与维护。";
		expect(reviewImport(data, ["负责订单系统的设计。", missing]).notImported).toEqual([missing]);
	});

	it("keeps a missing ending when PDF spans split only the last few characters", () => {
		const data = resume();
		data.summary.content = "<p>负责订单系统的设计。</p>";
		const missing = "负责订单系统的设计 与 维 护。";
		expect(reviewImport(data, [missing, "负责订单系统的设计与维护。"]).notImported).toEqual([missing]);
	});

	it("compacts inline text without joining separate paragraphs or list items", () => {
		const data = resume();
		const missing = "负责订单系统的设计与维护。";
		data.summary.content = "<p>负责订单系统的设计。</p><p>与维护团队协作。</p>";
		expect(reviewImport(data, [missing]).notImported).toEqual([missing]);
		data.summary.content = "<ul><li>负责订单系统的设计</li><li>与维护团队协作</li></ul>";
		expect(reviewImport(data, [missing]).notImported).toEqual([missing]);
		data.summary.content = "<p>负责订单系统的<strong>设计</strong>与维护。</p>";
		expect(reviewImport(data, [missing]).notImported).toEqual([]);
	});

	it("still matches Chinese contact fields in a different order", () => {
		const data = resume();
		data.basics.headline = "开发工程师";
		data.basics.location = "杭州市";
		const lines = ["杭州市 开发工程师", "杭州市开发工程师", "杭 州 市 开 发 工 程 师", "杭州市开发工程师 Priya"];
		expect(reviewImport(data, lines).notImported).toEqual([]);
		data.basics.headline = "开 发 工 程 师";
		expect(reviewImport(data, lines).notImported).toEqual([]);
	});

	it("matches a reordered mixed-script headline without dropping extra words or years", () => {
		const data = resume();
		data.basics.headline = "高级软件开发工程师 Java";
		data.basics.location = "上海市";
		data.basics.customFields = ["20", "28"].map((text) => ({ id: text, text, icon: "", link: "" }));
		const line = "上海市 高级软件开发工程师 Java";
		const missing = [`${line} 主管`, `${line} 2028`, `${line}Script`];
		expect(reviewImport(data, [line, ...missing]).notImported).toEqual(missing);
	});

	it("tries another field order when two matches end at the same character", () => {
		const data = resume();
		data.basics.name = "甲";
		data.basics.headline = "甲甲乙";
		data.basics.location = "甲乙甲";
		// Both name + location and headline + name consume four characters. Only the latter can finish.
		expect(reviewImport(data, ["甲甲乙甲甲乙甲"]).notImported).toEqual([]);
	});

	it("matches overlapping fields in either order without accepting an extra suffix", () => {
		const data = resume();
		data.basics.customFields = Array.from({ length: 12 }, (_, i) => ({
			id: String(i),
			text: "甲".repeat(i + 1),
			icon: "",
			link: "",
		}));
		const valid = "甲".repeat(77); // The fields of lengths 2 through 12, omitting the shortest one.
		const missing = `${"甲".repeat(78)}乙`;
		expect(reviewImport(data, [valid, missing]).notImported).toEqual([missing]);
		data.basics.customFields.reverse();
		expect(reviewImport(data, [valid, missing]).notImported).toEqual([missing]);
	});

	it("requires a complete match in one entry for joined Chinese fields", () => {
		const data = resume();
		data.basics.headline = "开发工程师";
		data.basics.location = "杭州市";
		data.summary.content = "<p>北京市</p>";
		const missing = [
			"北京市开发工程师",
			"杭州市开发工程师主管",
			"杭州市开发工程师 2028",
			"开发工程师杭州",
			"杭州市杭州市",
			"杭州市开发工程师 Priya 杭州市",
		];
		expect(reviewImport(data, missing).notImported).toEqual(missing);
		expect(reviewImport(data, ["杭州市 开发工程师 主管"]).notImported).toEqual(["杭州市 开发工程师 主管"]);
	});

	it("lists a line whose number didn't come through, even when its words did", () => {
		expect(reviewImport(resume(), ["Improved checkout-flow accessibility by 18%."]).notImported).toEqual([
			"Improved checkout-flow accessibility by 18%.",
		]);
	});

	it("lists source lines the resume doesn't hold, skipping headings and tidied lines", () => {
		const lines = [
			"PRIYA RAMAN",
			"Patents",
			"US 11,234,567 · Accessible payment form validation, 2023",
			"Improved checkout-flow accessability.",
			"Senior Designer, Northwind Labs, Berlin",
			"References",
			"Dana Lee, Head of Design at Northwind, dana@example.com",
		];
		expect(reviewImport(resume(), lines).notImported).toEqual([
			"US 11,234,567 · Accessible payment form validation, 2023",
			"Dana Lee, Head of Design at Northwind, dana@example.com",
		]);
	});
});

describe("reviewImport lines not imported across entries", () => {
	it("lists a date range or number line the resume lacks", () => {
		expect(reviewImport(resume(), ["2016 – 2019", "2021 – Present"]).notImported).toEqual(["2016 – 2019"]);
	});

	it("doesn't count a bullet as imported because its words are scattered over other entries", () => {
		const data = resume();
		data.sections.projects.items = [
			{
				id: "2",
				hidden: false,
				name: "Team of 18",
				period: "",
				website: { url: "", label: "", inlineLink: false },
				description: "<p>Managed designers across Berlin teams.</p>",
			} as never,
		];
		expect(reviewImport(data, ["Managed 18 designers across Berlin teams"]).notImported).toEqual([]);
		data.sections.projects.items = [
			{
				id: "2",
				hidden: false,
				name: "Team of 18",
				period: "",
				website: { url: "", label: "", inlineLink: false },
				description: "",
			} as never,
		];
		data.sections.awards.items = [
			{ id: "3", hidden: false, title: "Managed designers across teams", awarder: "", date: "" } as never,
		];
		expect(reviewImport(data, ["Managed 18 designers across Berlin teams"]).notImported).toEqual([
			"Managed 18 designers across Berlin teams",
		]);
	});
});

describe("reviewImport", () => {
	it("counts sections with content and notices missing contact details", () => {
		const data = resume();
		expect(reviewImport(data).sections.map(({ key, entries }) => [key, entries])).toEqual([
			["summary", 1],
			["experience", 1],
		]);
		expect(reviewImport(data).missingContact).toBe(false);
		data.basics.name = "";
		expect(reviewImport(data).missingContact).toBe(true);
	});
});

describe("withLeftoverSection", () => {
	it("keeps leftovers as a placed section of their own", () => {
		const data = withLeftoverSection(resume(), ["US 11,234,567 · Payment validation"], "More from your file");
		const section = data.customSections.at(-1);
		expect(section).toMatchObject({ type: "summary", title: "More from your file" });
		expect(data.metadata.layout.pages.at(-1)?.main.at(-1)).toBe(section?.id);
		expect(JSON.stringify(section?.items)).toContain("US 11,234,567");
	});
});

describe("withLinkTargets", () => {
	const profile = (username = "") =>
		({
			id: "p",
			hidden: false,
			icon: "",
			network: "LinkedIn",
			username,
			website: { url: "", label: "", inlineLink: false },
		}) as never;

	it("fills an empty profile address from the one link behind it, and never the email", () => {
		const data = resume();
		data.basics.email = "";
		data.sections.profiles.items = [profile()];
		const linked = withLinkTargets(data, [
			"https://www.linkedin.com/in/priya-raman-example",
			"mailto:dana@example.com",
		]);
		expect(linked.sections.profiles.items[0]?.website.url).toBe("https://www.linkedin.com/in/priya-raman-example");
		expect(linked.basics.email).toBe("");
	});

	it("leaves a profile alone when several links could be it, unless one names its username", () => {
		const data = resume();
		const links = ["https://linkedin.com/in/dana-lee", "https://linkedin.com/in/priya-raman"];
		data.sections.profiles.items = [profile()];
		expect(withLinkTargets(data, links).sections.profiles.items[0]?.website.url).toBe("");
		data.sections.profiles.items = [profile("priya-raman")];
		expect(withLinkTargets(data, links).sections.profiles.items[0]?.website.url).toBe(links[1]);
	});

	it("matches the username as the account's own path segment, not part of another address", () => {
		const data = resume();
		const links = ["https://github.com/priya-fan-club", "https://github.com/priya"];
		data.sections.profiles.items = [{ ...(profile("priya") as object), network: "GitHub" } as never];
		expect(withLinkTargets(data, links).sections.profiles.items[0]?.website.url).toBe(links[1]);
		expect(withLinkTargets(data, [links[0] as string]).sections.profiles.items[0]?.website.url).toBe("");
		// Someone else's repository named like the user isn't the user's profile.
		expect(withLinkTargets(data, ["https://github.com/dana/priya"]).sections.profiles.items[0]?.website.url).toBe("");
	});
});

describe("extractDocxText", () => {
	it("reads headers before the body", () => {
		const part = (root: string, text: string) =>
			new TextEncoder().encode(`<w:${root}><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${root}>`);
		expect(
			extractDocxText(
				zipSync({ "word/document.xml": part("document", "Body"), "word/header1.xml": part("hdr", "Name") }),
			),
		).toBe("Name\n\nBody");
	});

	const encode = (text: string) => new TextEncoder().encode(text);
	const paragraph = (runs: string) => `<w:p>${runs}</w:p>`;
	const run = (text: string, properties = "") => `<w:r>${properties}<w:t>${text}</w:t></w:r>`;

	it("reads a header whose target is absolute from the package root", () => {
		const body = `<w:document><w:body>${paragraph(run("Body"))}<w:sectPr><w:headerReference r:id="rId1"/></w:sectPr></w:body></w:document>`;
		const rels = '<Relationships><Relationship Id="rId1" Target="/word/header3.xml"/></Relationships>';
		expect(
			extractDocxText(
				zipSync({
					"word/document.xml": encode(body),
					"word/_rels/document.xml.rels": encode(rels),
					"word/header3.xml": encode(`<w:hdr>${paragraph(run("Priya Raman"))}</w:hdr>`),
				}),
			),
		).toBe("Priya Raman\n\nBody");
	});

	it("reads only the headers a section uses", () => {
		const body = `<w:document><w:body>${paragraph(run("Body"))}<w:sectPr><w:headerReference w:type="default" r:id="rId8"/></w:sectPr></w:body></w:document>`;
		const rels =
			'<Relationships><Relationship Id="rId8" Type="http://schemas/header" Target="header2.xml"/><Relationship Id="rId9" Type="http://schemas/header" Target="header1.xml"/></Relationships>';
		expect(
			extractDocxText(
				zipSync({
					"word/document.xml": encode(body),
					"word/_rels/document.xml.rels": encode(rels),
					"word/header1.xml": encode(`<w:hdr>${paragraph(run("Old address"))}</w:hdr>`),
					"word/header2.xml": encode(`<w:hdr>${paragraph(run("Priya Raman"))}</w:hdr>`),
				}),
			),
		).toBe("Priya Raman\n\nBody");
	});

	it("leaves out tracked deletions and hidden text, keeping a paragraph whose mark was deleted", () => {
		const body = `<w:document><w:body>${[
			paragraph(
				`${run("Led ")}<w:del w:id="1"><w:r><w:delText>twelve </w:delText></w:r></w:del>${run("eight designers")}`,
			),
			paragraph(run("Secret note", "<w:rPr><w:vanish/></w:rPr>") + run("Shown")),
			`<w:p><w:pPr><w:rPr><w:del w:id="2" w:author="A"/></w:rPr></w:pPr>${run("Kept line")}</w:p>`,
			paragraph(run("Also kept", '<w:rPr><w:vanish w:val="0"/></w:rPr>')),
		].join("")}</w:body></w:document>`;
		expect(extractDocxText(zipSync({ "word/document.xml": encode(body) }))).toBe(
			"Led eight designers\nShown\nKept line\nAlso kept",
		);
	});
});
