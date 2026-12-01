import type { Basics, BasicsField, ResumeData } from "@reactive-resume/schema/resume/data";

/** Toggle a field on the editable draft. An empty list explicitly shows all built-in fields. */
export function toggleBasicsField(basics: Basics, field: BasicsField): void {
	const hidden = basics.hiddenFields ?? [];
	basics.hiddenFields = hidden.includes(field) ? hidden.filter((key) => key !== field) : [...hidden, field];
}

/** The header used by exports and public views. The editor keeps the original values and order. */
export function visibleBasics(basics: Basics): Basics {
	const { hiddenFields, ...visible } = basics;
	for (const field of hiddenFields ?? []) {
		if (field === "website") visible.website = { url: "", label: "" };
		else visible[field] = "";
	}
	visible.customFields = visible.customFields.filter((field) => !field.hidden);
	return visible;
}

/**
 * Clears the contact details an author chose to hide from the public: the header's email, phone, location and custom
 * fields, and each reference's phone number. Everything public is drawn from data that went through here, so the web
 * page, its PDF, its structured data, its preview card and the API all leave them out.
 */
export function removeContactDetails(data: ResumeData): void {
	Object.assign(data.basics, { email: "", phone: "", location: "", customFields: [] });
	for (const item of data.sections.references.items) item.phone = "";
	for (const section of data.customSections) {
		if (section.type === "references") for (const item of section.items) item.phone = "";
	}
}
