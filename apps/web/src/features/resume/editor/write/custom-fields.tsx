import type { CustomField } from "@reactive-resume/schema/resume/data";
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { Icon } from "@reactive-resume/ui/components/icon";
import { IconButton } from "@reactive-resume/ui/components/icon-button";
import { Input } from "@reactive-resume/ui/components/input";
import { generateId } from "@reactive-resume/utils/string";
import { IconPicker } from "@/components/input/icon-picker";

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
