import type { Basics, BasicsField, CustomField } from "@reactive-resume/schema/resume/data";
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { toggleBasicsField } from "@reactive-resume/resume/contact-details";
import { Icon } from "@reactive-resume/ui/components/icon";
import { IconButton } from "@reactive-resume/ui/components/icon-button";
import { Input } from "@reactive-resume/ui/components/input";
import { generateId } from "@reactive-resume/utils/string";
import { TextField, validateEmail, WebsiteField } from "./fields";
import { PictureSettings } from "./picture-settings";
import { SectionsCrumb } from "./section-view";
import { IconPicker } from "@/components/input/icon-picker";
import { useCurrentBuilderResumeSelector, useUpdateResumeData } from "@/features/resume/builder/draft";
import { PanelBody, PanelHeader } from "@/features/resume/editor/chrome/panel";

function VisibilityButton({
	name,
	hidden,
	locked,
	onClick,
}: {
	name: string;
	hidden: boolean;
	locked: boolean;
	onClick: () => void;
}) {
	return (
		<IconButton
			icon={hidden ? "eye-slash" : "eye"}
			label={hidden ? t`Show on page: ${name}` : t`Hide from page: ${name}`}
			size="icon-sm"
			disabled={locked}
			onClick={onClick}
		/>
	);
}

function useBasicsWriter() {
	const updateResumeData = useUpdateResumeData();
	return (key: string, mutate: (basics: Basics) => void) =>
		updateResumeData((draft) => mutate(draft.basics), { coalesceKey: `basics.${key}` });
}

/**
 * Basics: who the resume is about. The photo, name and headline, then how to reach them and any extra fields. It is
 * always first on the page, whose header selects it.
 */
export function BasicsView({ locked }: { locked: boolean }) {
	const basics = useCurrentBuilderResumeSelector((resume) => resume.data.basics);
	const resumeId = useCurrentBuilderResumeSelector((resume) => resume.id);
	const write = useBasicsWriter();
	const updateResumeData = useUpdateResumeData();

	const fieldLabel = (key: BasicsField, name: string) => ({
		label: name,
		labelAction: (
			<VisibilityButton
				name={name}
				hidden={basics.hiddenFields?.includes(key) ?? false}
				locked={locked}
				onClick={() => updateResumeData((draft) => toggleBasicsField(draft.basics, key))}
			/>
		),
	});

	const text = (key: Exclude<BasicsField, "website">, name: string) => ({
		...fieldLabel(key, name),
		value: basics[key],
		onChange: (value: string) =>
			write(key, (target) => {
				target[key] = value;
			}),
	});

	return (
		<PanelBody id="sidebar-basics" className="pb-6">
			<PanelHeader crumb={<SectionsCrumb />} title={<Trans>Basics</Trans>} />
			<fieldset disabled={locked} className="m-0 mt-3 grid min-w-0 grid-cols-2 items-start gap-3 border-0 p-0">
				<PictureSettings key={resumeId} locked={locked} />
				<TextField
					wide
					autoComplete="name"
					// A blank resume opens straight into the name field.
					autoFocus={!locked && !basics.name}
					{...text("name", t`Full name`)}
				/>
				<TextField wide {...text("headline", t`Headline`)} />
				{/* Addresses run long: Email gets a full row, also in a narrow panel. */}
				<TextField wide type="email" autoComplete="email" validate={validateEmail} {...text("email", t`Email`)} />
				<TextField type="tel" autoComplete="tel" {...text("phone", t`Phone`)} />
				<TextField {...text("location", t`Location`)} />
				<WebsiteField
					{...fieldLabel("website", t`Website`)}
					value={basics.website}
					allowInlineLink={false}
					onChange={(website) =>
						write("website", (target) => {
							target.website = { url: website.url, label: website.label };
						})
					}
				/>
				<p className="col-span-full -mt-1 t-caption text-ink-3">
					<Trans>The label prints in place of the address. Empty prints the address.</Trans>
				</p>
				<div className="col-span-full grid gap-1.5">
					<span className="text-[13px]/[18px] font-medium">
						<Trans>Custom fields</Trans>
					</span>
					<CustomFields
						fields={basics.customFields}
						locked={locked}
						edit={(key, mutate) =>
							updateResumeData((draft) => mutate(draft.basics.customFields), {
								coalesceKey: `basics.customFields.${key}`,
							})
						}
					/>
				</div>
			</fieldset>
		</PanelBody>
	);
}

/**
 * Extra contact details (icon, text and an optional link), as "Add field" under Website. `edit` changes the list where
 * it's kept: the resume's basics, or a letter's own sender details.
 */
type CustomFieldsProps = {
	fields: CustomField[];
	locked: boolean;
	edit: (key: string, mutate: (list: CustomField[]) => void) => void;
};
export function CustomFields({ fields, locked, edit }: CustomFieldsProps) {
	const [openLink, setOpenLink] = useState<string | null>(null);
	return (
		<div className="col-span-full grid gap-2">
			{fields.map((field, index) => (
				<div key={field.id} className="grid gap-1.5">
					<div className="flex items-center gap-1.5">
						<IconPicker
							disabled={locked}
							value={field.icon}
							popoverProps={{ modal: true }}
							onChange={(icon) =>
								edit(`${field.id}.icon`, (list) => {
									const target = list[index];
									if (target) target.icon = icon;
								})
							}
						/>
						<Input
							disabled={locked}
							aria-label={t`Field ${i18n.number(index + 1)}`}
							dir="auto"
							value={field.text}
							onChange={(event) =>
								edit(`${field.id}.text`, (list) => {
									const target = list[index];
									if (target) target.text = event.target.value;
								})
							}
						/>
						<IconButton
							id={`custom-link-${field.id}`}
							disabled={locked}
							icon={field.link ? "link-simple-horizontal" : "link-simple-horizontal-break"}
							label={field.link ? t`Edit link` : t`Add a link`}
							aria-expanded={openLink === field.id}
							className={field.link ? "text-accent-text" : "text-ink-3"}
							onClick={() => setOpenLink(openLink === field.id ? null : field.id)}
						/>
						<IconButton
							icon="arrow-up"
							label={t`Move field up`}
							size="icon-sm"
							disabled={locked || index === 0}
							onClick={() => edit(`${field.id}.move`, (list) => list.splice(index - 1, 0, ...list.splice(index, 1)))}
						/>
						<VisibilityButton
							name={field.text || t`Field ${i18n.number(index + 1)}`}
							hidden={field.hidden ?? false}
							locked={locked}
							onClick={() =>
								edit(`${field.id}.hidden`, (list) => {
									const target = list.find((item) => item.id === field.id);
									if (target) target.hidden = !target.hidden;
								})
							}
						/>
						<IconButton
							icon="x"
							label={t`Remove field`}
							disabled={locked}
							size="icon-sm"
							onClick={() => edit(`${field.id}.remove`, (list) => list.splice(index, 1))}
						/>
					</div>
					{openLink === field.id && (
						<Input
							disabled={locked}
							type="url"
							dir="ltr"
							aria-label={t`Link address`}
							placeholder="https://"
							value={field.link}
							className="ms-10 w-[calc(100%-40px)]"
							autoFocus
							onKeyDown={(event) => {
								if (event.key === "Escape") {
									event.stopPropagation();
									setOpenLink(null);
									document.getElementById(`custom-link-${field.id}`)?.focus();
								}
							}}
							onChange={(event) =>
								edit(`${field.id}.link`, (list) => {
									const target = list[index];
									if (target) target.link = event.target.value;
								})
							}
						/>
					)}
				</div>
			))}
			<button
				type="button"
				disabled={locked}
				className="flex h-7 w-fit items-center gap-1.5 rounded-xs text-sm/5 font-medium text-accent-text hover:underline disabled:pointer-events-none disabled:opacity-45"
				onClick={() => edit("add", (list) => list.push({ id: generateId(), icon: "acorn", text: "", link: "" }))}
			>
				<Icon name="plus" size={16} />
				<Trans>Add field</Trans>
			</button>
		</div>
	);
}
