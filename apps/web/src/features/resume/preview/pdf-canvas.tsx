import type { PdfLoadingTask } from "./pdfjs";
import type { PreviewPageSize } from "./preview.shared.utils";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { ReactNode } from "react";
import { ph } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { isRTL } from "@reactive-resume/utils/locale";
import { cn } from "@reactive-resume/utils/style";
import { AnnotationMode, openPdfDocument, RenderingCancelledException } from "./pdfjs";
import { DEFAULT_PDF_PAGE_SIZE, getPreviewCanvasScale, getScaledPreviewPageSize } from "./preview.shared.utils";
import { PDF_BACKGROUND_GRACE_MS } from "./worker-lifetime";

type PdfCanvasDocumentProps = {
	children: (document: PDFDocumentProxy | null, totalPages: number) => ReactNode;
	file: Blob;
};

type PdfCanvasPageProps = {
	caption?: ReactNode;
	className?: string | undefined;
	renderOverlay?: (nearViewport: boolean) => ReactNode;
	document: PDFDocumentProxy | null;
	/** The visible bitmap or the correctly sized offscreen placeholder is ready to show. */
	onReady?: () => void;
	pageNumber: number;
	pageScale: number;
	pageSize?: PreviewPageSize | undefined;
	showPageNumbers: boolean;
	totalPages: number;
};

const isRenderingCancelledError = (error: unknown) =>
	error instanceof RenderingCancelledException ||
	(typeof error === "object" && error !== null && "name" in error && error.name === "RenderingCancelledException");

// A new scale for a page already on the canvas (the assistant's column opening, zoom, a window resize) is drawn
// once it has held this long; meanwhile the canvas stretches its last bitmap to the page's new size.
const RESCALE_SETTLE_MS = 150;

type Reader = { file: Blob; document: PDFDocumentProxy | null; totalPages: number };

export function PdfCanvasDocument({ children, file }: PdfCanvasDocumentProps) {
	const [{ reader, suspended }, setViewer] = useState<{ reader?: Reader | undefined; suspended: boolean }>({
		suspended: false,
	});

	useEffect(() => {
		let timer: number | undefined;
		const onVisibility = () => {
			window.clearTimeout(timer);
			if (document.hidden) {
				timer = window.setTimeout(() => {
					if (!document.hidden) return;
					// Preserve the page tree and scroll geometry while the PDF.js worker retires.
					setViewer(({ reader }) => ({ suspended: true, reader: reader && { ...reader, document: null } }));
				}, PDF_BACKGROUND_GRACE_MS);
			} else {
				setViewer((current) => (current.suspended ? { ...current, suspended: false } : current));
			}
		};
		document.addEventListener("visibilitychange", onVisibility);
		if (document.hidden) onVisibility();
		return () => {
			document.removeEventListener("visibilitychange", onVisibility);
			window.clearTimeout(timer);
		};
	}, []);

	useEffect(() => {
		if (suspended) return;
		let isCancelled = false;
		let loadingTask: PdfLoadingTask | undefined;

		const loadDocument = async () => {
			const arrayBuffer = await file.arrayBuffer();

			if (!isCancelled) {
				loadingTask = openPdfDocument({ data: new Uint8Array(arrayBuffer) });
				const pdfDocument = await loadingTask.promise;

				if (!isCancelled) {
					setViewer((current) =>
						current.suspended
							? current
							: {
									suspended: false,
									reader: { file, document: pdfDocument, totalPages: pdfDocument.numPages },
								},
					);
				}
			}
		};

		void loadDocument().catch((error: unknown) => {
			if (isCancelled) return;

			void loadingTask?.destroy();
			console.error("Failed to load PDF document", error);
		});

		return () => {
			isCancelled = true;
			void loadingTask?.destroy();
		};
	}, [file, suspended]);

	if (reader?.file !== file) return null;

	return children(reader.document, reader.totalPages);
}

// Pages and overlapping revisions share the same scroll margin. Track each canvas separately
// so the outgoing layer can release its bitmap without affecting the new one.
const watchers = new Map<Element, (near: boolean) => void>();
let pageObserver: IntersectionObserver | undefined;

function observePage(canvas: HTMLCanvasElement, update: (near: boolean) => void) {
	// The preview scrolls inside the editor. Extend both the scrollport and viewport.
	pageObserver ??= new IntersectionObserver(
		(entries) => {
			for (const entry of entries) watchers.get(entry.target)?.(entry.isIntersecting);
		},
		{ rootMargin: "320px", scrollMargin: "320px" },
	);
	watchers.set(canvas, update);
	pageObserver.observe(canvas);
	return () => {
		watchers.delete(canvas);
		pageObserver?.unobserve(canvas);
		if (watchers.size === 0) {
			pageObserver?.disconnect();
			pageObserver = undefined;
		}
	};
}

export function PdfCanvasPage({
	caption,
	className,
	renderOverlay,
	document,
	onReady,
	pageNumber,
	pageScale,
	pageSize,
	showPageNumbers,
	totalPages,
}: PdfCanvasPageProps) {
	const { t, i18n } = useLingui();
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const ready = useEffectEvent(() => onReady?.());
	const [intersecting, setIntersecting] = useState<boolean | null>(null);
	const observe = totalPages > 1 && typeof IntersectionObserver !== "undefined";
	const near = observe ? intersecting : true;
	const [measured, setMeasured] = useState<PreviewPageSize>();
	const scaledPageSize = getScaledPreviewPageSize(pageSize ?? measured ?? DEFAULT_PDF_PAGE_SIZE, pageScale);
	const drawnScale = useRef<number | null>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const stop = observe ? observePage(canvas, setIntersecting) : undefined;
		return () => {
			stop?.();
			drawnScale.current = null;
			// Release the bitmap here. A detached canvas can otherwise survive many live-preview edits.
			canvas.width = canvas.height = 0;
		};
	}, [observe]);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || near === null) return;

		if (!document) {
			if (drawnScale.current === null) return;
			// Keep the visible pages ready for the first frame back. Drop the prepainted neighbors.
			const { top, bottom, left, right } = canvas.getBoundingClientRect();
			const region = canvas.closest("section")?.getBoundingClientRect();
			if (
				bottom <= Math.max(0, region?.top ?? 0) ||
				top >= Math.min(window.innerHeight, region?.bottom ?? window.innerHeight) ||
				right <= Math.max(0, region?.left ?? 0) ||
				left >= Math.min(window.innerWidth, region?.right ?? window.innerWidth)
			) {
				drawnScale.current = null;
				canvas.width = canvas.height = 0;
			}
			return;
		}
		// Each preview layer owns one immutable file. Reopening the same PDF needn't repaint it.
		if (near && drawnScale.current === pageScale) return;
		if (!near) {
			drawnScale.current = null;
			canvas.width = canvas.height = 0;
			// Forme already measured the physical pages. A distant page needs no PDF.js work.
			if (pageSize) {
				ready();
				return;
			}
		}

		let cancelled = false;
		let task: RenderTask | undefined;
		const rescaling = drawnScale.current !== null;

		const draw = async (page: PDFPageProxy) => {
			if (cancelled) return;
			if (!pageSize) {
				const { height, width } = page.getViewport({ scale: 1 });
				setMeasured({ height, width });
			}
			if (!near) {
				ready();
				return;
			}

			const viewport = page.getViewport({ scale: pageScale });
			const scale = getPreviewCanvasScale(viewport.width, viewport.height);
			// The first draw is already in a hidden layer. Only a resize needs to preserve a visible bitmap.
			const target = rescaling ? globalThis.document.createElement("canvas") : canvas;
			try {
				target.width = Math.floor(viewport.width * scale);
				target.height = Math.floor(viewport.height * scale);
				const context = target.getContext("2d");
				if (!context) return;
				// PDF.js positions glyphs in physical coordinates, even inside an RTL resume page.
				context.direction = "ltr";
				task = page.render({
					canvas: target,
					canvasContext: context,
					viewport,
					transform: [scale, 0, 0, scale, 0, 0],
					annotationMode: AnnotationMode.DISABLE,
					background: "white",
				});
				await task.promise;
				task = undefined;
				if (cancelled) return;
				if (target !== canvas) {
					canvas.width = target.width;
					canvas.height = target.height;
					canvas.getContext("2d")?.drawImage(target, 0, 0);
				}
				drawnScale.current = pageScale;
				ready();
			} finally {
				if (target !== canvas) target.width = target.height = 0;
			}
		};

		const render = async () => {
			const page = await document.getPage(pageNumber);
			await draw(page).finally(() => page.cleanup());
		};
		const timeoutId = window.setTimeout(
			() => {
				void render().catch((error: unknown) => {
					if (cancelled || isRenderingCancelledError(error)) return;
					console.error(`Failed to render PDF page ${pageNumber}`, error);
				});
			},
			rescaling ? RESCALE_SETTLE_MS : 0,
		);

		return () => {
			cancelled = true;
			window.clearTimeout(timeoutId);
			task?.cancel();
		};
	}, [document, near, pageNumber, pageScale, pageSize]);

	return (
		// The caption and overlay tags are the app's words: they follow the app's direction, not an RTL resume's.
		<figure dir={isRTL(i18n.locale) ? "rtl" : "ltr"} className="shrink-0">
			{caption ??
				(showPageNumbers ? (
					<figcaption className="mb-1 text-[0.625rem] font-medium text-ink-3">
						<Trans>
							Page {ph({ pageNumber: i18n.number(pageNumber) })} of {ph({ totalPages: i18n.number(totalPages) })}
						</Trans>
					</figcaption>
				) : null)}

			{/* Not clipped: overlays may reach past the page edge (Check's margin markers); the canvas rounds itself. */}
			<div data-design="paper" style={scaledPageSize} className={cn("relative aspect-page rounded-md", className)}>
				{/* Match PDF.js's detached canvases when drawing directly into the page on macOS. */}
				<canvas
					ref={canvasRef}
					width={0}
					height={0}
					aria-label={t`Resume page ${ph({ pageNumber: i18n.number(pageNumber) })} of ${ph({ totalPages: i18n.number(totalPages) })}`}
					className="block size-full rounded-[inherit] subpixel-antialiased"
				/>
				{renderOverlay?.(near === true)}
			</div>
		</figure>
	);
}
