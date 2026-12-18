import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { pageMarginsOf } from "@reactive-resume/schema/resume/data";

type PageMetricsInput = Pick<
	ResumeData["metadata"]["page"],
	"gapX" | "gapY" | "marginX" | "marginY" | "marginTop" | "marginRight" | "marginBottom" | "marginLeft"
>;

type TemplateMetrics = {
	page: {
		paddingTop: number;
		paddingRight: number;
		paddingBottom: number;
		paddingLeft: number;
	};
	headerGap: number;
	columnGap: number;
	sectionGap: number;
	itemGapX: number;
	itemGapY: number;
	gapX: (factor: number) => number;
	gapY: (factor: number) => number;
};

export const getTemplateMetrics = (page: PageMetricsInput): TemplateMetrics => {
	const { gapX, gapY } = page;
	const { top, right, bottom, left } = pageMarginsOf(page);
	// Gaps inside the page follow the average of opposite margins: with equal sides, that's marginX and marginY.
	const horizontal = (left + right) / 2;
	const vertical = (top + bottom) / 2;

	return {
		page: { paddingTop: top, paddingRight: right, paddingBottom: bottom, paddingLeft: left },
		headerGap: vertical,
		columnGap: horizontal,
		sectionGap: vertical,
		itemGapX: gapX,
		itemGapY: gapY,
		gapX: (factor) => gapX * factor,
		gapY: (factor) => gapY * factor,
	};
};
