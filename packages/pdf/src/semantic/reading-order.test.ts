import type { SemanticNode } from "@reactive-resume/resume/stylesheet/types";
import { describe, expect, it } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { templateSchema } from "@reactive-resume/schema/templates";
import { buildAllTemplatesFixture } from "./all-templates-fixture";
import { getReadingOrder } from "./reading-order";
import { buildSemanticTree, shouldShowResumeHeader } from "./tree";

const clone = () => structuredClone(sampleResumeData);

describe("getReadingOrder", () => {
	it("leaves out hidden sections and hidden entries", () => {
		const data = clone();
		data.sections.skills.hidden = true;
		const [first, second] = data.sections.projects.items;
		if (first) first.hidden = true;

		const order = getReadingOrder(data);
		expect(order.map((section) => section.sectionId)).not.toContain("skills");
		const projects = order.find((section) => section.sectionId === "projects")?.itemIds ?? [];
		expect(projects).not.toContain(first?.id);
		expect(projects).toContain(second?.id);
	});

	it.each(templateSchema.options)(
		"matches the rendered tree including headers and cover letters for %s",
		(template) => {
			const data = buildAllTemplatesFixture(template);
			const rendered: ReturnType<typeof getReadingOrder> = [];
			data.metadata.layout.pages.forEach((page, index) => {
				const tree = buildSemanticTree({
					data,
					template,
					page,
					pageNumber: index + 1,
					showHeader: shouldShowResumeHeader(data, index),
				});
				collect(tree, rendered);
			});
			expect(getReadingOrder(data)).toEqual(rendered);
		},
	);
});

function collect(node: SemanticNode, into: ReturnType<typeof getReadingOrder>) {
	if (node.kind === "section" && node.id) {
		const itemIds: string[] = [];
		const findItems = (child: SemanticNode) => {
			if (child.kind === "item" && child.id) itemIds.push(child.id);
			else for (const grandchild of child.children) findItems(grandchild);
		};
		for (const child of node.children) findItems(child);
		into.push({ sectionId: node.id, itemIds });
		return;
	}
	for (const child of node.children) collect(child, into);
}
