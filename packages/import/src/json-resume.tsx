import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { z } from "zod";
import { getNetworkIcon } from "@reactive-resume/resume/icons";
import { resumeDataSchema } from "@reactive-resume/schema/resume/data";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { generateId } from "@reactive-resume/utils/string";
import { toRangeDates, toSingleDates } from "./date";
import { rethrowAsImportError, summarizeOtherIssues } from "./error";
import { arrayToHtmlList, toHtmlDescription } from "./html";
import { parseLanguageLevel, parseLevel } from "./level";

const createUrl = (url?: string, label?: string): { url: string; label: string } => {
	if (!url) return { url: "", label: "" };
	return { url, label: label || url };
};

const createItemWebsite = (url?: string, label?: string) => ({
	...createUrl(url, label),
	inlineLink: false,
});

// Custom ISO 8601 date pattern that allows partial dates (year only, year-month, or full date)
const iso8601 = z
	.string()
	.regex(
		/^([1-2][0-9]{3}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])|[1-2][0-9]{3}-(?:0[1-9]|1[0-2])|[1-2][0-9]{3})$/,
		"Must be a valid ISO 8601 date (YYYY, YYYY-MM, or YYYY-MM-DD)",
	);

// Many exporters write "" for a field they have no value for (a current role's end date, a missing link), which
// JSON Resume means as absent.
const blank = <T extends z.ZodType>(schema: T) =>
	z.preprocess((value) => (value === "" ? undefined : value), schema.optional());
const optionalDate = blank(iso8601);
const optionalUrl = blank(z.url());

// Others write null for such a field. Dropping it while the file is parsed makes null mean absent for every field.
const dropNull = (_key: string, value: unknown) => value ?? undefined;

const locationSchema = z.looseObject({
	city: z.string().optional(),
	countryCode: z.string().optional(),
	region: z.string().optional(),
});

const profileSchema = z.looseObject({
	network: z.string().optional(),
	username: z.string().optional(),
	url: optionalUrl,
});

const basicsSchema = z.looseObject({
	name: z.string().optional(),
	label: z.string().optional(),
	image: z.string().optional(),
	email: blank(z.email()),
	phone: z.string().optional(),
	url: optionalUrl,
	summary: z.string().optional(),
	location: locationSchema.optional(),
	profiles: z.array(profileSchema).optional(),
});

const workSchema = z.looseObject({
	name: z.string().optional(),
	location: z.string().optional(),
	// About the company. Files with another value here (null) imported before it was read, so it never fails one.
	description: z.string().optional().catch(undefined),
	position: z.string().optional(),
	url: optionalUrl,
	startDate: optionalDate,
	endDate: optionalDate,
	summary: z.string().optional(),
	highlights: z.array(z.string()).optional(),
});

const volunteerSchema = z.looseObject({
	organization: z.string().optional(),
	position: z.string().optional().catch(undefined),
	url: optionalUrl,
	startDate: optionalDate,
	endDate: optionalDate,
	summary: z.string().optional(),
	highlights: z.array(z.string()).optional(),
});

const educationSchema = z.looseObject({
	institution: z.string().optional(),
	url: optionalUrl,
	area: z.string().optional(),
	studyType: z.string().optional(),
	startDate: optionalDate,
	endDate: optionalDate,
	score: z.string().optional(),
	courses: z.array(z.string()).optional(),
});

const awardSchema = z.looseObject({
	title: z.string().optional(),
	date: optionalDate,
	awarder: z.string().optional(),
	summary: z.string().optional(),
});

const certificateSchema = z.looseObject({
	name: z.string().optional(),
	date: optionalDate,
	url: optionalUrl,
	issuer: z.string().optional(),
});

const publicationSchema = z.looseObject({
	name: z.string().optional(),
	publisher: z.string().optional(),
	releaseDate: optionalDate,
	url: optionalUrl,
	summary: z.string().optional(),
});

const skillSchema = z.looseObject({
	name: z.string().optional(),
	level: z.string().optional(),
	keywords: z.array(z.string()).optional(),
});

const languageSchema = z.looseObject({
	language: z.string().optional(),
	fluency: z.string().optional(),
});

const interestSchema = z.looseObject({
	name: z.string().optional(),
	keywords: z.array(z.string()).optional(),
});

const referenceSchema = z.looseObject({
	name: z.string().optional(),
	reference: z.string().optional(),
});

const projectSchema = z.looseObject({
	name: z.string().optional(),
	description: z.string().optional(),
	highlights: z.array(z.string()).optional(),
	startDate: optionalDate,
	endDate: optionalDate,
	url: optionalUrl,
});

const jsonResumeSchema = z.looseObject({
	basics: basicsSchema.optional(),
	work: z.array(workSchema).optional(),
	volunteer: z.array(volunteerSchema).optional(),
	education: z.array(educationSchema).optional(),
	awards: z.array(awardSchema).optional(),
	certificates: z.array(certificateSchema).optional(),
	publications: z.array(publicationSchema).optional(),
	skills: z.array(skillSchema).optional(),
	languages: z.array(languageSchema).optional(),
	interests: z.array(interestSchema).optional(),
	references: z.array(referenceSchema).optional(),
	projects: z.array(projectSchema).optional(),
});

type JSONResume = z.infer<typeof jsonResumeSchema>;

// ponytail: stateless two-method class → two plain functions
function convertJSONResume(jsonResume: JSONResume): ResumeData {
	// Clone so the writes below never mutate the shared defaultResumeData singleton.
	const result: ResumeData = structuredClone(defaultResumeData);

	const basics = jsonResume.basics ?? {};
	result.basics = {
		name: basics.name || "",
		headline: basics.label || "",
		email: basics.email || "",
		phone: basics.phone || "",
		location: [basics.location?.city, basics.location?.region, basics.location?.countryCode].filter(Boolean).join(", "),
		website: createUrl(basics.url),
		customFields: [],
	};
	result.picture.url = basics.image ?? "";
	result.summary.content = toHtmlDescription(basics.summary);

	// Map work to experience
	result.sections.experience.items = (jsonResume.work ?? [])
		.filter((work) => work.name || work.position)
		.map((work) => ({
			id: generateId(),
			hidden: false,
			company: work.name || "",
			companyDescription: work.description?.trim() || "",
			position: work.position || "",
			location: work.location || "",
			period: "",
			dates: toRangeDates(work.startDate, work.endDate),
			website: createItemWebsite(work.url),
			roles: [],
			description: toHtmlDescription(work.summary, work.highlights),
		}));

	// Map education
	result.sections.education.items = (jsonResume.education ?? [])
		.filter((edu) => edu.institution)
		.map((edu) => ({
			id: generateId(),
			hidden: false,
			school: edu.institution || "",
			degree: edu.studyType || "",
			area: edu.area || "",
			grade: edu.score || "",
			location: "",
			period: "",
			dates: toRangeDates(edu.startDate, edu.endDate),
			website: createItemWebsite(edu.url),
			description: arrayToHtmlList(edu.courses ?? []),
		}));

	// Map projects
	result.sections.projects.items = (jsonResume.projects ?? [])
		.filter((project) => project.name)
		.map((project) => ({
			id: generateId(),
			hidden: false,
			name: project.name || "",
			period: "",
			dates: toRangeDates(project.startDate, project.endDate),
			website: createItemWebsite(project.url),
			description: toHtmlDescription(project.description, project.highlights),
		}));

	// Map skills
	result.sections.skills.items = (jsonResume.skills ?? [])
		.filter((skill) => skill.name)
		.map((skill) => ({
			id: generateId(),
			hidden: false,
			icon: "star",
			iconColor: "",
			name: skill.name || "",
			proficiency: skill.level || "",
			level: parseLevel(skill.level),
			keywords: skill.keywords || [],
		}));

	// Map languages
	result.sections.languages.items = (jsonResume.languages ?? [])
		.filter((lang) => lang.language)
		.map((lang) => ({
			id: generateId(),
			hidden: false,
			language: lang.language || "",
			fluency: lang.fluency || "",
			level: parseLanguageLevel(lang.fluency),
		}));

	// Map interests
	result.sections.interests.items = (jsonResume.interests ?? [])
		.filter((interest) => interest.name)
		.map((interest) => ({
			id: generateId(),
			hidden: false,
			icon: "star",
			iconColor: "",
			name: interest.name || "",
			keywords: interest.keywords || [],
		}));

	// Map awards
	result.sections.awards.items = (jsonResume.awards ?? [])
		.filter((award) => award.title)
		.map((award) => ({
			id: generateId(),
			hidden: false,
			title: award.title || "",
			awarder: award.awarder || "",
			date: "",
			dates: toSingleDates(award.date),
			website: createItemWebsite(),
			description: toHtmlDescription(award.summary),
		}));

	// Map certificates
	result.sections.certifications.items = (jsonResume.certificates ?? [])
		.filter((cert) => cert.name)
		.map((cert) => ({
			id: generateId(),
			hidden: false,
			title: cert.name || "",
			issuer: cert.issuer || "",
			date: "",
			dates: toSingleDates(cert.date),
			website: createItemWebsite(cert.url),
			description: "",
		}));

	// Map publications
	result.sections.publications.items = (jsonResume.publications ?? [])
		.filter((pub) => pub.name)
		.map((pub) => ({
			id: generateId(),
			hidden: false,
			title: pub.name || "",
			publisher: pub.publisher || "",
			date: "",
			dates: toSingleDates(pub.releaseDate),
			website: createItemWebsite(pub.url),
			description: toHtmlDescription(pub.summary),
		}));

	// Map volunteer
	result.sections.volunteer.items = (jsonResume.volunteer ?? [])
		.filter((vol) => vol.organization)
		.map((vol) => ({
			id: generateId(),
			hidden: false,
			organization: vol.organization || "",
			location: "",
			period: "",
			dates: toRangeDates(vol.startDate, vol.endDate),
			website: createItemWebsite(vol.url),
			description: toHtmlDescription([vol.position, vol.summary].join("\n"), vol.highlights),
		}));

	// Map references
	result.sections.references.items = (jsonResume.references ?? [])
		.filter((ref) => ref.name || ref.reference)
		.map((ref) => ({
			id: generateId(),
			hidden: false,
			name: ref.name || "",
			position: "",
			website: createItemWebsite(),
			phone: "",
			description: toHtmlDescription(ref.reference),
		}));

	// Map profiles (from basics.profiles) to profiles section
	result.sections.profiles.items = (basics.profiles ?? [])
		.filter((profile) => profile.network)
		.map((profile) => ({
			id: generateId(),
			hidden: false,
			icon: getNetworkIcon(profile.network),
			iconColor: "",
			network: profile.network || "",
			username: profile.username || "",
			website: createItemWebsite(profile.url, profile.username || profile.network),
		}));

	return resumeDataSchema.parse(result);
}

const DATE_FIELDS: Record<string, string> = {
	startDate: "start date",
	endDate: "end date",
	date: "date",
	releaseDate: "release date",
};

// How each section's entry is named in a sentence, from the entry itself.
const ENTRY_NAMES: Record<string, (entry: Record<string, unknown>) => string> = {
	work: (entry) => `your role at ${String(entry.name || entry.position || "an unnamed employer")}`,
	volunteer: (entry) => `your volunteering at ${String(entry.organization || "an unnamed organization")}`,
	education: (entry) => `your studies at ${String(entry.institution || "an unnamed school")}`,
	projects: (entry) => `the project ${String(entry.name || "without a name")}`,
	awards: (entry) => `the award ${String(entry.title || "without a title")}`,
	certificates: (entry) => `the certificate ${String(entry.name || "without a name")}`,
	publications: (entry) => `the publication ${String(entry.name || "without a name")}`,
};

/** A bad date names the entry in words ("your role at Acme"), not its field path. */
function describeDateIssue(error: z.ZodError, input: unknown): { message: string; issue: z.core.$ZodIssue } | null {
	for (const issue of error.issues) {
		const [section, index, field] = issue.path;
		const fieldName = typeof field === "string" ? DATE_FIELDS[field] : undefined;
		const entryName = typeof section === "string" ? ENTRY_NAMES[section] : undefined;
		if (!fieldName || !entryName || typeof index !== "number" || issue.path.length !== 3) continue;
		const entries = (input as Record<string, unknown> | null)?.[section as string];
		const entry = Array.isArray(entries) ? entries[index] : undefined;
		const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
		return {
			message: `The ${fieldName} for ${entryName(record)} isn't a date. Use YYYY, YYYY-MM or YYYY-MM-DD in the file, or import a PDF instead.`,
			issue,
		};
	}
	return null;
}

export function parseJSONResume(json: string): ResumeData {
	let input: unknown;
	try {
		input = JSON.parse(json, dropNull);
		return convertJSONResume(jsonResumeSchema.parse(input));
	} catch (error) {
		const dateIssue = error instanceof z.ZodError ? describeDateIssue(error, input) : null;
		if (dateIssue) {
			// Keep the friendlier date wording without dropping every other field that's wrong in the same file.
			const others = error instanceof z.ZodError ? summarizeOtherIssues(error, dateIssue.issue) : null;
			throw new Error(others ? `${dateIssue.message} ${others}` : dateIssue.message);
		}
		rethrowAsImportError(error);
	}
}
