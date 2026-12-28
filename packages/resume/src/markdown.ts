import type { FactCategory } from "@reactive-resume/schema/career";
import type {
	CustomSection,
	CustomSectionType,
	LayoutPage,
	ResumeData,
	SectionType,
} from "@reactive-resume/schema/resume/data";
import { MAX_RESUME_FACT_CHARACTERS } from "@reactive-resume/schema/career-defaults";
import { assertResumeRenderBudget, assertRichTextComplexity } from "@reactive-resume/schema/resume/limits";
import { toSafeLink } from "@reactive-resume/utils/link";
import { printedEntries } from "./entries";
import { isCoverLetterOnlyDocument } from "./export-sections";

type Sections = ResumeData["sections"];

/**
 * Resolves a section's display title from its id. Section titles are stored empty by default and
 * resolved (locale-aware) by the caller — mirroring the PDF/DOCX path — so pass a resolver to get
 * localized headings like "Experience". Without one, the stored (usually empty) title is used.
 */
export type SectionTitleResolver = (sectionId: string) => string | undefined;

/** The sections a page prints, in reading order. A full-width page prints no sidebar, as in the PDF, DOCX and ODT. */
const printedSectionIds = (page: LayoutPage) => [...page.main, ...(page.fullWidth ? [] : page.sidebar)];

/** The same option the PDF, DOCX and ODT renderers take: a standalone letter export asks for the sender block. */
export type MarkdownRenderOptions = { includeCoverLetterHeader?: boolean };

/**
 * Serializes resume data to Markdown — a compact, readable format well suited for feeding
 * into AI agents. Scope the input first with `getResumeExportData(data, target)` to emit only
 * the resume or the cover letter.
 */
export function buildMarkdown(
	data: ResumeData,
	resolveTitle?: SectionTitleResolver,
	options?: MarkdownRenderOptions,
): string {
	assertResumeRenderBudget(data);
	const blocks: string[] =
		options?.includeCoverLetterHeader || !isCoverLetterOnlyDocument(data) ? [...renderHeader(data.basics)] : [];

	for (const page of data.metadata.layout.pages) {
		for (const sectionId of printedSectionIds(page)) {
			blocks.push(...renderSection(sectionId, data, resolveTitle));
		}
	}

	// Collapse runs of blank lines and trailing whitespace into a clean document.
	return `${blocks
		.filter(Boolean)
		.join("\n\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim()}\n`;
}

/** Visible career excerpts, excluding header fields, References and cover letters; no inferred claims or redaction. */
export function resumeFactProposals(data: ResumeData) {
	assertResumeRenderBudget(data);
	const proposals: { text: string; category: FactCategory; quote: string }[] = [];
	let omitted = 0;
	const seen = new Set<string>();
	if (isCoverLetterOnlyDocument(data)) return { proposals, omitted };
	for (const page of data.metadata.layout.pages) {
		for (const id of printedSectionIds(page)) {
			const section =
				id === "summary"
					? data.summary
					: id in data.sections
						? data.sections[id as SectionType]
						: data.customSections.find((item) => item.id === id);
			const type = section && "type" in section ? section.type : id;
			if (
				![
					"summary",
					"experience",
					"education",
					"projects",
					"skills",
					"languages",
					"awards",
					"certifications",
					"publications",
					"volunteer",
				].includes(type)
			)
				continue;
			const sectionHeading = heading(section?.title ?? "");
			const markdown = renderSection(id, data)
				.filter((block, index) => index !== 0 || block !== sectionHeading)
				.join("\n\n")
				.replace(/\n{3,}/g, "\n\n")
				.trim();
			const excerpts = markdown.split(type === "skills" || type === "languages" ? /\n/ : /\n\n(?=### )/);
			for (const excerpt of excerpts) {
				const quote = excerpt.trim();
				if (!quote || seen.has(quote)) continue;
				seen.add(quote);
				if (Array.from(quote).length > MAX_RESUME_FACT_CHARACTERS || proposals.length >= 50) {
					omitted++;
					continue;
				}
				const text = quote
					.replace(/^### /gm, "")
					.replace(/\*\*([^*\n]+)\*\*/g, "$1")
					.replace(/^_([^\n]+)_$/gm, "$1")
					.replace(/^- /gm, "")
					.trim();
				if (!/[\p{L}\p{N}]/u.test(text)) continue;
				const category =
					type === "skills" || type === "languages"
						? "skill"
						: type === "awards" || type === "projects"
							? "accomplishment"
							: "experience";
				proposals.push({ text, category, quote });
			}
		}
	}
	return { proposals, omitted };
}

function renderSection(sectionId: string, data: ResumeData, resolveTitle?: SectionTitleResolver): string[] {
	const titled = <T extends { title: string }>(section: T): T => ({
		...section,
		title: resolveTitle?.(sectionId)?.trim() || section.title,
	});

	if (sectionId === "summary") return renderSummary(titled(data.summary));

	if (sectionId in data.sections) {
		const section = data.sections[sectionId as SectionType];
		return section ? renderBuiltInSection(sectionId as SectionType, titled(section)) : [];
	}

	const customSection = data.customSections.find((cs) => cs.id === sectionId);
	return customSection ? renderCustomSection(titled(customSection)) : [];
}

// --- Header ---

function renderHeader(basics: ResumeData["basics"]): string[] {
	const blocks: string[] = [];
	if (basics.name) blocks.push(`# ${basics.name}`);
	if (basics.headline) blocks.push(`_${basics.headline}_`);

	const contact = [
		basics.email,
		basics.phone,
		basics.location,
		link(basics.website.label || basics.website.url, basics.website.url),
		...basics.customFields.map((field) => (field.link ? link(field.text, field.link) : field.text)),
	].filter(Boolean);

	if (contact.length > 0) blocks.push(contact.join(" · "));
	return blocks;
}

// --- Shared helpers ---

// Like the DOCX, ODT and PDF exports, only web, mail and phone links survive; anything else keeps its label as text.
// The normalized URL has no spaces, and encoded parentheses can't end the Markdown link early.
const markdownHref = (url: string) => toSafeLink(url)?.replaceAll("(", "%28").replaceAll(")", "%29") ?? null;

const link = (label: string, url: string) => {
	const href = url ? markdownHref(url) : null;
	return href ? `[${label || url}](${href})` : label;
};

const heading = (title: string) => (title ? `## ${title}` : "");

/** `### Primary — Secondary` with an optional right-aligned meta suffix in parentheses. */
function entryHeading(primary: string, secondary?: string, meta?: string): string {
	let line = `### ${primary}`;
	if (secondary) line += ` — ${secondary}`;
	if (meta) line += ` (${meta})`;
	return line;
}

const italicLine = (parts: (string | undefined)[]) => {
	const text = parts.filter(Boolean).join(" · ");
	return text ? `_${text}_` : "";
};

function visibleItems<T extends { hidden: boolean }>(section: { hidden: boolean; items: T[] }): T[] {
	if (section.hidden) return [];
	return section.items.filter((item) => !item.hidden);
}

type ResumeStructure = Pick<ResumeData, "basics" | "customSections"> & {
	summary?: ResumeData["summary"] | undefined;
	sections: { [K in keyof ResumeData["sections"]]?: ResumeData["sections"][K] | undefined };
};

/** Structured companion to Markdown, with no private document metadata. Hidden content is left out; drafts stay. */
export function getVisibleResumeStructure(data: ResumeStructure) {
	const sections: Record<string, unknown> = {};
	for (const [id, section] of Object.entries(data.sections)) {
		if (section && !section.hidden)
			sections[id] = { ...section, items: visibleItems<Sections[keyof Sections]["items"][number]>(section) };
	}
	return {
		basics: data.basics,
		...(data.summary && !data.summary.hidden ? { summary: data.summary } : {}),
		sections,
		customSections: data.customSections
			.filter((section) => !section.hidden && section.type !== "cover-letter")
			.map((section) => ({ ...section, items: visibleItems(section) })),
	};
}

// --- Section renderers ---

function renderSummary(summary: ResumeData["summary"]): string[] {
	if (summary.hidden || !summary.content) return [];
	return [heading(summary.title), htmlToMarkdown(summary.content)].filter(Boolean);
}

function renderExperience(section: Sections["experience"]): string[] {
	const items = visibleItems(section);
	if (items.length === 0) return [];

	const blocks: string[] = [heading(section.title)];
	for (const item of items) {
		const roles = item.roles.filter((role) => role.position.trim());
		if (roles.length > 0) {
			blocks.push(
				entryHeading(item.company, undefined, item.period),
				italicLine([item.location]),
				italicLine([item.companyDescription?.trim()]),
			);
			for (const role of roles) {
				blocks.push(italicLine([role.position, role.period]), htmlToMarkdown(role.description));
			}
		} else {
			blocks.push(
				entryHeading(item.company, item.position, item.period),
				italicLine([item.location]),
				italicLine([item.companyDescription?.trim()]),
			);
		}
		blocks.push(htmlToMarkdown(item.description));
		blocks.push(link(item.website.label, item.website.url));
	}
	return blocks.filter(Boolean);
}

function renderEducation(section: Sections["education"]): string[] {
	const items = visibleItems(section);
	if (items.length === 0) return [];

	const blocks: string[] = [heading(section.title)];
	for (const item of items) {
		const degreeArea = [item.degree, item.area].filter(Boolean).join(", ");
		blocks.push(entryHeading(item.school, degreeArea, item.period));
		blocks.push(italicLine([item.location, item.grade ? `Grade: ${item.grade}` : ""]));
		blocks.push(htmlToMarkdown(item.description), link(item.website.label, item.website.url));
	}
	return blocks.filter(Boolean);
}

function renderProjects(section: Sections["projects"]): string[] {
	const items = visibleItems(section);
	if (items.length === 0) return [];

	const blocks: string[] = [heading(section.title)];
	for (const item of items) {
		blocks.push(entryHeading(item.name, undefined, item.period));
		blocks.push(htmlToMarkdown(item.description), link(item.website.label, item.website.url));
	}
	return blocks.filter(Boolean);
}

/** Experience-shaped entries with a title, an issuer/subtitle, a date, and rich-text description. */
function renderDatedEntries(
	section: { hidden: boolean; title: string; items: { hidden: boolean }[] },
	map: (item: never) => {
		title: string;
		subtitle?: string;
		date?: string;
		location?: string;
		description: string;
		website: ResumeData["basics"]["website"];
	},
): string[] {
	const items = visibleItems(section);
	if (items.length === 0) return [];

	const blocks: string[] = [heading(section.title)];
	for (const item of items) {
		const entry = map(item as never);
		blocks.push(entryHeading(entry.title, entry.subtitle, entry.date));
		blocks.push(italicLine([entry.location]));
		blocks.push(htmlToMarkdown(entry.description), link(entry.website.label, entry.website.url));
	}
	return blocks.filter(Boolean);
}

/** Compact one-line entries: `- **Label** — detail: keywords`. */
function renderList(
	section: { hidden: boolean; title: string; items: { hidden: boolean }[] },
	map: (item: never) => {
		label: string;
		detail?: string;
		keywords?: string[];
		description?: string;
		website?: ResumeData["basics"]["website"];
	},
): string[] {
	const items = visibleItems(section);
	if (items.length === 0) return [];

	const lines: string[] = [];
	for (const item of items) {
		const entry = map(item as never);
		let line = `- **${entry.label}**`;
		if (entry.detail) line += ` — ${entry.detail}`;
		if (entry.keywords && entry.keywords.length > 0) line += `: ${entry.keywords.join(", ")}`;
		if (entry.website?.url) line += ` (${link(entry.website.label || entry.website.url, entry.website.url)})`;
		const description = htmlToMarkdown(entry.description ?? "");
		if (description) line += `\n\n  ${description.replace(/\n(?=.)/g, "\n  ")}`;
		lines.push(line);
	}
	return [heading(section.title), lines.join("\n")].filter(Boolean);
}

const sectionRenderers: Record<SectionType, (section: Sections[SectionType]) => string[]> = {
	experience: renderExperience as (s: Sections[SectionType]) => string[],
	education: renderEducation as (s: Sections[SectionType]) => string[],
	projects: renderProjects as (s: Sections[SectionType]) => string[],
	skills: (s) =>
		renderList(s as Sections["skills"], (item: Sections["skills"]["items"][number]) => ({
			label: item.name,
			detail: item.proficiency,
			keywords: item.keywords,
		})),
	languages: (s) =>
		renderList(s as Sections["languages"], (item: Sections["languages"]["items"][number]) => ({
			label: item.language,
			detail: item.fluency,
		})),
	interests: (s) =>
		renderList(s as Sections["interests"], (item: Sections["interests"]["items"][number]) => ({
			label: item.name,
			keywords: item.keywords,
		})),
	profiles: (s) =>
		renderList(s as Sections["profiles"], (item: Sections["profiles"]["items"][number]) => ({
			label: item.network,
			detail: item.username,
			website: item.website,
		})),
	references: (s) =>
		renderList(s as Sections["references"], (item: Sections["references"]["items"][number]) => ({
			label: item.name,
			detail: [item.position, item.phone].filter(Boolean).join(" · "),
			description: item.description,
			website: item.website,
		})),
	awards: (s) =>
		renderDatedEntries(s as Sections["awards"], (item: Sections["awards"]["items"][number]) => ({
			title: item.title,
			subtitle: item.awarder,
			date: item.date,
			description: item.description,
			website: item.website,
		})),
	certifications: (s) =>
		renderDatedEntries(s as Sections["certifications"], (item: Sections["certifications"]["items"][number]) => ({
			title: item.title,
			subtitle: item.issuer,
			date: item.date,
			description: item.description,
			website: item.website,
		})),
	publications: (s) =>
		renderDatedEntries(s as Sections["publications"], (item: Sections["publications"]["items"][number]) => ({
			title: item.title,
			subtitle: item.publisher,
			date: item.date,
			description: item.description,
			website: item.website,
		})),
	volunteer: (s) =>
		renderDatedEntries(s as Sections["volunteer"], (item: Sections["volunteer"]["items"][number]) => ({
			title: item.organization,
			date: item.period,
			location: item.location,
			description: item.description,
			website: item.website,
		})),
};

function renderBuiltInSection(type: SectionType, section: Sections[SectionType]): string[] {
	const items = printedEntries<Sections[SectionType]["items"][number]>(type, section.items);
	return sectionRenderers[type]?.({ ...section, items } as Sections[SectionType]) ?? [];
}

function renderCustomSection(section: CustomSection): string[] {
	const items = visibleItems(section);
	if (items.length === 0) return [];

	const sectionType = section.type as CustomSectionType;

	if (sectionType === "summary") {
		const blocks = [heading(section.title)];
		for (const item of items) if ("content" in item && item.content) blocks.push(htmlToMarkdown(item.content));
		return blocks.filter(Boolean);
	}

	if (sectionType === "cover-letter") {
		const blocks: string[] = [];
		for (const item of items) {
			if ("recipient" in item && item.recipient) blocks.push(htmlToMarkdown(item.recipient));
			if ("content" in item && item.content) blocks.push(htmlToMarkdown(item.content));
		}
		return blocks.filter(Boolean);
	}

	if (sectionType in sectionRenderers) {
		const synthetic = { title: section.title, hidden: false, columns: section.columns, items } as Sections[SectionType];
		return renderBuiltInSection(sectionType as SectionType, synthetic);
	}

	return [];
}

// --- Rich text (tiptap HTML) → Markdown ---

const ENTITIES: Record<string, string> = {
	"&amp;": "&",
	"&lt;": "<",
	"&gt;": ">",
	"&quot;": '"',
	"&#39;": "'",
};

// The bounds keep both patterns linear. The editor nests fewer marks than this.
const inlineTag = (slash: string) => `(?:<${slash}(?:strong|b|em|i|s|strike|del|u|span|mark|code|a)\\b[^<>]*>){1,12}`;
const EDGE_SPACE = String.raw`(?:\s|&nbsp;|<br\s*\/?>){1,12}`;
const SPACE_AFTER_OPENING_TAGS = new RegExp(`(${inlineTag("")})(${EDGE_SPACE})`, "gi");
const SPACE_BEFORE_CLOSING_TAGS = new RegExp(`(${EDGE_SPACE})(${inlineTag("/")})`, "gi");

/** Moves spaces and line breaks at the edge of a mark outside it: Markdown prints `**Led **` with its asterisks. */
const moveEdgeSpace = (html: string) =>
	html.replace(SPACE_AFTER_OPENING_TAGS, "$2$1").replace(SPACE_BEFORE_CLOSING_TAGS, "$2$1");

/** Wraps text in a Markdown mark, or leaves it as it is when there is nothing to mark. */
const wrapIn = (mark: string) => (_match: string, _tag: string, inner: string) =>
	inner.trim() ? `${mark}${inner}${mark}` : inner;

/**
 * shortcut: converts the supported formatting tags and flattens others; use a parser if full HTML fidelity is needed.
 */
export function htmlToMarkdown(html: string): string {
	if (!html) return "";
	assertRichTextComplexity(html);
	// Decoded last, and once: a "<" decoded inside a list item or link would be stripped as a tag further out.
	return convertHtml(moveEdgeSpace(html), { remaining: 2_000_000 }).replace(
		/&#39;|&quot;|&amp;|&lt;|&gt;/g,
		(entity) => ENTITIES[entity] ?? entity,
	);
}

/** Converts the tags and leaves the text's entities encoded, so it can run again on its own output. */
function convertHtml(html: string, budget: { remaining: number }): string {
	const charge = (text: string) => {
		budget.remaining -= text.length;
		if (text.length > 200_000 || budget.remaining < 0) throw new Error("Rich text is too complex to convert.");
		return text;
	};
	charge(html);

	// Convert innermost lists first so nested items retain their own numbering and indentation.
	const list = /<(ul|ol)\b([^<>]*)>((?:(?!<(?:ul|ol)\b).)*?)<\/\1>/gis;
	let content = html;
	while (/<(?:ul|ol)\b/i.test(content)) {
		charge(content);
		const next = content.replace(list, (_match, tag: string, attributes: string, inner: string) => {
			let index = Number(/\bstart=["']?(\d+)/i.exec(attributes)?.[1] ?? 1);
			const items = inner.replace(/<li\b[^<>]*>((?:(?!<li\b)[\s\S])*?)<\/li>/gi, (_item, body: string) => {
				const prefix = tag.toLowerCase() === "ol" ? `${index++}. ` : "- ";
				return charge(`${prefix}${convertHtml(body, budget).replace(/\n/g, `\n${" ".repeat(prefix.length)}`)}\n`);
			});
			return `\n${items}\n`;
		});
		if (next === content) break;
		content = charge(next);
	}
	// Each element pattern stops at the next opening of the same tag, so unclosed tags can't make it rescan the rest
	// of the text (quadratic time on crafted input).
	return charge(
		content
			.replace(/<a\b[^<>]*href="([^"<>]*)"[^<>]*>((?:(?!<a\b)[\s\S])*?)<\/a>/gi, (_m, url: string, inner: string) => {
				const href = markdownHref(url);
				return href ? `[${convertHtml(inner, budget)}](${href})` : convertHtml(inner, budget);
			})
			.replace(/<(strong|b)>((?:(?!<\1>)[\s\S])*?)<\/\1>/gi, wrapIn("**"))
			.replace(/<(em|i)>((?:(?!<\1>)[\s\S])*?)<\/\1>/gi, wrapIn("_"))
			.replace(/<(s|strike|del)\b[^<>]*>((?:(?!<\1\b)[\s\S])*?)<\/\1>/gi, wrapIn("~~"))
			.replace(/<u\b[^<>]*>((?:(?!<u\b)[\s\S])*?)<\/u>/gi, "<u>$1</u>")
			.replace(/<li\b[^<>]*>((?:(?!<li\b)[\s\S])*?)<\/li>/gi, (_m, inner) => `- ${convertHtml(inner, budget).trim()}\n`)
			.replace(/<br\s*\/?>/gi, "\n")
			.replace(/<\/(p|div|h[1-6]|ul|ol)>/gi, "\n\n")
			.replace(/<(?!\/?u>)[^<>]+>/g, "")
			.replace(/&nbsp;/g, " ")
			.replace(/(?<![ \t])[ \t]+\n/g, "\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim(),
	);
}
