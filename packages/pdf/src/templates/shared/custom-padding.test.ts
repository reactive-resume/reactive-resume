import { expect, it } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { renderResumeWebPage } from "../../html/web-page";

const renderCss = async (rule: string, sides = {}) => {
	const data = structuredClone(sampleResumeData);
	data.metadata.template = "onyx";
	Object.assign(data.metadata.page, { marginX: 47, marginY: 53, ...sides });
	data.metadata.stylesheet = { mode: "semantic", source: { languageVersion: 1, text: `@version 1; page { ${rule} }` } };
	return (await renderResumeWebPage({ data })).css;
};

it("keeps equal page margins when a stylesheet resets padding, as before individual margins", async () => {
	const css = await renderCss("padding: initial;");
	expect(css).toContain("padding-left:47pt");
	expect(css).toContain("padding-top:53pt");
});

it("lets custom padding override an individual page margin", async () => {
	const css = await renderCss("padding-horizontal: 11pt;", { marginLeft: 72 });
	expect(css).toContain("padding-left:11pt");
	expect(css).not.toContain("padding-left:72pt");
});
