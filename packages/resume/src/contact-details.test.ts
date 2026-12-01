import { expect, it } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { removeContactDetails, toggleBasicsField, visibleBasics } from "./contact-details";

it("redacts built-in and custom reference phones without changing the source document", () => {
	const source = structuredClone(sampleResumeData);
	source.customSections.push({
		...structuredClone(source.sections.references),
		id: "custom-reference",
		type: "references",
	});
	for (const reference of source.sections.references.items) reference.phone = "+49 555 0100";
	const custom = source.customSections.at(-1);
	if (custom?.type !== "references") throw new Error("Invalid reference fixture");
	for (const reference of custom.items) reference.phone = "+49 555 0101";
	const publicData = structuredClone(source);
	removeContactDetails(publicData);
	expect(JSON.stringify(publicData)).not.toMatch(/555 010[01]/);
	expect(JSON.stringify(source)).toContain("555 0101");
	expect(publicData.basics.email).toBe("");
});

it("hides and restores every Basics field without changing its value or custom field order", () => {
	const basics = structuredClone(sampleResumeData.basics);
	basics.customFields = [
		{ id: "one", icon: "link", text: "First", link: "https://first.example" },
		{ id: "two", icon: "phone", text: "Second", link: "" },
	];
	const original = structuredClone(basics);
	const keys = ["name", "headline", "email", "phone", "location", "website"] as const;
	for (const key of keys) toggleBasicsField(basics, key);
	const first = basics.customFields[0];
	if (!first) throw new Error("Missing custom field");
	first.hidden = true;
	expect(visibleBasics(basics)).toEqual({
		name: "",
		headline: "",
		email: "",
		phone: "",
		location: "",
		website: { url: "", label: "" },
		customFields: [original.customFields[1]],
	});
	for (const key of keys) toggleBasicsField(basics, key);
	first.hidden = false;
	expect(visibleBasics(basics)).toEqual({
		...original,
		customFields: [{ ...original.customFields[0], hidden: false }, original.customFields[1]],
	});
});
