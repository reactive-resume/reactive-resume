import type { Basics } from "@reactive-resume/schema/resume/data";
import { Trans } from "@lingui/react/macro";
import { CustomFields } from "./custom-fields";
import { TextField, validateEmail, WebsiteField } from "./fields";
import { PictureSettings } from "./picture-settings";
import { SectionsCrumb } from "./section-view";
import { useCurrentBuilderResumeSelector, useUpdateResumeData } from "@/features/resume/builder/draft";
import { PanelBody, PanelHeader } from "@/features/resume/editor/chrome/panel";

type TextKey = "name" | "headline" | "email" | "phone" | "location";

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

	const text = (key: TextKey) => ({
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
					label={<Trans>Full name</Trans>}
					wide
					autoComplete="name"
					// A blank resume opens straight into the name field.
					autoFocus={!locked && !basics.name}
					{...text("name")}
				/>
				<TextField label={<Trans>Headline</Trans>} wide {...text("headline")} />
				{/* Addresses run long: Email gets a full row, also in a narrow panel. */}
				<TextField
					label={<Trans>Email</Trans>}
					wide
					type="email"
					autoComplete="email"
					validate={validateEmail}
					{...text("email")}
				/>
				<TextField label={<Trans>Phone</Trans>} type="tel" autoComplete="tel" {...text("phone")} />
				<TextField label={<Trans>Location</Trans>} {...text("location")} />
				<WebsiteField
					label={<Trans>Website</Trans>}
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
