import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { Template } from "@reactive-resume/schema/templates";
import { describe, expect, it } from "vite-plus/test";
import { createElement } from "react";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { ResumeDocument } from "../../document";
import { pdf } from "../../forme/testing";
import { semanticNodeKeys } from "../../semantic/node-keys";
import { buildSemanticTree } from "../../semantic/tree";

type HostNode = { type: string; value?: string; children?: HostNode[] };

const fixture = (companyDescription: string, withRoles = false): ResumeData => {
	const data = structuredClone(defaultResumeData);
	data.picture.hidden = true;
	data.sections.experience.items = [
		{
			id: "experience-1",
			hidden: false,
			company: "Analytical Engines",
			companyDescription,
			position: "Engineer",
			location: "London",
			period: "1842",
			website: { url: "", label: "", inlineLink: false },
			description: "<p>Wrote the first algorithm.</p>",
			roles: withRoles
				? [{ id: "role-1", position: "Programmer", period: "1843", description: "<p>Ran the engine.</p>" }]
				: [],
		},
	];
	data.metadata.layout.pages = [{ fullWidth: true, main: ["experience"], sidebar: [] }];
	return data;
};

const textValues = (node: HostNode): string[] => [
	...(node.type === "TEXT_INSTANCE" && node.value ? [node.value] : []),
	...(node.children ?? []).flatMap(textValues),
];

const renderTexts = async (template: Template, data: ResumeData) => {
	const instance = pdf(createElement(ResumeDocument, { data, template }) as unknown as Parameters<typeof pdf>[0]);
	await expect.poll(() => instance.container.document).not.toBeNull();
	return textValues(instance.container.document as HostNode);
};

const before = (values: string[], first: string, second: string) =>
	expect(values.indexOf(first), `${first} before ${second}`).toBeLessThan(values.indexOf(second));

describe("experience company description", () => {
	it.each(["onyx", "chikorita", "azurill"] as const)(
		"prints under the company header and above roles and the description in %s",
		async (template) => {
			const values = await renderTexts(template, fixture("Builds calculating machines", true));
			expect(values).toContain("Builds calculating machines");
			before(values, "Analytical Engines", "Builds calculating machines");
			before(values, "Builds calculating machines", "Programmer");
			before(values, "Builds calculating machines", "Wrote the first algorithm.");
		},
	);

	it("is a body field of the entry, and absent when blank", () => {
		const nodeFor = (data: ResumeData) => {
			const page = data.metadata.layout.pages[0];
			if (!page) throw new Error("Missing page");
			const tree = buildSemanticTree({ data, template: "onyx", page, pageNumber: 1, showHeader: true });
			const find = (node: typeof tree): typeof tree | undefined =>
				node.kind === "field" && node.attributes.name === "companyDescription"
					? node
					: node.children.map(find).find(Boolean);
			return find(tree);
		};

		const node = nodeFor(fixture("Builds calculating machines"));
		expect(node?.key.endsWith(semanticNodeKeys.field("", "companyDescription"))).toBe(true);
		expect(node?.key).not.toContain(semanticNodeKeys.itemHeader(""));
		expect(node?.roles).toContain("secondary-text");
		expect(nodeFor(fixture("   "))).toBeUndefined();
	});
});
