import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { Template } from "@reactive-resume/schema/templates";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { templateLayouts } from "@reactive-resume/schema/templates";
import { SegmentedControl, SegmentedControlItem } from "@reactive-resume/ui/components/segmented-control";
import { Slider } from "@reactive-resume/ui/components/slider";
import { isRTL } from "@reactive-resume/utils/locale";
import { DecimalInput, Field } from "./fields";
import { useUpdateResumeData } from "@/features/resume/builder/draft";

type SidebarPanelProps = { data: ResumeData; template: Template };

/** Two-column templates: the sidebar's side and width. Write moves sections between columns. */
export function SidebarPanel({ data, template }: SidebarPanelProps) {
	const updateResumeData = useUpdateResumeData();
	// The side the page shows now: the chosen one, else the template's own (mirrored on right-to-left pages).
	const ownSide = templateLayouts[template].sidebarSide ?? "left";
	const shownOwnSide = isRTL(data.metadata.page.locale) ? (ownSide === "left" ? "right" : "left") : ownSide;
	const side = data.metadata.layout.sidebarSide ?? shownOwnSide;
	const width = data.metadata.layout.sidebarWidth;

	return (
		<>
			<Field label={<Trans>Side</Trans>}>
				<SegmentedControl
					aria-label={t`Sidebar side`}
					value={side}
					onValueChange={(value) =>
						updateResumeData(
							(draft) => {
								draft.metadata.layout.sidebarSide = value === "right" ? "right" : "left";
							},
							{ newStep: true },
						)
					}
					className="w-full"
				>
					<SegmentedControlItem value="left" className="basis-0">
						<Trans>Left</Trans>
					</SegmentedControlItem>
					<SegmentedControlItem value="right" className="basis-0">
						<Trans>Right</Trans>
					</SegmentedControlItem>
				</SegmentedControl>
			</Field>
			<Field
				className="mt-3.5"
				label={<Trans>Width</Trans>}
				help={
					<span className="flex items-baseline font-mono text-xs/4 font-medium text-ink-2">
						<DecimalInput
							aria-label={t`Sidebar width`}
							value={width}
							min={10}
							max={50}
							step={0.1}
							className="text-end focus-visible:underline"
							onValueChange={(value) =>
								updateResumeData(
									(draft) => {
										draft.metadata.layout.sidebarWidth = value;
									},
									{ coalesceKey: "design.sidebarWidth" },
								)
							}
						/>
						<span aria-hidden="true">%</span>
					</span>
				}
			>
				<div className="flex h-5 items-center">
					<Slider
						aria-label={t`Sidebar width`}
						min={10}
						max={50}
						step={0.01}
						value={[width]}
						className="flex-1"
						onValueChange={(value) =>
							updateResumeData(
								(draft) => {
									draft.metadata.layout.sidebarWidth = Array.isArray(value) ? (value[0] ?? width) : value;
								},
								{ coalesceKey: "design.sidebarWidth" },
							)
						}
					/>
				</div>
			</Field>
		</>
	);
}
