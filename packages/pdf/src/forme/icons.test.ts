import { expect, it } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { defaultSectionIconNames } from "@reactive-resume/schema/resume/section-icons";
import { loadRequestedIcons, PhosphorIcon } from "./icons";

it("draws the built-in resume immediately and loads custom drawings on demand", async () => {
	const { basics, sections } = sampleResumeData;
	for (const name of [
		...Object.values(defaultSectionIconNames),
		...[...basics.customFields, ...sections.profiles.items, ...sections.skills.items, ...sections.interests.items]
			.map((item) => item.icon)
			.filter(Boolean),
	]) {
		expect(PhosphorIcon({ name })).not.toBeNull();
	}
	expect(await loadRequestedIcons()).toBe(false);
	expect(PhosphorIcon({ name: "acorn" })).toBeNull();
	expect(await loadRequestedIcons()).toBe(true);
	expect(PhosphorIcon({ name: "acorn" })).not.toBeNull();
	expect(PhosphorIcon({ name: "constructor" })).toBeNull();
	expect(await loadRequestedIcons()).toBe(false);
});

it("serializes only numeric paint, even when a colour contains markup", () => {
	const icon = PhosphorIcon({ name: "phone", color: 'rgb(0,0,0)"><script>test()</script>)' });
	expect(icon).not.toBeNull();
	expect(icon?.props.content).toContain('fill="#000000"');
	expect(icon?.props.content).not.toContain("<script");
});

it("combines hex alpha with icon opacity", () => {
	const icon = PhosphorIcon({ name: "phone", color: "#00000080", opacity: 0.5 });
	expect(icon?.props.content).toContain(`fill-opacity="${(128 / 255) * 0.5}"`);
});
