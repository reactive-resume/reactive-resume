import type { ResumePreviewProps } from "./preview.shared";
import type { PageMap } from "@reactive-resume/pdf/page-map";
import type { Template } from "@reactive-resume/schema/templates";
import type { MotionStyle } from "motion/react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { AnimatePresence, motion as m, useReducedMotion } from "motion/react";
import { memo, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Button } from "@reactive-resume/ui/components/button";
import { Icon } from "@reactive-resume/ui/components/icon";
import { toast } from "@reactive-resume/ui/components/toast";
import { isRTL } from "@reactive-resume/utils/locale";
import { cn } from "@reactive-resume/utils/style";
import { usePreviewPausedStore } from "../builder/draft";
import { PreviewRenderer } from "./editor-preview";
import { PdfCanvasDocument, PdfCanvasPage } from "./pdf-canvas";
import { preparePdfReader } from "./pdfjs";
import { ResumePreviewLoader } from "./preview.shared";
import { getResumePreviewGapValue, getResumePreviewPageCount } from "./preview.shared.utils";
import { ResumeReflow } from "./resume-reflow";
import { getLostCharactersMessage, getReadableErrorMessage } from "@/libs/error-message";
import { isEditableElementFocused } from "@/libs/input-modality";
import { EASE } from "@/libs/motion";

export { preparePdfReader };

type PreviewPdf = {
	file: Blob;
	id: number;
	pageMap: PageMap | undefined;
	numPages: number;
	phase: "active" | "exiting" | "staged";
	template: Template;
	/** Set when this layer replaced another, or was replaced: whether the two had the same layout. */
	swap?: "fade" | "instant";
};

/**
 * Whether two renders lay the page out the same: the same pages, and every block at the same place and size. Only
 * then is a cross-fade between them a change of wording; otherwise it would show two layouts at once for a moment
 * (DESIGN.md: document reflow is never animated).
 */
const sameLayout = (a: PageMap | undefined, b: PageMap | undefined) => {
	if (!a || !b || a.pages.length !== b.pages.length || a.nodes.length !== b.nodes.length) return false;
	return a.nodes.every((node, index) => {
		const other = b.nodes[index];
		return (
			!!other &&
			node.key === other.key &&
			node.page === other.page &&
			Math.round(node.x) === Math.round(other.x) &&
			Math.round(node.y) === Math.round(other.y) &&
			Math.round(node.width) === Math.round(other.width) &&
			Math.round(node.height) === Math.round(other.height)
		);
	});
};

const UPDATE_DEBOUNCE_MS = 100;
// While a field has focus the page waits for a pause in typing, so rendering (about 230 ms for two pages,
// on the main thread) doesn't compete with keystrokes.
const TYPING_DEBOUNCE_MS = 250;
// Incoming layer fades in over the old one; the old layer holds at full opacity until the incoming one is opaque,
// then drops out. Fading both at once dips the page towards the background mid-swap.
const INCOMING_TRANSITION = { duration: 0.15, ease: EASE };
const EXITING_TRANSITION = { duration: 0.1, delay: 0.18 };
// Motion animates in JS, so the CSS reduced-motion rule doesn't reach it: with reduced motion a new render replaces
// the old one at once, and no half-faded page is ever on screen.
const INSTANT_TRANSITION = { duration: 0 };

const createPreviewPdf = (file: Blob, id: number, template: Template, pageMap: PageMap | undefined): PreviewPdf => ({
	file,
	id,
	pageMap,
	numPages: 0,
	// Every render, the first one included, paints hidden and fades in once the visible pages and remaining placeholders are ready.
	phase: "staged",
	template,
});

const addPreviewLayer = (layers: PreviewPdf[], nextPdf: PreviewPdf) => {
	const activeLayers = layers.filter((layer) => layer.phase === "active");
	return activeLayers.length === 0 ? [nextPdf] : [...activeLayers, nextPdf];
};

const getActivePreviewLayer = (layers: PreviewPdf[]) => layers.find((layer) => layer.phase === "active") ?? null;

const promotePreviewLayer = (layers: PreviewPdf[], layerId: number, numPages: number) => {
	const incoming = layers.find((layer) => layer.id === layerId);
	if (incoming?.phase !== "staged") return layers;
	const outgoing = getActivePreviewLayer(layers);
	// The first render has nothing to cross-fade from; it fades in as before.
	const swap: PreviewPdf["swap"] = !outgoing || sameLayout(outgoing.pageMap, incoming.pageMap) ? "fade" : "instant";

	return layers.map((layer) => {
		if (layer.id === layerId) return { ...layer, phase: "active" as const, swap, numPages };
		if (layer.phase === "active") return { ...layer, phase: "exiting" as const, swap };

		return layer;
	});
};

const removePreviewLayer = (layers: PreviewPdf[], layerId: number) => layers.filter((layer) => layer.id !== layerId);

type PreviewPagesProps = {
	layer: PreviewPdf;
	locale: string;
	pageLayout: "horizontal" | "vertical";
	pageScale: number;
	pageClassName: string | undefined;
	showPageNumbers: boolean;
	renderPageCaption: ResumePreviewProps["renderPageCaption"];
	renderPageOverlay: ResumePreviewProps["renderPageOverlay"];
	onReady: (id: number, page: number, totalPages: number) => void;
};

// The outgoing and incoming PDF can be mounted together. While one loads, leave its sibling's
// page tree alone. The PDF already knows its page count, so publish it once, when promoting the layer.
const PreviewPages = memo(function PreviewPages({
	layer,
	locale,
	pageLayout,
	pageScale,
	pageClassName,
	showPageNumbers,
	renderPageCaption,
	renderPageOverlay,
	onReady,
}: PreviewPagesProps) {
	return (
		<PdfCanvasDocument file={layer.file}>
			{(document, totalPages) => (
				<div
					dir={isRTL(locale) ? "rtl" : "ltr"}
					className={cn(
						"flex justify-start gap-(--resume-preview-page-gap)",
						pageLayout === "horizontal" ? "flex-row items-start" : "flex-col items-center",
					)}
				>
					{Array.from({ length: totalPages }, (_, pageIndex) => {
						const pageNumber = pageIndex + 1;
						return (
							<PdfCanvasPage
								key={pageNumber}
								document={document}
								pageSize={layer.pageMap?.pages[pageIndex]}
								pageNumber={pageNumber}
								pageScale={pageScale}
								totalPages={totalPages}
								className={pageClassName}
								showPageNumbers={showPageNumbers}
								caption={renderPageCaption?.({ pageNumber, totalPages })}
								renderOverlay={(nearViewport) =>
									layer.phase === "active"
										? renderPageOverlay?.({ pageIndex, pageMap: layer.pageMap, document, pageScale, nearViewport })
										: undefined
								}
								onReady={() => onReady(layer.id, pageNumber, totalPages)}
							/>
						);
					})}
				</div>
			)}
		</PdfCanvasDocument>
	);
});

export function ResumePreviewClient({
	className,
	data,
	pageGap = 16,
	pageLayout = "horizontal",
	pageScale = 1,
	pageClassName,
	showPageNumbers = false,
	renderPageCaption,
	renderPageOverlay,
	onRender,
	includeCoverLetterHeader = false,
	contentLabel,
}: ResumePreviewProps) {
	const resumeData = data;
	const render = useContext(PreviewRenderer);
	const paused = usePreviewPausedStore((state) => state.paused);
	const reducedMotion = useReducedMotion();

	const [previewLayers, setPreviewLayers] = useState<PreviewPdf[]>([]);
	// Why the first render failed: with nothing to keep on screen, the page says so in place of its loader.
	const [failure, setFailure] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	// Characters the shown preview draws as "?" because no font in the resume has them.
	const [lostCharacters, setLostCharacters] = useState<string[] | null>(null);

	const pdfIdRef = useRef(0);
	const rendering = useRef(false);
	const waiting = useRef<(() => Promise<void>) | null>(null);
	const lastPreview = useRef<Blob | null>(null);
	// Readiness changes per page. Commit the layer once instead of rendering the whole preview for each page.
	const staged = useRef<{ id: number; ready: Set<number> } | null>(null);

	const pageReady = useCallback((id: number, page: number, totalPages: number) => {
		const progress = staged.current;
		if (progress?.id !== id) return;
		progress.ready.add(page);
		if (progress.ready.size !== totalPages) return;
		staged.current = null;
		setPreviewLayers((current) => promotePreviewLayer(current, id, totalPages));
	}, []);

	useEffect(() => {
		if (!resumeData) return;
		// Mobile hides the preview behind the Edit/Design overlay; skip re-rendering and keep the last PDF shown.
		if (paused) return;

		let cancelled = false;
		const initial = !lastPreview.current && !rendering.current;
		const delay = initial ? 0 : isEditableElementFocused() ? TYPING_DEBOUNCE_MS : UPDATE_DEBOUNCE_MS;

		const generatePdfPreview = async () => {
			rendering.current = true;
			try {
				const [{ blob, pageMap, lostCharacters }] = await Promise.all([
					render(resumeData, includeCoverLetterHeader),
					preparePdfReader(),
				]);

				if (!cancelled && lastPreview.current !== blob) {
					const nextPdf = createPreviewPdf(blob, pdfIdRef.current++, resumeData.metadata.template, pageMap);

					staged.current = { id: nextPdf.id, ready: new Set() };
					lastPreview.current = blob;
					setFailure(null);
					setLostCharacters(lostCharacters ?? null);
					setPreviewLayers((current) => addPreviewLayer(current, nextPdf));
				}
			} catch (error) {
				if (cancelled) return;
				// Name the cause the user can fix (a font that didn't load); keep other engine errors generic.
				const textLoss =
					error instanceof Error && (error.cause === "pdf-text-loss" || error.cause === "pdf-font-mirror");
				if (!lastPreview.current) {
					setFailure(textLoss ? getReadableErrorMessage(error, "") : t`Couldn't show the preview.`);
					return;
				}
				const fallback = t`Couldn't update the preview. The last working version is still shown. Edit anything to try again.`;
				toast.add({
					type: "error",
					description: textLoss ? getReadableErrorMessage(error, fallback) : fallback,
					id: "resume-preview-render-error",
				});
			} finally {
				rendering.current = false;
				const next = waiting.current;
				waiting.current = null;
				void next?.();
			}
		};

		const timeoutId = window.setTimeout(() => {
			// The worker may still be downloading or drawing a long document. Only clone and
			// send the latest draft once it can start, never the intervening keystrokes.
			if (rendering.current) waiting.current = generatePdfPreview;
			else void generatePdfPreview();
		}, delay);

		return () => {
			cancelled = true;
			window.clearTimeout(timeoutId);
			if (waiting.current === generatePdfPreview) waiting.current = null;
		};
	}, [paused, resumeData, includeCoverLetterHeader, attempt, render]);

	const activeLayer = getActivePreviewLayer(previewLayers);
	const activePageCount = activeLayer?.numPages ?? 0;
	const activePageMap = activeLayer?.pageMap;
	const activeFile = activeLayer?.file;
	useEffect(() => {
		if (activePageCount > 0 && activeFile)
			onRender?.({ pageCount: activePageCount, pageMap: activePageMap, file: activeFile });
	}, [activePageCount, activePageMap, activeFile, onRender]);

	if (!resumeData) return null;

	const resolvedPageGap = getResumePreviewGapValue(pageGap);
	// Pages stack in one grid cell; the notice takes the row above them.
	const layerRow = lostCharacters ? "row-start-2" : "row-start-1";

	return (
		<div className={cn("grid", className)}>
			{/* The pages are canvases, opaque to assistive tech; this is the same content as text, in print order. */}
			<section className="sr-only" aria-label={contentLabel ?? t`Resume content`}>
				<ResumeReflow data={resumeData} />
			</section>
			{lostCharacters && (
				<p
					role="status"
					className="sticky top-3 z-10 col-start-1 row-start-1 mb-3 flex max-w-md items-start gap-2 justify-self-center rounded-lg border border-warn bg-warn-soft px-3 py-2 text-sm text-warn-text shadow-e1"
				>
					<Icon name="warning" size={18} className="mt-px shrink-0" />
					{getLostCharactersMessage(lostCharacters)}
				</p>
			)}
			<AnimatePresence initial={false}>
				{!activeLayer && (
					// Holds under the first render until it's opaque, then drops out, like any replaced layer.
					<m.div
						key="loader"
						className={cn("col-start-1", layerRow)}
						exit={{ opacity: 0 }}
						transition={reducedMotion ? INSTANT_TRANSITION : EXITING_TRANSITION}
					>
						<ResumePreviewLoader
							data={resumeData}
							pageCount={getResumePreviewPageCount(resumeData)}
							pageClassName={pageClassName}
							pageGap={pageGap}
							pageLayout={pageLayout}
							pageScale={pageScale}
							showPageNumbers={showPageNumbers}
							failure={
								failure ? (
									<div role="alert" className="grid justify-items-center gap-3 p-6 text-center text-sm text-ink-2">
										<p>{failure}</p>
										<Button
											variant="secondary"
											size="sm"
											onClick={() => {
												setFailure(null);
												setAttempt((count) => count + 1);
											}}
										>
											<Trans>Try again</Trans>
										</Button>
									</div>
								) : undefined
							}
						/>
					</m.div>
				)}
				{previewLayers.map((visiblePdf) => (
					<m.div
						key={visiblePdf.id}
						aria-hidden={visiblePdf.phase !== "active"}
						data-resume-preview-template={visiblePdf.template}
						style={{ "--resume-preview-page-gap": resolvedPageGap } as MotionStyle}
						className={cn("col-start-1", layerRow, visiblePdf.phase !== "active" && "pointer-events-none")}
						initial={{ opacity: visiblePdf.phase === "active" ? 1 : 0 }}
						animate={{ opacity: visiblePdf.phase === "active" ? 1 : 0 }}
						exit={{ opacity: 0 }}
						transition={
							// A change of layout swaps at once; only the same layout cross-fades.
							reducedMotion || visiblePdf.swap === "instant"
								? INSTANT_TRANSITION
								: visiblePdf.phase === "exiting"
									? EXITING_TRANSITION
									: INCOMING_TRANSITION
						}
						onAnimationComplete={() => {
							if (visiblePdf.phase !== "exiting") return;
							setPreviewLayers((current) => removePreviewLayer(current, visiblePdf.id));
						}}
					>
						<PreviewPages
							layer={visiblePdf}
							locale={resumeData.metadata.page.locale}
							pageLayout={pageLayout}
							pageScale={pageScale}
							pageClassName={pageClassName}
							showPageNumbers={showPageNumbers}
							renderPageCaption={renderPageCaption}
							renderPageOverlay={renderPageOverlay}
							onReady={pageReady}
						/>
					</m.div>
				))}
			</AnimatePresence>
		</div>
	);
}
