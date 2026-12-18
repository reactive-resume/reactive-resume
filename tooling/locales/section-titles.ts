import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { formatter } from "@lingui/format-po";

const titles = [
	"Summary",
	"Profiles",
	"Experience",
	"Education",
	"Projects",
	"Skills",
	"Languages",
	"Interests",
	"Awards",
	"Certifications",
	"Publications",
	"Volunteer",
	"References",
	"Cover Letter",
];

/** Only default resume headings are needed by the PDF renderer, not the entire application catalog. */
export const generateSectionTitleCatalog = (catalogDirectory: string) => generateCatalog(catalogDirectory, titles);

/** "Present" as printed in resume dates, per locale; untranslated locales carry the English source. */
/** "Expected", printed before an end date still to come (a degree in progress). */
export async function generateExpectedLabels(catalogDirectory: string) {
	const catalog = await generateCatalog(catalogDirectory, ["Expected"]);
	return Object.fromEntries(Object.entries(catalog).map(([locale, messages]) => [locale, messages.Expected]));
}

export async function generatePresentLabels(catalogDirectory: string) {
	const catalog = await generateCatalog(catalogDirectory, ["Present"]);
	return Object.fromEntries(Object.entries(catalog).map(([locale, messages]) => [locale, messages.Present]));
}

/**
 * Server-side text per locale (the web page's interface, account emails), declared for extraction in apps/web
 * (`web-page-text.ts`, `email-text.ts`).
 */
export const generateMessageCatalog = (catalogDirectory: string, messages: readonly string[], context?: string) =>
	generateCatalog(catalogDirectory, messages, context);

const parsedCatalogs = new Map<string, ReturnType<typeof parseCatalogs>>();

/** `pnpm pdf:translations` reads several message sets from the same catalogs, so each file is parsed once. */
function readCatalogs(catalogDirectory: string) {
	const catalogs = parsedCatalogs.get(catalogDirectory) ?? parseCatalogs(catalogDirectory);
	parsedCatalogs.set(catalogDirectory, catalogs);
	return catalogs;
}

async function parseCatalogs(catalogDirectory: string) {
	const filenames = (await readdir(catalogDirectory)).filter((file) => file.endsWith(".po")).sort();
	return Promise.all(
		filenames.map(async (filename) => {
			const locale = filename.slice(0, -3);
			const catalog = await formatter().parse(await readFile(join(catalogDirectory, filename), "utf8"), {
				locale,
				sourceLocale: "en-US",
				filename,
			});
			return { locale, messages: Object.values(catalog).filter((message) => !message.obsolete) };
		}),
	);
}

/** Messages with a Lingui context (`msgctxt`) match only when the same context is asked for. */
async function generateCatalog(catalogDirectory: string, titles: readonly string[], context?: string) {
	const result: Record<string, Record<string, string>> = {};
	for (const { locale, messages } of await readCatalogs(catalogDirectory)) {
		result[locale] = Object.fromEntries(
			titles.map((title) => {
				const message = messages.find(
					(message) => message.message === title && (message.context ?? undefined) === context,
				);
				if (locale === "en-US" && !message)
					throw new Error(`Missing source message: ${title}${context ? ` (${context})` : ""}`);
				return [title, message?.translation?.trim() ? message.translation : title];
			}),
		);
	}
	return result;
}
