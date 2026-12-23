import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { shouldShowResumeHeader } from "../templates/shared/cover-letter";
import { filterItems } from "../templates/shared/filtering";
import { getPageRegions, resolveSection } from "./section-layout";
import { getTemplateSemanticManifest } from "./template-manifest";

type ReadingSection = { sectionId: string; itemIds: string[] };

/** The text view only needs the printable IDs. Avoid building and parsing every rich-text node again on each edit. */
export function getReadingOrder(data: ResumeData): ReadingSection[] {
	const manifest = getTemplateSemanticManifest(data.metadata.template);
	const order: ReadingSection[] = [];
	data.metadata.layout.pages.forEach((page, index) => {
		const regions = getPageRegions(data, page, manifest, shouldShowResumeHeader(data, index));
		for (const { sections } of regions) {
			for (const { id } of sections) {
				const descriptor = resolveSection(data, id);
				if (!descriptor) continue;
				const items = filterItems(descriptor.section.items, descriptor.type);
				order.push({ sectionId: id, itemIds: items.map((item) => item.id) });
			}
		}
	});
	return order;
}
