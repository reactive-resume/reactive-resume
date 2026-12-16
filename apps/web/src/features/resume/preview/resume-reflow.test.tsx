// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { experienceItemSchema, referenceItemSchema } from "@reactive-resume/schema/resume/data";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { ResumeReflow } from "./resume-reflow";

it("shows the built-in Summary content in the reflowed view", () => {
	i18n.load("en", {});
	i18n.activate("en");
	const data = structuredClone(defaultResumeData);
	data.summary.content = "<p>Built-in summary remains visible.</p>";
	data.metadata.layout.pages = [{ fullWidth: true, main: ["summary"], sidebar: [] }];
	render(<ResumeReflow data={data} />);
	expect(screen.getByText("Built-in summary remains visible.")).toBeDefined();
});

it("includes plain custom fields and reference phone numbers", () => {
	const data = structuredClone(defaultResumeData);
	data.basics.customFields = [{ id: "authorization", icon: "", text: "Authorized to work", link: "" }];
	data.sections.references.items = [
		referenceItemSchema.parse({
			id: "ref",
			hidden: false,
			name: "Dana",
			position: "Lead",
			phone: "+49 123 456",
			description: "",
			website: { url: "", label: "" },
		}),
	];
	data.metadata.layout.pages = [{ fullWidth: true, main: ["references"], sidebar: [] }];
	render(<ResumeReflow data={data} />);
	expect(screen.getByText("Authorized to work").closest("a")).toBeNull();
	expect(screen.getByRole("link", { name: "+49 123 456" }).getAttribute("href")).toBe("tel:+49123456");
});

it("shows an experience entry's company description under its company", () => {
	const data = structuredClone(defaultResumeData);
	data.sections.experience.items = [
		experienceItemSchema.parse({
			id: "job",
			hidden: false,
			company: "Kettle",
			companyDescription: "Independent design studio",
			position: "Designer",
			location: "",
			period: "",
			website: { url: "", label: "" },
			description: "",
			roles: [],
		}),
	];
	data.metadata.layout.pages = [{ fullWidth: true, main: ["experience"], sidebar: [] }];
	render(<ResumeReflow data={data} />);
	expect(screen.getByText("Independent design studio")).toBeDefined();
});

it.each([
	["ar", "ltr", "rtl"],
	["en-US", "rtl", "ltr"],
] as const)("sets %s document direction independently of interface direction", (locale, parent, direction) => {
	const data = structuredClone(defaultResumeData);
	data.metadata.page.locale = locale;
	const { container } = render(
		<div dir={parent}>
			<ResumeReflow data={data} />
		</div>,
	);
	expect(container.querySelector(`[lang="${locale}"]`)?.getAttribute("dir")).toBe(direction);
});

it("keeps the resume's printed name below the editor's page heading", () => {
	const data = structuredClone(defaultResumeData);
	data.basics.name = "Taylor Example";
	const view = render(<ResumeReflow data={data} />);
	expect(view.getByRole("heading", { level: 2, name: "Taylor Example" })).toBeTruthy();
	expect(view.queryByRole("heading", { level: 1 })).toBeNull();
	view.unmount();
});
