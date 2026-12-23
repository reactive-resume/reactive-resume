import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { FormControl, FormItem, FormLabel } from "@reactive-resume/ui/components/form";
import { Input } from "@reactive-resume/ui/components/input";
import { ColorPicker } from "@/components/input/color-picker";
import { useCurrentBuilderResumeSelector, useUpdateResumeData } from "@/features/resume/builder/draft";
import { Help, wellClassName } from "@/features/resume/editor/design/fields";
import { hexToRgba, normalizeHex, rgbaToHex } from "@/features/resume/editor/design/presets";
import { ColorGroup } from "@/features/resume/editor/design/style-groups";

export function ColorSectionForm({ includePrimary = true }: { includePrimary?: boolean }) {
	return (
		<div className={includePrimary ? "space-y-4" : "grid grid-cols-2 gap-3"}>
			{includePrimary && <ColorFormField name="primary" label={<Trans>Primary color</Trans>} />}
			<ColorFormField name="text" label={<Trans>Text</Trans>} />
			<ColorFormField name="background" label={<Trans>Background</Trans>} />
		</div>
	);
}

type ColorFormFieldProps = {
	name: keyof ResumeData["metadata"]["design"]["colors"];
	label: ReactNode;
};

/** An opaque colour reads as hex, as Color shows it; one with transparency keeps its rgba(). */
const displayColor = (value: string) => {
	const alpha = /rgba\([^)]*,\s*([\d.]+)\s*\)/i.exec(value)?.[1];
	return alpha === undefined || Number(alpha) === 1 ? (rgbaToHex(value) ?? value) : value;
};

function ColorFormField({ name, label }: ColorFormFieldProps) {
	const value = useCurrentBuilderResumeSelector((resume) => resume.data.metadata.design.colors[name]);
	const update = useUpdateResumeData();
	const [typed, setTyped] = useState<string | null>(null);
	const change = (next: string) =>
		update((draft) => {
			draft.metadata.design.colors[name] = next;
		});
	return (
		<FormItem className="gap-1.5">
			<FormLabel>{label}</FormLabel>
			<div className="flex items-center gap-2">
				<ColorPicker
					aria-label={
						name === "text"
							? t`Pick the text color`
							: name === "background"
								? t`Pick the background color`
								: t`Choose accent color`
					}
					compact
					popupLabel={name === "text" ? t`Text color` : name === "background" ? t`Background color` : t`Accent color`}
					className={wellClassName}
					value={value}
					onChange={change}
				/>
				<FormControl
					render={
						<Input
							name={name}
							value={typed ?? displayColor(value)}
							className="font-mono text-[13px]/4 font-medium"
							onBlur={() => setTyped(null)}
							onChange={(e) => {
								const value = e.target.value;
								setTyped(value);
								const hex = normalizeHex(value);
								if (hex) change(hexToRgba(hex));
								else if (/^rgba?\(/i.test(value.trim())) change(value);
							}}
						/>
					}
				/>
			</div>
		</FormItem>
	);
}

export function ColorSection() {
	return (
		<div className="grid gap-0">
			<ColorGroup />
			<section className="grid gap-0">
				<h3 className="pt-6 pb-2 t-section-title">
					<Trans>Text and background</Trans>
				</h3>
				<ColorSectionForm includePrimary={false} />
				<Help className="mt-2">
					<Trans>Near-black text on white prints cleanly and is what applicant tracking systems expect.</Trans>
				</Help>
			</section>
		</div>
	);
}
