import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDebounceValue } from "usehooks-ts";
import { renderResumeWebPage, webPageImageUrl } from "@reactive-resume/pdf/web-page";
import { renderWebPageDocument, webPageMessages } from "@reactive-resume/pdf/web-page-document";
import { removeContactDetails } from "@reactive-resume/resume/contact-details";
import { Spinner } from "@reactive-resume/ui/components/spinner";
import { useSharePreviewStore } from "./privacy-preview";
import { useCurrentBuilderResumeSelector, useResumeData } from "@/features/resume/builder/draft";
import { getFontMirrorUrl } from "@/libs/font-source";
// The page's own text, declared for translators.
import "./web-page-text";

async function renderPreview(data: ResumeData, hideContactDetails: boolean) {
	const visible = hideContactDetails ? structuredClone(data) : data;
	if (hideContactDetails) removeContactDetails(visible);
	const page = await renderResumeWebPage({
		data: visible,
		imageUrl: webPageImageUrl(window.location.origin),
		fontMirrorUrl: getFontMirrorUrl(),
	});
	const html = renderWebPageDocument({
		page,
		messages: webPageMessages(visible.metadata.page.locale),
		creditUrl: visible.metadata.web?.showCredit === false ? undefined : window.location.origin,
		css: visible.metadata.web?.css,
	});
	// The frame supplies the address bar. Keep the visitor's controls out of the preview.
	const color = getComputedStyle(document.documentElement).getPropertyValue("--warn-mark");
	return html.replace(
		"</head><body>",
		`<style>.rr-bar{display:none!important}#contacts:target~.rr [data-contact-detail]{outline:1px dashed ${color};outline-offset:3px}</style></head><body><span hidden id="contacts"></span>`,
	);
}

/** A fragment toggles the outline without rebuilding the sheet, reloading fonts or running frame scripts. */
function useContactHighlight(html: string | undefined) {
	const ref = useRef<HTMLIFrameElement>(null);
	useLayoutEffect(() => {
		const frame = ref.current;
		if (!frame || !html) return;
		let unsubscribe: (() => void) | undefined;
		const highlight = (show: boolean) => {
			frame.contentWindow?.location.replace(show ? "about:srcdoc#contacts" : "about:srcdoc#preview");
		};
		const ready = () => {
			if (useSharePreviewStore.getState().contactDetails) highlight(true);
			unsubscribe = useSharePreviewStore.subscribe(({ contactDetails }, previous) => {
				if (contactDetails !== previous.contactDetails) highlight(contactDetails);
			});
		};
		// A fragment change can itself fire load. Subscribe once per new document.
		frame.addEventListener("load", ready, { once: true });
		return () => {
			frame.removeEventListener("load", ready);
			unsubscribe?.();
		};
	}, [html]);
	return ref;
}

/** Only published resumes display a preview. Private drafts never load the web renderer. */
export function PublicPreview({ title, scale }: { title: string; scale: number }) {
	const [data] = useDebounceValue(useResumeData(), 200);
	const hideContactDetails = useCurrentBuilderResumeSelector((resume) => resume.hideContactDetails ?? false);
	const [result, setResult] = useState<{ html: string; hideContactDetails: boolean }>();
	const html = result?.hideContactDetails === hideContactDetails ? result.html : undefined;
	const ref = useContactHighlight(html);

	useEffect(() => {
		if (!data) return;
		let current = true;
		void renderPreview(data, hideContactDetails)
			.then((html) => {
				if (current) setResult({ html, hideContactDetails });
			})
			.catch(() => undefined);
		return () => {
			current = false;
		};
	}, [data, hideContactDetails]);

	if (!html)
		return (
			<div className="grid size-full place-items-center">
				<Spinner className="size-6" />
			</div>
		);
	return (
		<iframe
			ref={ref}
			title={title}
			srcDoc={html}
			sandbox="allow-popups allow-popups-to-escape-sandbox"
			className="origin-top-left border-0 rtl:origin-top-right"
			style={{ width: `${100 / scale}%`, height: `${100 / scale}%`, transform: `scale(${scale})` }}
		/>
	);
}
