import type { EntryWriter } from "./fields";
import type { Entry } from "./model";
import type { CustomSectionType, RoleItem, Website } from "@reactive-resume/schema/resume/data";
import type { DateFormat, ResumeDates } from "@reactive-resume/schema/resume/dates";
import type { ReactNode } from "react";
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect } from "react";
import { EMPTY_RESUME_DATES } from "@reactive-resume/schema/resume/dates";
import { Button } from "@reactive-resume/ui/components/button";
import { FormControl, FormItem, FormLabel } from "@reactive-resume/ui/components/form";
import { Icon } from "@reactive-resume/ui/components/icon";
import { IconButton } from "@reactive-resume/ui/components/icon-button";
import { NativeSelect } from "@reactive-resume/ui/components/native-select";
import { PopoverTrigger } from "@reactive-resume/ui/components/popover";
import { generateId } from "@reactive-resume/utils/string";
import { useEditorStore } from "../store";
import { DatesField } from "./dates-field";
import { MoreOptions, TextField, WebsiteField } from "./fields";
import { RichTextEditor } from "./rich-text-editor";
import { ChipInput } from "@/components/input/chip-input";
import { ColorPicker } from "@/components/input/color-picker";
import { IconPicker } from "@/components/input/icon-picker";

export type PageSettings = { locale: string; dateFormat?: DateFormat | undefined };

type FieldSetProps = { entry: Entry; write: EntryWriter; page: PageSettings; locked: boolean };

type Values = Record<string, unknown> & {
	website?: Website & { inlineLink?: boolean };
	dates?: ResumeDates;
	keywords?: string[];
	roles?: RoleItem[];
	level?: number;
};

const valuesOf = (entry: Entry) => entry as unknown as Values;
const str = (value: unknown) => (typeof value === "string" ? value : "");

/** A text field bound to one entry field. */
function Text({
	entry,
	write,
	field,
	label,
	wide,
	autoFocus,
}: FieldSetProps & { field: string; label: ReactNode; wide?: boolean; autoFocus?: boolean | undefined }) {
	return (
		<TextField
			label={label}
			value={str(valuesOf(entry)[field])}
			placeholder={field === "grade" || field === "phone" ? t`Optional` : undefined}
			wide={wide}
			autoFocus={autoFocus}
			data-entry-field={field}
			onChange={(value) =>
				write(field, (target) => {
					target[field] = value;
				})
			}
		/>
	);
}

/** A choice bound to one entry field; the empty option leaves it unspecified. */
function Choice({
	entry,
	write,
	field,
	label,
	options,
}: FieldSetProps & { field: string; label: ReactNode; options: { value: string; label: string }[] }) {
	return (
		<FormItem>
			<FormLabel>{label}</FormLabel>
			<FormControl
				render={
					<NativeSelect
						value={str(valuesOf(entry)[field])}
						data-entry-field={field}
						onChange={(event) => {
							const { value } = event.target;
							write(field, (target) => {
								target[field] = value;
							});
						}}
					>
						<option value="">{t`Not set`}</option>
						{options.map((option) => (
							<option key={option.value} value={option.value}>
								{option.label}
							</option>
						))}
					</NativeSelect>
				}
			/>
		</FormItem>
	);
}

function EmploymentType(props: FieldSetProps) {
	return (
		<Choice
			{...props}
			field="employmentType"
			label={<Trans>Employment type</Trans>}
			options={[
				{ value: "full-time", label: t({ message: "Full-time", context: "Employment type" }) },
				{ value: "part-time", label: t({ message: "Part-time", context: "Employment type" }) },
			]}
		/>
	);
}

function Dates({ entry, write, page, single, expectable }: FieldSetProps & { single?: boolean; expectable?: boolean }) {
	return (
		<DatesField
			className={single ? "" : "col-span-full"}
			dates={valuesOf(entry).dates ?? EMPTY_RESUME_DATES}
			single={single}
			expectable={expectable}
			locale={page.locale}
			format={page.dateFormat}
			onChange={(dates) =>
				write("dates", (target) => {
					target.dates = dates;
				})
			}
		/>
	);
}

function Link({ entry, write }: FieldSetProps) {
	const website = valuesOf(entry).website ?? { url: "", label: "", inlineLink: false };
	return (
		<WebsiteField
			value={website}
			onChange={(value) =>
				write("website", (target) => {
					target.website = value;
				})
			}
		/>
	);
}

function Description({
	entry,
	write,
	field = "description",
	label,
	locked,
	placeholder = t`What you did, and what changed because of it.`,
}: FieldSetProps & { field?: string; label?: string; placeholder?: string }) {
	return (
		<div className="col-span-full grid gap-1.5">
			<span className="text-[13px] leading-[18px] font-medium text-ink-2">{label ?? t`Description`}</span>
			<RichTextEditor
				label={label ?? t`Description`}
				disabled={locked}
				placeholder={placeholder}
				value={str(valuesOf(entry)[field])}
				onChange={(html, options) =>
					write(
						field,
						(target) => {
							target[field] = html;
						},
						options,
					)
				}
			/>
		</div>
	);
}

function Keywords({ entry, write, label }: FieldSetProps & { label: ReactNode }) {
	return (
		<FormItem className="col-span-full">
			<FormLabel>{label}</FormLabel>
			<FormControl
				render={
					<ChipInput
						value={valuesOf(entry).keywords ?? []}
						onChange={(keywords) =>
							write("keywords", (target) => {
								target.keywords = keywords;
							})
						}
					/>
				}
			/>
		</FormItem>
	);
}

function Level({ entry, write }: FieldSetProps) {
	const level = Number(valuesOf(entry).level ?? 0);
	return (
		<div className="col-span-full grid gap-1.5">
			<span className="t-small font-medium text-ink-2">
				<Trans>Level</Trans>
			</span>
			<div className="flex items-center gap-3">
				<div className="relative flex h-6 items-center gap-1 rounded-sm has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent">
					{[1, 2, 3, 4, 5].map((pip) => (
						<span
							key={pip}
							aria-hidden="true"
							className={
								pip <= level
									? "h-2 w-6 rounded-full bg-ink"
									: "h-2 w-6 rounded-full bg-sunken shadow-[inset_0_0_0_1px_var(--line-2)]"
							}
						/>
					))}
					<input
						type="range"
						min={0}
						max={5}
						step={1}
						value={level}
						aria-label={t`Level`}
						className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
						onChange={(event) =>
							write("level", (target) => {
								target.level = Number(event.target.value);
							})
						}
					/>
				</div>
				<span className="t-mono text-ink-2">
					<Trans>{i18n.number(level)} of 5</Trans>
				</span>
				<span className="ms-auto text-xs text-ink-3">
					<Trans>0 hides it</Trans>
				</span>
			</div>
		</div>
	);
}

/** The icon printed before the entry, and its colour (blank uses the template's). */
function IconAndColor({ entry, write }: FieldSetProps) {
	const values = valuesOf(entry);
	return (
		<div className="col-span-full flex items-center gap-2">
			<IconPicker
				value={str(values.icon)}
				onChange={(icon: string) =>
					write("icon", (target) => {
						target.icon = icon;
					})
				}
				popoverProps={{ modal: true }}
				variant="secondary"
				size="default"
			>
				{str(values.icon) ? (
					<i aria-hidden="true" className={`ph ph-${str(values.icon)}`} />
				) : (
					<Icon name="circle-dashed" />
				)}
				{str(values.icon) ? <Trans>Icon</Trans> : <Trans>No icon</Trans>}
				<Icon name="caret-down" size={16} />
			</IconPicker>
			<ColorPicker
				value={str(values.iconColor)}
				onChange={(color) =>
					write("iconColor", (target) => {
						target.iconColor = color;
					})
				}
				trigger={
					<PopoverTrigger
						aria-label={t`Icon color`}
						className="flex h-9 items-center gap-2 rounded-lg border border-line-2 bg-raised px-2.5 text-sm"
					>
						<span
							className="size-4 rounded-sm border border-line-2"
							style={{ backgroundColor: str(values.iconColor) || "currentColor" }}
						/>
						{str(values.iconColor) ? <Trans>Icon color</Trans> : <Trans>Template color</Trans>}
					</PopoverTrigger>
				}
			/>
		</div>
	);
}

function Roles({ entry, write, page, locked }: FieldSetProps) {
	const roles = valuesOf(entry).roles ?? [];

	const writeRoles = (key: string, mutate: (roles: RoleItem[]) => void, options?: Parameters<EntryWriter>[2]) =>
		write(
			`roles:${key}`,
			(target) => {
				mutate(target.roles as RoleItem[]);
			},
			options,
		);

	return (
		<div className="col-span-full grid gap-3">
			<span className="flex items-center justify-between t-small font-medium text-ink-2">
				<Trans>Roles</Trans>
				{roles.length > 0 && (
					<span className="t-caption font-normal text-ink-3">
						<Trans>{roles.length} · newest first</Trans>
					</span>
				)}
			</span>
			{roles.map((role, index) => (
				<div key={role.id} className="grid grid-cols-2 gap-x-3 gap-y-2.5 border-t border-line pt-3">
					<div className="col-span-full flex items-center justify-between">
						<span className="text-[13px] font-medium text-ink-2">
							<Trans>Role {i18n.number(index + 1)}</Trans>
						</span>
						<div className="flex">
							<IconButton
								icon="arrow-up"
								label={t`Move role up`}
								size="icon-sm"
								disabled={index === 0}
								onClick={() =>
									writeRoles(`move-${role.id}`, (list) => list.splice(index - 1, 0, ...list.splice(index, 1)))
								}
							/>
							<IconButton
								icon="arrow-down"
								label={t`Move role down`}
								size="icon-sm"
								disabled={index === roles.length - 1}
								onClick={() =>
									writeRoles(`move-${role.id}`, (list) => list.splice(index + 1, 0, ...list.splice(index, 1)))
								}
							/>
							<IconButton
								icon="trash"
								label={t`Remove role`}
								size="icon-sm"
								onClick={() => writeRoles(`remove-${role.id}`, (list) => list.splice(index, 1))}
							/>
						</div>
					</div>
					<TextField
						label={<Trans>Position</Trans>}
						value={role.position}
						wide
						onChange={(value) =>
							writeRoles(`${role.id}:position`, (list) => {
								const target = list[index];
								if (target) target.position = value;
							})
						}
					/>
					<DatesField
						className="col-span-full"
						dates={role.dates ?? EMPTY_RESUME_DATES}
						locale={page.locale}
						format={page.dateFormat}
						onChange={(dates) =>
							writeRoles(`${role.id}:dates`, (list) => {
								const target = list[index];
								if (target) target.dates = dates;
							})
						}
					/>
					<div className="col-span-full grid gap-1.5">
						<span className="text-[13px] leading-[18px] font-medium text-ink-2">
							<Trans>Description</Trans>
						</span>
						<RichTextEditor
							label={t`Description of role ${i18n.number(index + 1)}`}
							disabled={locked}
							value={role.description}
							onChange={(html, options) =>
								writeRoles(
									`${role.id}:description`,
									(list) => {
										const target = list[index];
										if (target) target.description = html;
									},
									options,
								)
							}
						/>
					</div>
				</div>
			))}

			<Button
				variant="secondary"
				size="sm"
				className="w-fit"
				onClick={() =>
					writeRoles("add", (list) => {
						list.push({
							id: generateId(),
							position: "",
							period: "",
							dates: { ...EMPTY_RESUME_DATES },
							description: "",
						});
					})
				}
			>
				<Icon name="plus" size={16} />
				<Trans>Add role</Trans>
			</Button>
			{roles.length === 0 && (
				<p className="t-caption text-ink-3">
					<Trans>For a promotion at the same company: its own position, dates and description.</Trans>
				</p>
			)}
		</div>
	);
}

/** The fields each entry type edits, in a two-column grid. The first field takes focus on a new draft. */
export function EntryFields({
	type,
	autoFocus,
	...props
}: FieldSetProps & { type: CustomSectionType; autoFocus?: boolean | undefined }) {
	// Consume the request after fields mount, including when a phone sheet mounts them through its portal.
	useEffect(() => {
		if (autoFocus) useEditorStore.setState({ focusEntryId: null });
	}, [autoFocus]);

	switch (type) {
		case "experience":
			return (
				<>
					<Text {...props} field="company" label={<Trans>Company</Trans>} autoFocus={autoFocus} />
					<Text {...props} field="location" label={<Trans>Location</Trans>} />
					{!valuesOf(props.entry).roles?.length && (
						<>
							<Text {...props} field="position" label={<Trans>Position</Trans>} wide />
							<EmploymentType {...props} />
							<Dates {...props} />
							<Description {...props} />
						</>
					)}
					<Roles {...props} />
					<MoreOptions>
						{Boolean(valuesOf(props.entry).roles?.length) && (
							<>
								<Text {...props} field="position" label={<Trans>Position</Trans>} wide />
								<EmploymentType {...props} />
								<Dates {...props} />
								<Description {...props} />
							</>
						)}
						<Link {...props} />
					</MoreOptions>
				</>
			);
		case "education":
			return (
				<>
					<Text {...props} field="school" label={<Trans>School</Trans>} wide autoFocus={autoFocus} />
					<Text {...props} field="degree" label={<Trans>Degree</Trans>} />
					<Text {...props} field="area" label={<Trans>Area of study</Trans>} />
					<Text {...props} field="grade" label={<Trans>Grade</Trans>} />
					<Text {...props} field="location" label={<Trans>Location</Trans>} />
					<Choice
						{...props}
						field="educationMode"
						label={<Trans>Study mode</Trans>}
						options={[
							{ value: "remote", label: t({ message: "Remote", context: "Study mode" }) },
							{ value: "e-learning", label: t({ message: "E-learning", context: "Study mode" }) },
						]}
					/>
					<Dates {...props} expectable />
					<Link {...props} />
					<Description {...props} placeholder={t`Thesis, honors, relevant courses.`} />
				</>
			);
		case "projects":
			return (
				<>
					<Text {...props} field="name" label={<Trans>Name</Trans>} wide autoFocus={autoFocus} />
					<Dates {...props} />
					<Link {...props} />
					<Description {...props} />
				</>
			);
		case "skills":
			return (
				<>
					<Text {...props} field="name" label={<Trans>Name</Trans>} autoFocus={autoFocus} />
					<Text {...props} field="proficiency" label={<Trans>Proficiency</Trans>} />
					<Keywords {...props} label={<Trans>Keywords</Trans>} />
					<MoreOptions>
						<Level {...props} />
						<IconAndColor {...props} />
					</MoreOptions>
				</>
			);
		case "languages":
			return (
				<>
					<Text {...props} field="language" label={<Trans>Language</Trans>} autoFocus={autoFocus} />
					<Text {...props} field="fluency" label={<Trans>Fluency</Trans>} />
					<MoreOptions>
						<Level {...props} />
					</MoreOptions>
				</>
			);
		case "interests":
			return (
				<>
					<Text {...props} field="name" label={<Trans>Name</Trans>} wide autoFocus={autoFocus} />
					<Keywords {...props} label={<Trans>Keywords</Trans>} />
					<MoreOptions>
						<IconAndColor {...props} />
					</MoreOptions>
				</>
			);
		case "awards":
			return (
				<>
					<Text {...props} field="title" label={<Trans>Title</Trans>} wide autoFocus={autoFocus} />
					<Text {...props} field="awarder" label={<Trans>Awarder</Trans>} />
					<Dates {...props} single />
					<Link {...props} />
					<Description {...props} />
				</>
			);
		case "certifications":
			return (
				<>
					<Text {...props} field="title" label={<Trans>Title</Trans>} wide autoFocus={autoFocus} />
					<Text {...props} field="issuer" label={<Trans>Issuer</Trans>} />
					<Dates {...props} single />
					<Link {...props} />
					<Description {...props} placeholder={t`What it covers, or a credential number.`} />
				</>
			);
		case "publications":
			return (
				<>
					<Text {...props} field="title" label={<Trans>Title</Trans>} wide autoFocus={autoFocus} />
					<Text {...props} field="publisher" label={<Trans>Publisher</Trans>} />
					<Dates {...props} single />
					<Link {...props} />
					<Description {...props} />
				</>
			);
		case "volunteer":
			return (
				<>
					<Text {...props} field="organization" label={<Trans>Organization</Trans>} autoFocus={autoFocus} />
					<Text {...props} field="location" label={<Trans>Location</Trans>} />
					<Dates {...props} />
					<Link {...props} />
					<Description {...props} />
				</>
			);
		case "references":
			return (
				<>
					<Text {...props} field="name" label={<Trans>Name</Trans>} autoFocus={autoFocus} />
					<Text {...props} field="position" label={<Trans>Position</Trans>} />
					<Text {...props} field="phone" label={<Trans>Phone</Trans>} wide />
					<Link {...props} />
					<Description {...props} />
				</>
			);
		case "profiles":
			return (
				<>
					<Text {...props} field="network" label={<Trans>Network</Trans>} autoFocus={autoFocus} />
					<Text {...props} field="username" label={<Trans>Username</Trans>} />
					<Link {...props} />
					<MoreOptions>
						<IconAndColor {...props} />
					</MoreOptions>
				</>
			);
		case "summary":
			return <Description {...props} field="content" label={t`Text`} />;
		// Letters are documents of their own; a resume that still carries one hands it over when it saves.
		case "cover-letter":
			return null;
	}
}
