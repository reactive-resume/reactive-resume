import type { RouterOutput } from "@/api/client";
import { Directory, File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { getResumeSectionTitle } from "@reactive-resume/pdf/section-title";
import { composeCoverLetter, createCoverLetterResumeData } from "@reactive-resume/resume/cover-letter";
import { getResumeExportData } from "@reactive-resume/resume/export-sections";
import { buildMarkdown } from "@reactive-resume/resume/markdown";
import { sanitizeFileName } from "@reactive-resume/utils/file";
import { generateId } from "@reactive-resume/utils/string";
import { letterBackup } from "./export-model";
import { getAccountScope } from "@/auth/session";
import { dataClient as client } from "@/data/client";
import { savedExportBytes } from "@/data/download";
import { createFileIn } from "@/data/save-file";
import { activeDataScope, assertDataScope } from "@/data/scope";
import { letterWords } from "@/render/letter-words";
import { pageRenderer } from "@/render/page-renderer";

export type ExportFormat = "pdf" | "docx" | "md" | "json" | "odt";
type Resume = RouterOutput["resume"]["getById"];
type Letter = RouterOutput["coverLetters"]["getById"];

/**
 * The saved letter's linked sender and design, on top of this device's letter. The server resolves a linked
 * sender and design from the source resume on every read, so the saved copy carries what the page shows. The
 * letter's own text stays the draft's: a draft with unsaved edits is the letter the user is writing.
 *
 * The saved copy only wins where the draft agrees: a draft that owns its sender keeps it, and a draft that
 * points at another resume is not the letter the server resolved.
 */
function withLinkedStyle(draft: Letter, saved: Letter): Letter {
	const sameResume = saved.sourceResumeId === draft.sourceResumeId;
	const senderLinked = draft.senderLinked && saved.senderLinked && sameResume;
	const designLinked = draft.designLinked && saved.designLinked && sameResume;
	if (!senderLinked && !designLinked) return draft;
	return {
		...draft,
		style: {
			...draft.style,
			...(senderLinked ? { basics: saved.style.basics, picture: saved.style.picture } : {}),
			...(designLinked
				? {
						metadata: {
							...saved.style.metadata,
							// Language belongs to the letter, not to its design.
							page: { ...saved.style.metadata.page, locale: draft.style.metadata.page.locale },
						},
					}
				: {}),
		},
	};
}
async function resolveLetter(document: Letter) {
	const scope = getAccountScope();
	// The server resolves a linked letter's sender live on every read; take that read so the export
	// matches the PDF, falling back to the draft when it can't be made. Only the linked parts of that
	// read are taken: the letter's own text is this device's, edits the user has not saved included.
	// A read that never answers must not hold the export, so it is bounded by a deadline; the deadline
	// cancels the read itself, so repeated exports leave nothing pending.
	const savedReadTimeout = 10_000;
	const savedReadAbort = new AbortController();
	let savedReadTimer: ReturnType<typeof setTimeout> | undefined;
	const saved = await Promise.race([
		client.coverLetters.getById({ id: document.id }, { signal: savedReadAbort.signal }).catch(() => null),
		new Promise<null>((resolve) => {
			savedReadTimer = setTimeout(() => {
				savedReadAbort.abort();
				resolve(null);
			}, savedReadTimeout);
		}),
	]).finally(() => clearTimeout(savedReadTimer));
	if (scope !== getAccountScope()) throw new Error("The account changed. Try again.");
	return saved ? withLinkedStyle(document, saved) : document;
}

export async function prepareExport(
	document: Resume | Letter,
	kind: "resume" | "letter",
	format: ExportFormat,
	name: string,
) {
	const directory = new Directory(Paths.cache, "document-exports", generateId());
	directory.create({ intermediates: true });
	const file = new File(directory, `${sanitizeFileName(name).slice(0, 120) || "Document"}.${format}`);
	if (format === "pdf") {
		const result = await pageRenderer.render({
			kind,
			id: document.id,
			output: "pdf",
			revision: "revision" in document ? document.revision : document.updatedAt.toISOString(),
			...("data" in document
				? { data: document.data }
				: {
						letter: document.senderLinked || document.designLinked ? await resolveLetter(document) : document,
					}),
		});
		if (result.stale) throw new Error("The page is out of date. Try again.");
		await new File(result.pdfFile).copy(file);
	} else if (format === "json") {
		await file.write(JSON.stringify("data" in document ? document.data : letterBackup(document), null, 2));
	} else if (format === "md") {
		if ("content" in document) {
			const letter = await resolveLetter(document);
			const words = await letterWords(letter.style.metadata.page.locale);
			const data = createCoverLetterResumeData({ ...letter, ...composeCoverLetter(letter, words) });
			await file.write(
				buildMarkdown(data, (section) => getResumeSectionTitle(data, section), {
					includeCoverLetterHeader: true,
				}),
			);
		} else {
			const data = getResumeExportData(document.data, "resume");
			await file.write(buildMarkdown(data, (section) => getResumeSectionTitle(data, section)));
		}
	} else {
		const scope = activeDataScope();
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 60_000);
		try {
			const bytes = await savedExportBytes(document, format, scope, controller.signal);
			await file.write(bytes);
			assertDataScope(scope);
		} finally {
			clearTimeout(timer);
		}
	}
	return file;
}
export function deliverExport(file: File, save: boolean) {
	return deliverExports([file], save);
}
export async function deliverExports(files: File[], save: boolean) {
	if (save) {
		const directory = await Directory.pickDirectoryAsync();
		for (const file of files) {
			const destination = createFileIn(directory, file.name, file.type || null);
			await file.copy(destination, { overwrite: true });
		}
	} else {
		for (const file of files) await shareAsync(file.uri, file.type ? { mimeType: file.type } : {});
	}
}
