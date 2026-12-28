import type { DocumentRef } from "./lifecycle";
import type { Directory } from "expo-file-system";
import { t } from "@lingui/core/macro";
import { File } from "expo-file-system";
import { sanitizeFileName } from "@reactive-resume/utils/file";
import { dataClient } from "./client";
import { isFake } from "./fixtures";
import { activeDataScope, assertDataScope } from "./scope";
import { rest, type RouterOutput } from "@/api/client";
import { getSession } from "@/auth/session";
import { letterExportQuery, letterExportWords } from "@/render/letter-words";
import { pageRenderer } from "@/render/page-renderer";
export type DownloadFormat = "pdf" | "docx" | "json";

type SavedDocument = RouterOutput["resume"]["getById"] | RouterOutput["coverLetters"]["getById"];

/** Use the same authenticated export routes for individual files and library batches. */
export async function savedExportBytes(
	document: SavedDocument,
	format: "docx" | "odt" | "json",
	scope: string,
	signal: AbortSignal,
) {
	if (isFake() || getSession().status !== "signed-in") throw new Error("Export requires a signed-in account.");
	let query = "";
	if ("content" in document && format !== "json") {
		query = `?${letterExportQuery(await letterExportWords(document.style.metadata.page.locale))}`;
	}
	assertDataScope(scope);
	signal.throwIfAborted();
	const resource = "content" in document ? "cover-letters" : "resumes";
	const response = await rest(
		`/${resource}/${encodeURIComponent(document.id)}/exports/${format}${query}`,
		{ signal },
		scope,
	);
	if (!response.ok) throw new Error(t`Couldn't generate this file. Previously saved files are kept.`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	assertDataScope(scope);
	signal.throwIfAborted();
	// Older self-hosted installations may return their HTML shell with HTTP 200 for an unknown route.
	if (format !== "json" && (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 3 || bytes[3] !== 4))
		throw new Error("Invalid office document.");
	return bytes;
}
/** Saving to a chosen directory is distinct from merely opening the share sheet. */
export async function downloadDocuments(
	documents: readonly DocumentRef[],
	format: DownloadFormat,
	directory: Directory,
	signal: AbortSignal,
) {
	const scope = activeDataScope();
	const saved: string[] = [];
	for (const ref of documents) {
		assertDataScope(scope);
		signal.throwIfAborted();
		const document =
			ref.type === "resume"
				? await dataClient.resume.getById({ id: ref.id }, { signal, context: { scope } })
				: await dataClient.coverLetters.getById({ id: ref.id }, { signal, context: { scope } });
		assertDataScope(scope);
		const name = sanitizeFileName(document.name).slice(0, 80) || "document";
		const file = new File(directory, `${name}-${saved.length + 1}.${format}`);
		if (format === "pdf") {
			const result = await pageRenderer.render({
				kind: ref.type,
				output: "pdf",
				...("data" in document ? { data: document.data } : { letter: document }),
				id: ref.id,
				revision: "revision" in document ? document.revision : document.updatedAt.toISOString(),
			});
			assertDataScope(scope);
			signal.throwIfAborted();
			if (result.stale) throw new Error(t`Current PDF unavailable. Previously saved files are kept.`);
			await new File(result.pdfFile).copy(file);
		} else if (isFake()) {
			if (format !== "json") throw new Error(t`Word export needs a real server.`);
			await file.write(JSON.stringify(document));
		} else {
			await file.write(await savedExportBytes(document, format, scope, signal));
		}
		saved.push(file.uri);
	}
	return saved;
}
