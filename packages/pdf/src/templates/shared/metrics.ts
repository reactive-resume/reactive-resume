import type { Style } from "../../forme/style-types";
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

/**
 * Left and right padding, as `paddingHorizontal` when both are equal. A stylesheet's `padding: initial` clears a side
 * but not the shorthand, so equal sides have to keep the shorthand for existing resumes to look the same.
 */
export const horizontalPadding = ({
	paddingLeft,
	paddingRight,
}: {
	paddingLeft: number;
	paddingRight: number;
}): Pick<Style, "paddingHorizontal" | "paddingLeft" | "paddingRight"> =>
	paddingLeft === paddingRight ? { paddingHorizontal: paddingLeft } : { paddingLeft, paddingRight };

/** Top and bottom padding, as `paddingVertical` when both are equal (see `horizontalPadding`). */
export const verticalPadding = ({
	paddingTop,
	paddingBottom,
}: {
	paddingTop: number;
	paddingBottom: number;
}): Pick<Style, "paddingVertical" | "paddingTop" | "paddingBottom"> =>
	paddingTop === paddingBottom ? { paddingVertical: paddingTop } : { paddingTop, paddingBottom };
