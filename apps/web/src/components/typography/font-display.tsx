import { useInView } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { resolveFontSource } from "@reactive-resume/fonts/sources";
import { cn } from "@reactive-resume/utils/style";
import { getFontMirrorUrl } from "@/libs/font-source";

interface FontDisplayProps {
	family: string;
	label: string;
	type: "standard" | "web";
	url?: string | undefined;
	highlight?: string;
	priority?: boolean;
}

const MAX_PREVIEW_BYTES = 32 * 1024 * 1024;
const PREVIEW_TIMEOUT_MS = 20_000;
const MAX_ACTIVE_PREVIEWS = 4;
const MAX_CACHED_BYTES = 8 * 1024 * 1024;
const previews = new Map<string, ArrayBuffer>();
let cachedBytes = 0;
const waiting = new Set<() => void>();
let active = 0;

/** Keep only compact source bytes for revisits. The browser can discard decoded faces outside the list. */
function rememberPreview(source: string, bytes: ArrayBuffer) {
	if (bytes.byteLength > MAX_CACHED_BYTES || previews.has(source)) return;
	for (const [key, oldest] of previews) {
		if (cachedBytes + bytes.byteLength <= MAX_CACHED_BYTES) break;
		cachedBytes -= oldest.byteLength;
		previews.delete(key);
	}
	previews.set(source, bytes);
	cachedBytes += bytes.byteLength;
}

/** Skip rows passed during a fling and keep the remaining visible rows ahead of new ones. */
function schedulePreview(load: () => Promise<void>, priority: boolean) {
	const run = () => {
		waiting.delete(run);
		active++;
		void load().finally(() => {
			active--;
			waiting.values().next().value?.();
		});
	};
	const timer = setTimeout(
		() => {
			if (active < MAX_ACTIVE_PREVIEWS) run();
			else waiting.add(run);
		},
		priority ? 0 : 105,
	);
	return () => {
		clearTimeout(timer);
		waiting.delete(run);
	};
}

/** All downloads are cancellable. A configured mirror must not redirect to another font host. */
async function readPreview(source: string, signal: AbortSignal, mirrored: boolean): Promise<ArrayBuffer> {
	const response = await fetch(source, {
		signal: AbortSignal.any([signal, AbortSignal.timeout(PREVIEW_TIMEOUT_MS)]),
		redirect: mirrored ? "error" : "follow",
	});
	const reader = response.ok ? response.body?.getReader() : undefined;
	if (!reader) throw new Error("Font preview unavailable");
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_PREVIEW_BYTES) throw new Error("Font preview too large");
			chunks.push(value);
		}
	} finally {
		await reader.cancel();
	}
	return new Blob(chunks as BlobPart[]).arrayBuffer();
}

export function FontDisplay({ family, label, type, url, highlight, priority = false }: FontDisplayProps) {
	const match = highlight?.trim() ? label.toLocaleLowerCase().indexOf(highlight.trim().toLocaleLowerCase()) : -1;
	const fontMirrorUrl = getFontMirrorUrl();
	const source = url ? resolveFontSource(url, fontMirrorUrl) : undefined;
	const previewName = type === "standard" ? family : `rr-preview-${encodeURIComponent(`${family}:${source ?? ""}`)}`;

	const containerRef = useRef<HTMLDivElement>(null);
	const [loadedKey, setLoadedKey] = useState<string>();
	const [failedKey, setFailedKey] = useState<string>();
	const isLoaded = type === "standard" || loadedKey === previewName;
	// A failed preview shows its label in the system font at full strength, not as if still loading.
	const isSettled = isLoaded || failedKey === previewName;
	const isInView = useInView(containerRef, { once: true, amount: 0.1, margin: "50px" });

	useEffect(() => {
		if (!isInView || type === "standard" || !source) return;
		const controller = new AbortController();
		let attached: FontFace | undefined;
		const cancel = schedulePreview(
			async () => {
				try {
					const bytes = previews.get(source) ?? (await readPreview(source, controller.signal, Boolean(fontMirrorUrl)));
					controller.signal.throwIfAborted();
					const face = await new FontFace(previewName, bytes, { display: "swap" }).load();
					if (controller.signal.aborted) return;
					document.fonts.add(face);
					attached = face;
					rememberPreview(source, bytes);
					setLoadedKey(previewName);
				} catch {
					// An unavailable preview keeps its readable system-font label. Exports report missing fonts separately.
					if (!controller.signal.aborted) setFailedKey(previewName);
				}
			},
			priority || previews.has(source),
		);
		// This virtual row owns its face. The document otherwise retains every font ever scrolled past.
		return () => {
			cancel();
			controller.abort();
			if (attached) document.fonts.delete(attached);
		};
	}, [isInView, type, previewName, source, fontMirrorUrl, priority]);

	return (
		<div ref={containerRef} className="inline-flex items-baseline gap-2">
			<span
				style={{ fontFamily: isLoaded ? `${JSON.stringify(previewName)}, sans-serif` : "sans-serif" }}
				className={cn(isSettled ? "opacity-100" : "opacity-50", "transition-opacity duration-quick ease-enter")}
			>
				{match >= 0 && highlight ? (
					<>
						{label.slice(0, match)}
						<b className="font-semibold">{label.slice(match, match + highlight.trim().length)}</b>
						{label.slice(match + highlight.trim().length)}
					</>
				) : (
					label
				)}
			</span>
			{label !== family && <span className="text-xs text-ink-3">{family}</span>}
		</div>
	);
}
