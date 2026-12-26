// Page (from B6): paper A4 · Letter · Free-form, margins (a preset, or each side in 1 pt steps), the resume's
// language, which sets section titles, date words and text direction (the content isn't translated), and how dates
// print.
import type { PageMargins } from "@reactive-resume/schema/resume/data";
import { t } from "@lingui/core/macro";
import { useState } from "react";
import { View } from "react-native";
import { pageMarginsOf, setPageMargins } from "@reactive-resume/schema/resume/data";
import {
	type DateFormatChoice,
	dateFormatChoices,
	dateFormatOf,
	formatYearMonth,
	setDateFormat,
} from "@reactive-resume/schema/resume/dates";
import { getLanguageName, supportedLocales } from "@reactive-resume/utils/locale";
import { BuilderScreen, editResume, useResumeData, useSaveWord } from "../shared/document";
import { applyMargins, MARGINS, type MarginId, matchMargins, PAPER, points } from "./presets";
import { FieldLabel, designUndo } from "./TypographyScreen";
import {
	BottomSheet,
	Icon,
	IconButton,
	ListRow,
	SheetScrollView,
	Segmented,
	Switch,
	haptic,
	Text,
	useSwitchRow,
} from "@/ui";

type Paper = keyof typeof PAPER;

/** The schema's margin range, in points. */
const MARGIN_RANGE = { min: 0, max: 100 } as const;

const languageName = (locale: string) => {
	try {
		return getLanguageName(locale);
	} catch {
		return locale;
	}
};

export function PageScreen() {
	const data = useResumeData();
	const word = useSaveWord();
	const [picking, setPicking] = useState<"language" | "dates" | null>(null);
	const [eachSide, setEachSide] = useState(false);
	const sides = data ? pageMarginsOf(data.metadata.page) : null;
	const uneven = sides !== null && (sides.top !== sides.bottom || sides.left !== sides.right);
	// Uneven margins always show every side; even ones show them once asked to.
	const showSides = eachSide || uneven;
	const eachSideRow = useSwitchRow(showSides, (on) => {
		setEachSide(on);
		// Even margins stay as they are: an Undo here would take back an earlier edit.
		if (on || !uneven) return;
		// Back to one value per axis: each takes the average of its two sides.
		editResume((d) => {
			const { top, right, bottom, left } = pageMarginsOf(d.metadata.page);
			const x = (left + right) / 2;
			const y = (top + bottom) / 2;
			setPageMargins(d.metadata.page, { top: y, right: x, bottom: y, left: x });
		});
		designUndo(t`Margins changed`);
	});
	if (!data || !sides) return <BuilderScreen title={t`Page`}>{null}</BuilderScreen>;
	const page = data.metadata.page;
	const dateFormat = dateFormatOf(page);
	const dateSample = (format: DateFormatChoice) => formatYearMonth("2022-03", { locale: page.locale, format });
	const margins = matchMargins(data.metadata);
	const sideRows: { side: keyof PageMargins; label: string; smaller: string; larger: string }[] = [
		{
			side: "left",
			label: t({ message: "Left", context: "Page margin side" }),
			smaller: t`Smaller left margin`,
			larger: t`Larger left margin`,
		},
		{
			side: "right",
			label: t({ message: "Right", context: "Page margin side" }),
			smaller: t`Smaller right margin`,
			larger: t`Larger right margin`,
		},
		{
			side: "top",
			label: t({ message: "Top", context: "Page margin side" }),
			smaller: t`Smaller top margin`,
			larger: t`Larger top margin`,
		},
		{
			side: "bottom",
			label: t({ message: "Bottom", context: "Page margin side" }),
			smaller: t`Smaller bottom margin`,
			larger: t`Larger bottom margin`,
		},
	];
	const stepSide = (side: keyof PageMargins, by: number) => {
		const next = Math.min(MARGIN_RANGE.max, Math.max(MARGIN_RANGE.min, sides[side] + by));
		if (next === sides[side]) return;
		haptic("selection");
		editResume((d) => setPageMargins(d.metadata.page, { ...pageMarginsOf(d.metadata.page), [side]: next }), {
			coalesceKey: `margin-${side}`,
			sameStep: false,
		});
		designUndo(t`Margins changed`);
	};
	return (
		<BuilderScreen
			title={t`Page`}
			status={word}
			subtitle={null}
			overlay={
				picking === "language" ? (
					<BottomSheet title={t`Language`} height={600} onClose={() => setPicking(null)}>
						<SheetScrollView>
							{supportedLocales.map((locale, i) => (
								<ListRow
									key={locale}
									title={languageName(locale)}
									top={i === 0}
									last={i === supportedLocales.length - 1}
									accessibilityRole="radio"
									accessibilityState={{ selected: page.locale === locale }}
									trailing={page.locale === locale ? <Icon name="check" size={24} color="accentText" /> : undefined}
									onPress={() => {
										setPicking(null);
										if (locale === page.locale) return;
										haptic("selection");
										editResume((d) => {
											d.metadata.page.locale = locale;
										});
										designUndo(t`Language changed`);
									}}
								/>
							))}
						</SheetScrollView>
					</BottomSheet>
				) : picking === "dates" ? (
					<BottomSheet title={t`Date format`} height={440} onClose={() => setPicking(null)}>
						{dateFormatChoices.map((format, i) => (
							<ListRow
								key={format}
								title={dateSample(format)}
								top={i === 0}
								last={i === dateFormatChoices.length - 1}
								accessibilityRole="radio"
								accessibilityState={{ selected: dateFormat === format }}
								trailing={dateFormat === format ? <Icon name="check" size={24} color="accentText" /> : undefined}
								onPress={() => {
									setPicking(null);
									if (format === dateFormat) return;
									haptic("selection");
									editResume((d) => setDateFormat(d.metadata.page, format));
									designUndo(t`Date format changed`);
								}}
							/>
						))}
					</BottomSheet>
				) : null
			}
		>
			<FieldLabel first>{t`Paper`}</FieldLabel>
			<View style={{ paddingHorizontal: 24 }}>
				<Segmented<Paper>
					options={(Object.keys(PAPER) as Paper[]).map((key) => ({ key, label: PAPER[key]() }))}
					value={page.format}
					onChange={(format) => {
						editResume((d) => {
							d.metadata.page.format = format;
						});
						designUndo(t`Paper changed`);
					}}
					accessibilityLabel={t`Paper`}
				/>
			</View>
			<FieldLabel>{t`Margins`}</FieldLabel>
			<View style={{ paddingHorizontal: 24 }}>
				<Segmented<MarginId>
					options={(Object.keys(MARGINS) as MarginId[]).map((key) => ({ key, label: MARGINS[key].label() }))}
					value={margins}
					onChange={(id) => {
						editResume((d) => applyMargins(d.metadata, id));
						designUndo(t`Margins changed`);
					}}
					accessibilityLabel={t`Margins`}
				/>
			</View>
			<View style={{ height: 12 }} />
			<ListRow
				title={t`Set each side`}
				top
				last={!showSides}
				{...eachSideRow}
				trailing={<Switch value={showSides} interactive={false} />}
			/>
			{showSides
				? sideRows.map(({ side, label, smaller, larger }, i) => (
						<ListRow
							key={side}
							title={label}
							secondary={points(sides[side])}
							last={i === sideRows.length - 1}
							trailing={
								<View style={{ flexDirection: "row", gap: 4 }}>
									<IconButton
										icon="minus"
										label={smaller}
										disabled={sides[side] <= MARGIN_RANGE.min}
										onPress={() => stepSide(side, -1)}
									/>
									<IconButton
										icon="plus"
										label={larger}
										disabled={sides[side] >= MARGIN_RANGE.max}
										onPress={() => stepSide(side, 1)}
									/>
								</View>
							}
						/>
					))
				: null}
			<FieldLabel>{t`Language`}</FieldLabel>
			<ListRow title={languageName(page.locale)} trailing="caret" top last onPress={() => setPicking("language")} />
			<Text variant="ui" color="ink3" style={{ paddingTop: 8, paddingHorizontal: 24 }}>
				{t`Sets section titles, date words and text direction. Your content isn't translated.`}
			</Text>
			<FieldLabel>{t`Date format`}</FieldLabel>
			<ListRow title={dateSample(dateFormat)} trailing="caret" top last onPress={() => setPicking("dates")} />
		</BuilderScreen>
	);
}
