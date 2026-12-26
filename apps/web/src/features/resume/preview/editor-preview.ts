import type { Rendered } from "../export/render";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { isEqual } from "es-toolkit";
import { createContext } from "react";
import { withSavedMetadata } from "@reactive-resume/schema/resume/data";
import { renderEditorPreview } from "../export/pdf-document";
import { getAccountGeneration } from "@/libs/auth/account-scope";
import { getFontMirrorUrl } from "@/libs/font-source";

// A standalone preview (e.g. a review link) has no other view to share its render with.
export const PreviewRenderer = createContext(renderEditorPreview);

type Preview = {
	data: ResumeData;
	header: boolean;
	pending: Promise<Rendered>;
	resumeId: string | undefined;
	generation: number;
	fontMirror: string | undefined;
};

// A card can catch the PDF on the way back from the editor. Never keep the draft
// or its bytes alive for that purpose. A collected preview is an ordinary miss.
let latest: WeakRef<Preview> | undefined;

export function thumbnailPreview(resumeId: string, saved: ResumeData) {
	const preview = latest?.deref();
	if (
		!preview ||
		preview.resumeId !== resumeId ||
		preview.header ||
		preview.generation !== getAccountGeneration() ||
		preview.fontMirror !== getFontMirrorUrl() ||
		!isEqual(withSavedMetadata(preview.data), withSavedMetadata(saved))
	)
		return;
	return preview.pending.then(({ blob }) => blob);
}

/**
 * One immutable draft per mounted editor. Reuse the in-flight or finished PDF when returning
 * to Page or switching to Share. Avoid keeping a PDF for every draft still in undo history.
 * Exports and print always run their own render with file-level repairs enabled.
 */
export function createPreviewRenderer(render = renderEditorPreview, resumeId?: string) {
	const generation = getAccountGeneration();
	let previous: Preview | undefined;
	return (data: ResumeData, header: boolean) => {
		if (previous?.data === data && previous.header === header) return previous.pending;
		const pending = render(data, header).catch((error) => {
			if (previous?.pending === pending) previous = undefined;
			if (latest?.deref()?.pending === pending) latest = undefined;
			throw error;
		});
		previous = { data, header, pending, resumeId, generation, fontMirror: getFontMirrorUrl() };
		if (resumeId && typeof WeakRef !== "undefined") latest = new WeakRef(previous);
		return pending;
	};
}
