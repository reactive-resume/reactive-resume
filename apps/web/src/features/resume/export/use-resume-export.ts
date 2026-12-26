import type { ResumeExportTarget } from "@reactive-resume/resume/export-sections";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { t } from "@lingui/core/macro";
import { useState } from "react";
import { getResumeExportData } from "@reactive-resume/resume/export-sections";
import { buildMarkdown } from "@reactive-resume/resume/markdown";
import { toast } from "@reactive-resume/ui/components/toast";
import {
	downloadWithAnchor,
	getDefaultFileName,
	getExportFileName,
	sanitizeFileName,
} from "@reactive-resume/utils/file";
import { createResumePdfBlob } from "./pdf-document";
import { getLostCharactersMessage, getReadableErrorMessage } from "@/libs/error-message";

// DOCX and ODT are large and only some exports need them; they load when one starts.
const loadDocx = () => import("@reactive-resume/docx");
const loadOdt = () => import("@reactive-resume/odt");

/** Load just the chosen writer. A failed speculative request can still be retried on download. */
export const preloadDocumentExport = (format: string) => {
	if (format === "docx") void loadDocx().catch(() => {});
	if (format === "odt") void loadOdt().catch(() => {});
	if (format === "docx" || format === "odt" || format === "md") {
		void import("@reactive-resume/pdf/section-title").catch(() => {});
	}
};

type ExportableResume = {
	name: string;
	slug: string;
	data: ResumeData;
};

type ExportOptions = {
	includeCoverLetterHeader?: boolean;
};

export type ExportFormat = "pdf" | "docx" | "odt" | "md" | "json";

export { getDefaultFileName, getExportFileName, sanitizeFileName };

// The file still downloads, with "?" for each character no font can draw.
const warnLostCharacters = (characters: string[]) =>
	toast.add({ type: "warning", id: "pdf-lost-characters", description: getLostCharactersMessage(characters) });

/** Builds one export file. It throws when the file can't be made, so each caller decides how to say so. */
export async function createExportFile(
	resume: ExportableResume,
	format: ExportFormat,
	target: ResumeExportTarget = "resume",
	options?: ExportOptions,
): Promise<Blob> {
	if (format === "json") {
		return new Blob([JSON.stringify(resume.data, null, 2)], { type: "application/json" });
	}

	const data = getResumeExportData(resume.data, target);
	if (format === "pdf") {
		return createResumePdfBlob(data, target === "cover-letter" ? options : undefined, {
			onLostCharacters: warnLostCharacters,
		});
	}

	// Section titles are stored empty by default; DOCX, ODT and Markdown use the PDF's localized headings.
	const { getResumeSectionTitle } = await import("@reactive-resume/pdf/section-title");
	const resolveTitle = (sectionId: string) => getResumeSectionTitle(data, sectionId);
	const renderOptions = target === "cover-letter" ? options : undefined;
	if (format === "md") return new Blob([buildMarkdown(data, resolveTitle, renderOptions)], { type: "text/markdown" });
	if (format === "odt") return (await loadOdt()).buildOdt(data, resolveTitle, renderOptions);
	return (await loadDocx()).buildDocx(data, resolveTitle, renderOptions);
}

/** Prints a PDF blob through a hidden iframe; if the browser blocks that, opens it in a new tab instead. */
function printPdf(blob: Blob) {
	const url = URL.createObjectURL(blob);
	// ponytail: print the generated PDF via a hidden iframe (reliable in Chromium). If the browser
	// blocks iframe printing, fall back to opening the PDF in a new tab so the user can print manually.
	const iframe = document.createElement("iframe");
	iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
	iframe.src = url;
	iframe.onload = () => {
		try {
			iframe.contentWindow?.focus();
			iframe.contentWindow?.print();
		} catch {
			window.open(url, "_blank", "noopener");
		}
		setTimeout(() => {
			iframe.remove();
			URL.revokeObjectURL(url);
		}, 60_000);
	};
	document.body.appendChild(iframe);
}

/** One-click exports that report their own progress and failures in toasts (the bar, ⌘P). */
export function useResumeExport(readResume: () => ExportableResume | undefined) {
	const [isExporting, setIsExporting] = useState(false);

	const onDownloadPDF = async () => {
		const resume = readResume();
		if (!resume) return;
		const toastId = toast.add({
			type: "loading",
			description: t`Generating PDF…`,
		});
		setIsExporting(true);
		try {
			const blob = await createExportFile(resume, "pdf");
			downloadWithAnchor(blob, `${getExportFileName(resume)}.pdf`);
		} catch (error) {
			toast.add({
				type: "error",
				description: getReadableErrorMessage(error, t`Couldn't generate the PDF. Try again.`),
			});
		}
		setIsExporting(false);
		toast.close(toastId);
	};

	const onPrint = async () => {
		const resume = readResume();
		if (!resume) return;
		const toastId = toast.add({ type: "loading", description: t`Preparing resume for printing…` });
		setIsExporting(true);
		try {
			printPdf(await createResumePdfBlob(resume.data, undefined, { onLostCharacters: warnLostCharacters }));
		} catch (error) {
			toast.add({
				type: "error",
				description: getReadableErrorMessage(error, t`Couldn't prepare the resume for printing. Try again.`),
			});
		}
		setIsExporting(false);
		toast.close(toastId);
	};

	return { onDownloadPDF, onPrint, isExporting };
}
