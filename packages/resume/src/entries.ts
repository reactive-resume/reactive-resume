import type { CustomSectionItem, CustomSectionType } from "@reactive-resume/schema/resume/data";
import { EMPTY_RESUME_DATES } from "@reactive-resume/schema/resume/dates";
import { generateId } from "@reactive-resume/utils/string";

const website = () => ({ url: "", label: "", inlineLink: false });
const dates = () => ({ ...EMPTY_RESUME_DATES });

/** A new, empty entry of a type: the starting point for "+ Add" and for Add section's first draft. */
export function createEntry(type: CustomSectionType): CustomSectionItem {
	const base = { id: generateId(), hidden: false };
	const fields: Record<CustomSectionType, Record<string, unknown>> = {
		profiles: { icon: "", iconColor: "", network: "", username: "", website: website() },
		experience: {
			company: "",
			companyDescription: "",
			position: "",
			location: "",
			period: "",
			dates: dates(),
			website: website(),
			description: "",
			roles: [],
		},
		education: {
			school: "",
			degree: "",
			area: "",
			grade: "",
			location: "",
			period: "",
			dates: dates(),
			website: website(),
			description: "",
		},
		projects: { name: "", period: "", dates: dates(), website: website(), description: "" },
		skills: { icon: "", iconColor: "", name: "", proficiency: "", level: 0, keywords: [] },
		languages: { language: "", fluency: "", level: 0 },
		interests: { icon: "", iconColor: "", name: "", keywords: [] },
		awards: { title: "", awarder: "", date: "", dates: dates(), website: website(), description: "" },
		certifications: { title: "", issuer: "", date: "", dates: dates(), website: website(), description: "" },
		publications: { title: "", publisher: "", date: "", dates: dates(), website: website(), description: "" },
		volunteer: { organization: "", location: "", period: "", dates: dates(), website: website(), description: "" },
		references: { name: "", position: "", website: website(), phone: "", description: "" },
		summary: { content: "" },
		"cover-letter": { recipient: "", content: "" },
	};
	return { ...base, ...fields[type] } as CustomSectionItem;
}

/** The field an entry needs before it prints. Types without one always print. */
const PRIMARY_FIELD: Partial<Record<CustomSectionType, string>> = {
	profiles: "network",
	experience: "company",
	education: "school",
	projects: "name",
	skills: "name",
	languages: "language",
	interests: "name",
	awards: "title",
	certifications: "title",
	publications: "title",
	volunteer: "organization",
	references: "name",
};

export const getPrimaryField = (type: CustomSectionType) => PRIMARY_FIELD[type];

/** An entry without its primary field is a draft: it's kept, but not printed. */
export function isDraftEntry(type: CustomSectionType, entry: object): boolean {
	const field = PRIMARY_FIELD[type];
	if (!field) return false;
	const value = (entry as Record<string, unknown>)[field];
	return typeof value !== "string" || !value.trim();
}

const hasText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

const hasPosition = (role: unknown): role is { position: string } =>
	typeof role === "object" && role !== null && hasText((role as { position?: unknown }).position);

/** An experience entry as it prints: only roles with a position, and its own position unless a printed role repeats it. */
function printedExperience<T extends object>(entry: T): T {
	const { position, roles } = entry as { position?: unknown; roles?: unknown };
	if (!Array.isArray(roles)) return entry;

	const printedRoles = roles.filter(hasPosition);
	const hidesPosition =
		typeof position === "string" &&
		position !== "" &&
		(!position.trim() || printedRoles.some((role) => role.position.trim() === position.trim()));
	if (printedRoles.length === roles.length && !hidesPosition) return entry;

	return { ...entry, roles: printedRoles, ...(hidesPosition ? { position: "" } : {}) };
}

/** The entries every format prints: neither hidden nor drafts, and experience entries without repeated positions. */
export const printedEntries = <T extends { hidden: boolean }>(type: CustomSectionType, items: T[]): T[] => {
	const printed = items.filter((item) => !item.hidden && !isDraftEntry(type, item));
	return type === "experience" ? printed.map(printedExperience) : printed;
};
