import type { TemplateSemanticManifest, TemplateSemanticPlacement, TemplateSemanticRegion } from "./template-manifest";
import type { CustomSectionType, LayoutPage, ResumeData, SectionType } from "@reactive-resume/schema/resume/data";
import { assertResumeRenderBudget } from "@reactive-resume/schema/resume/limits";
import { filterSections } from "../templates/shared/filtering";

export type ItemRecord = {
	id: string;
	hidden: boolean;
	[key: string]: unknown;
};

type SectionRecord = {
	title: string;
	icon: string;
	hidden: boolean;
	columns?: number;
	items: ItemRecord[];
};

type SectionDescriptor = {
	id: string;
	type: CustomSectionType;
	section: SectionRecord;
};

export const resolveSection = (data: ResumeData, sectionId: string): SectionDescriptor | undefined => {
	if (sectionId === "summary") {
		return {
			id: "summary",
			type: "summary",
			section: {
				title: data.summary.title,
				icon: data.summary.icon,
				hidden: data.summary.hidden,
				items: [
					{
						id: "content",
						hidden: data.summary.hidden,
						content: data.summary.content,
					},
				],
			},
		};
	}

	if (sectionId in data.sections) {
		return {
			id: sectionId,
			type: sectionId as SectionType,
			section: data.sections[sectionId as SectionType] as SectionRecord,
		};
	}

	const section = data.customSections.find((candidate) => candidate.id === sectionId);
	if (!section) return undefined;

	return {
		id: section.id,
		type: section.type,
		section: section as SectionRecord,
	};
};

export type RegionSection = {
	id: string;
	origin: TemplateSemanticPlacement;
};

const getRegionSections = (
	region: TemplateSemanticRegion,
	sectionsByOrigin: Readonly<Record<TemplateSemanticPlacement, readonly string[]>>,
): RegionSection[] => {
	if (region.flow !== "interleaved") {
		return region.origins.flatMap((origin) => sectionsByOrigin[origin].map((id) => ({ id, origin })));
	}

	const sections: RegionSection[] = [];
	const count = Math.max(...region.origins.map((origin) => sectionsByOrigin[origin].length));
	for (let index = 0; index < count; index += 1) {
		for (const origin of region.origins) {
			const id = sectionsByOrigin[origin][index];
			if (id) sections.push({ id, origin });
		}
	}

	return sections;
};

type PageRegion = { region: TemplateSemanticRegion; sections: RegionSection[] };

/** Page order shared by the full PDF tree and the accessible text view. */
export function getPageRegions(
	data: ResumeData,
	page: LayoutPage,
	manifest: TemplateSemanticManifest,
	showHeader: boolean,
): PageRegion[] {
	assertResumeRenderBudget({
		...data,
		metadata: { ...data.metadata, layout: { ...data.metadata.layout, pages: [page] } },
	});
	const mainSections = filterSections(page.main, data);
	const sidebarSections = page.fullWidth ? [] : filterSections(page.sidebar, data);
	const featuredSummary =
		manifest.specialSummary?.source === "main-with-header" && showHeader && mainSections.includes("summary");
	const headerSummary =
		manifest.specialSummary?.source === "always" && showHeader && filterSections(["summary"], data).includes("summary");
	const removeSummary = featuredSummary || manifest.specialSummary?.source === "always";
	const sectionsByOrigin = {
		main: removeSummary ? mainSections.filter((section) => section !== "summary") : mainSections,
		sidebar: removeSummary ? sidebarSections.filter((section) => section !== "summary") : sidebarSections,
	} satisfies Readonly<Record<TemplateSemanticPlacement, readonly string[]>>;
	return manifest.regions.flatMap<PageRegion>((region) => {
		if (region.name === "header") {
			if (!showHeader) return [];
			return [{ region, sections: headerSummary ? [{ id: "summary", origin: "main" }] : [] }];
		}
		if (region.name === "featured") {
			return featuredSummary ? [{ region, sections: [{ id: "summary", origin: "main" }] }] : [];
		}

		const keepEmptySidebar = region.name === "sidebar" && manifest.header.placement === "sidebar" && showHeader;
		if (region.name === "sidebar" && page.fullWidth && !keepEmptySidebar) return [];
		return [{ region, sections: getRegionSections(region, sectionsByOrigin) }];
	});
}
