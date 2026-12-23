import { useContext, useEffect } from "react";
import { useDebounceValue } from "usehooks-ts";
import { useResumeData } from "@/features/resume/builder/draft";
import { useEditorStore } from "@/features/resume/editor/store";
import { PreviewRenderer } from "@/features/resume/preview/editor-preview";

/** Share shows the web version. Its status line still reports the PDF length, even on a phone without the canvas. */
export function SharePageCount() {
	const [data] = useDebounceValue(useResumeData(), 200);
	const render = useContext(PreviewRenderer);
	useEffect(() => {
		if (!data) return;
		let current = true;
		void render(data, false)
			.then(({ blob: file, pageMap }) => {
				const editor = useEditorStore.getState();
				if (current && pageMap && editor.rendered.file !== file)
					editor.setRendered({ pageCount: pageMap.pages.length, pageMap, file });
			})
			.catch(() => undefined);
		return () => {
			current = false;
		};
	}, [data, render]);
	return null;
}
