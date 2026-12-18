import type { EducationItem, ExperienceItem } from "./data";
import itemLabelCatalog from "./item-label-catalog.json";

// English source text; `pnpm pdf:translations` writes the translations from the web catalogs.
const employmentTypeLabels = { "full-time": "Full-time", "part-time": "Part-time" } as const;
const educationModeLabels = { remote: "Remote", "e-learning": "E-learning" } as const;

const catalogs: Record<string, Record<string, string>> = itemLabelCatalog;

const translate = (english: string | undefined, locale: string) =>
	english ? (catalogs[locale]?.[english] ?? english) : "";

const joinLabel = (text: string, label: string) => [text, label].filter((part) => part.trim()).join(" • ");

/** "Full-time" or "Part-time" in the resume's locale; empty when unspecified. */
export const getEmploymentTypeLabel = (employmentType: ExperienceItem["employmentType"] | undefined, locale: string) =>
	translate(employmentType ? employmentTypeLabels[employmentType] : undefined, locale);

/** "Remote" or "E-learning" in the resume's locale; empty when unspecified. */
export const getEducationModeLabel = (educationMode: EducationItem["educationMode"] | undefined, locale: string) =>
	translate(educationMode ? educationModeLabels[educationMode] : undefined, locale);

/** The position as printed, followed by its employment type: "Engineer • Full-time". */
export const formatPositionWithEmploymentType = (
	item: Pick<ExperienceItem, "position"> & Partial<Pick<ExperienceItem, "employmentType">>,
	locale: string,
) => joinLabel(item.position, getEmploymentTypeLabel(item.employmentType, locale));

/** The school as printed, followed by how it was attended: "University • E-learning". */
export const formatSchoolWithEducationMode = (
	item: Pick<EducationItem, "school"> & Partial<Pick<EducationItem, "educationMode">>,
	locale: string,
) => joinLabel(item.school, getEducationModeLabel(item.educationMode, locale));
