import type { RouterOutput } from "@/api/client";
import { Directory, File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { getResumeSectionTitle } from "@reactive-resume/pdf/section-title";
import { composeCoverLetter, createCoverLetterResumeData } from "@reactive-resume/resume/cover-letter";
import { getResumeExportData } from "@reactive-resume/resume/export-sections";
import { buildMarkdown } from "@reactive-resume/resume/markdown";
import { sanitizeFileName } from "@reactive-resume/utils/file";
import { generateId, fnv1a } from "@reactive-resume/utils/string";
import { letterBackup } from "./export-model";
import { dataClient as client } from "@/data/client";
import { createFileIn } from "@/data/save-file";
import { letterWords } from "@/render/letter-words";
import { pageRenderer } from "@/render/page-renderer";

export type ExportFormat = "pdf" | "docx" | "md" | "json" | "odt";
type Resume = RouterOutput["resume"]["getById"];
type Letter = RouterOutput["coverLetters"]["getById"];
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
			revision:
				"revision" in document
					? document.revision
					: `${document.updatedAt.toISOString()}:${fnv1a(JSON.stringify(document.data))}`,
			...("data" in document ? { data: document.data } : {}),
		});
		if (result.stale) throw new Error("The page is out of date. Try again.");
		new File(result.pdfFile).copy(file);
	} else if (format === "json") {
		file.write(JSON.stringify("data" in document ? document.data : letterBackup(document), null, 2));
	} else if (format === "md") {
		if ("content" in document) {
			// The server resolves a linked letter's sender live on every read; take that read so the export
			// matches the PDF, falling back to the draft when it can't be made.
			const letter = await client.coverLetters.getById({ id: document.id }).catch(() => document);
			const words = await letterWords(letter.style.metadata.page.locale);
			const data = createCoverLetterResumeData({ ...letter, ...composeCoverLetter(letter, words) });
			file.write(
				buildMarkdown(data, (section) => getResumeSectionTitle(data, section), {
					includeCoverLetterHeader: true,
				}),
			);
		} else {
			const data = getResumeExportData(document.data, "resume");
			file.write(buildMarkdown(data, (section) => getResumeSectionTitle(data, section)));
		}
	} else throw new Error("Connect to make this format.");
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
			file.copy(destination);
		}
	} else {
		for (const file of files) await shareAsync(file.uri, file.type ? { mimeType: file.type } : {});
	}
}
