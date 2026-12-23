import type { ResumeThumbnailSize } from "@/features/resume/preview/resume-thumbnail.shared";
import type { QueryClient } from "@tanstack/react-query";
import type { RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@reactive-resume/ui/components/icon";
import { Skeleton } from "@reactive-resume/ui/components/skeleton";
import { readStoredThumbnail, storeThumbnail } from "./thumbnail-store";
import { useThumbnailVisibility } from "./use-thumbnail-visibility";
import { createResumePdfBlob } from "@/features/resume/export/pdf-document";
import { thumbnailPreview } from "@/features/resume/preview/editor-preview";
import { createPdfFirstPageImage, releaseThumbnailUrls } from "@/features/resume/preview/pdf-thumbnail";
import {
	enqueueThumbnailRender,
	getResumeThumbnailCacheKey,
	getResumeThumbnailSize,
} from "@/features/resume/preview/resume-thumbnail.shared";
import { orpc } from "@/libs/orpc/client";

type ThumbnailState = { status: "error" | "loading" } | { status: "ready"; url: string };

type ThumbnailResume = { id: string; updatedAt: Date; editedAt: Date };

type ResumeThumbnailProps = {
	/** Letters already observe the card for the accessible text. */
	visible?: boolean;
	resume: ThumbnailResume;
	/** The document as a PDF; by default the resume's own. A letter passes its page (D1 draws letters as pages too). */
	renderPdf?: (queryClient: QueryClient) => Promise<Blob>;
};

// In a build this chunk's URL is content-hashed, including the PDF renderer it imports (and, through it, the
// worker's hashed URL), so it changes whenever templates, fonts or the engine change. In dev it never changes.
const RENDERER_BUILD = `${__APP_VERSION__} ${import.meta.url}`;

function useThumbnailSize(containerRef: RefObject<HTMLDivElement | null>, enabled: boolean) {
	const [size, setSize] = useState<ResumeThumbnailSize>({ width: 0, height: 0 });

	useEffect(() => {
		const container = containerRef.current;
		if (!enabled || !container) return;
		let measured = { width: container.clientWidth, height: container.clientHeight };
		let first = true;
		let timeout: ReturnType<typeof setTimeout>;
		let media: MediaQueryList;
		const syncSize = () => {
			clearTimeout(timeout);
			// Coalesce continuous resizing (window drags, zoom, the grid reflowing).
			timeout = setTimeout(
				() => {
					if (measured.width <= 0 || measured.height <= 0) return;
					first = false;
					const next = getResumeThumbnailSize(measured, window.devicePixelRatio);
					setSize((current) => {
						if (current.width >= next.width && current.height >= next.height) return current;
						return { width: Math.max(current.width, next.width), height: Math.max(current.height, next.height) };
					});
				},
				first ? 0 : 150,
			);
		};
		const watchPixelRatio = () => {
			media?.removeEventListener("change", watchPixelRatio);
			media = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
			media.addEventListener("change", watchPixelRatio);
			syncSize();
		};
		const observer = new ResizeObserver((entries) => {
			measured = entries?.[0]?.contentRect ?? { width: container.clientWidth, height: container.clientHeight };
			syncSize();
		});
		observer.observe(container);
		watchPixelRatio();

		return () => {
			clearTimeout(timeout);
			observer.disconnect();
			media.removeEventListener("change", watchPixelRatio);
		};
	}, [containerRef, enabled]);

	return size;
}

// Cache Storage replies land in separate tasks. Release a frame's misses together so oRPC can
// batch their reads. Only the near-viewport cards that still need an image reach the network.
let batch: Promise<void> | undefined;
const collectMisses = () =>
	(batch ??= new Promise<void>((resolve) => {
		setTimeout(() => {
			batch = undefined;
			resolve();
		}, 16);
	}));

async function prepareResume(queryClient: QueryClient, resume: ThumbnailResume, signal: AbortSignal) {
	await collectMisses();
	signal.throwIfAborted();
	const options = orpc.resume.getById.queryOptions({ input: { id: resume.id } });
	const cached = queryClient.getQueryData(options.queryKey);
	const { data } = await queryClient.fetchQuery({
		...options,
		// An editor opened from the card can still reuse this read. Avoid retaining every scrolled-past
		// resume for the entire default cache lifetime.
		gcTime: 60_000,
		staleTime: cached && cached.updatedAt < resume.updatedAt ? 0 : 60_000,
	});
	const draw = () => createResumePdfBlob(data, undefined, { previewOnly: true });
	return () => thumbnailPreview(resume.id, data)?.catch(draw) ?? draw();
}

// The newest thumbnail already drawn for this resume (an earlier edit, or another size), shown until the current
// one is ready, so an edit or a return visit never drops the card back to a placeholder.
const findLatestThumbnail = (queryClient: QueryClient, resumePrefix: string) => {
	let latest: { url: string; at: number } | undefined;
	for (const query of queryClient.getQueryCache().findAll({ queryKey: ["resume-thumbnail"] })) {
		const key = query.queryKey[1];
		const url = query.state.data;
		if (typeof key !== "string" || !key.startsWith(resumePrefix) || typeof url !== "string") continue;
		if (!latest || query.state.dataUpdatedAt > latest.at) latest = { url, at: query.state.dataUpdatedAt };
	}
	return latest?.url;
};

function useResumeThumbnail(
	resume: ThumbnailResume,
	size: ResumeThumbnailSize,
	renderPdf: ResumeThumbnailProps["renderPdf"],
): ThumbnailState {
	const queryClient = useQueryClient();
	// Renames, tags and locks advance the editor revision without changing the printed page.
	const cacheKey = getResumeThumbnailCacheKey(resume.id, resume.editedAt);
	const resumePrefix = `${resume.id}:`;
	const queryKey = ["resume-thumbnail", cacheKey, size.width, size.height];

	useEffect(() => {
		releaseThumbnailUrls(queryClient, "resume-thumbnail");
	}, [queryClient]);

	const {
		data: thumbnailData,
		error: thumbnailError,
		isError: thumbnailIsError,
	} = useQuery({
		queryKey,
		queryFn: async ({ signal }) => {
			const version = { updatedAt: resume.editedAt, size, build: RENDERER_BUILD };
			const stored = await readStoredThumbnail(resume.id, version);
			signal.throwIfAborted();
			if (stored) return URL.createObjectURL(stored);

			// Keep PDF and PNG generation serial, independently of the batched data fetch.
			const draw = renderPdf ? () => renderPdf(queryClient) : await prepareResume(queryClient, resume, signal);
			return enqueueThumbnailRender(async () => {
				const image = await createPdfFirstPageImage(draw(), size, signal);
				signal.throwIfAborted();
				void storeThumbnail(resume.id, version, image);
				return URL.createObjectURL(image);
			}, signal);
		},
		// Cached on disk by edit and renderer version. Keep a short in-memory window for a return scroll.
		gcTime: 60_000,
		placeholderData: (previous) => previous ?? findLatestThumbnail(queryClient, resumePrefix),
		// Any mutation invalidates every query; this image can't have changed, so never refetch.
		staleTime: "static",
	});
	const previousThumbnailData = useRef<string | undefined>(undefined);

	// Drops this resume's thumbnails from earlier edits, except the one still on screen: it goes (and its URL is
	// revoked) once its replacement is what's shown.
	useEffect(() => {
		const queryCache = queryClient.getQueryCache();

		for (const query of queryCache.findAll({ queryKey: ["resume-thumbnail"] })) {
			const queryCacheKey = query.queryKey[1];
			if (
				typeof queryCacheKey === "string" &&
				queryCacheKey.startsWith(resumePrefix) &&
				queryCacheKey !== cacheKey &&
				query.state.data !== thumbnailData
			) {
				queryCache.remove(query);
			}
		}
	}, [cacheKey, queryClient, resumePrefix, thumbnailData]);

	useEffect(() => {
		if (thumbnailError) console.error("Failed to generate resume thumbnail", thumbnailError);
	}, [thumbnailError]);

	useEffect(() => {
		const previousUrl = previousThumbnailData.current;
		if (previousUrl && previousUrl !== thumbnailData) {
			const previousQuery = queryClient
				.getQueryCache()
				.findAll({ queryKey: ["resume-thumbnail"] })
				.find((query) => query.state.data === previousUrl);
			if (previousQuery) queryClient.getQueryCache().remove(previousQuery);
		}
		previousThumbnailData.current = thumbnailData;
	}, [queryClient, thumbnailData]);

	if (thumbnailIsError) return { status: "error" };
	if (thumbnailData) return { status: "ready", url: thumbnailData };
	return { status: "loading" };
}

/** The resume's first page, rendered once it scrolls near view and stored on the device until it changes. */
export function ResumeThumbnail({ resume, renderPdf, visible }: ResumeThumbnailProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const isInView = useThumbnailVisibility(containerRef, visible);
	const size = useThumbnailSize(containerRef, isInView);
	// Leaving the viewport must detach the last query observer. A query that is merely
	// disabled keeps the serial renderer busy with every card that was scrolled past.
	return (
		<div ref={containerRef} className="relative size-full overflow-hidden bg-white">
			{isInView &&
				(size.width && size.height ? (
					<ThumbnailImage resume={resume} renderPdf={renderPdf} size={size} />
				) : (
					<Skeleton className="absolute inset-0 rounded-none" />
				))}
		</div>
	);
}

type ThumbnailImageProps = {
	resume: ThumbnailResume;
	renderPdf: ResumeThumbnailProps["renderPdf"];
	size: ResumeThumbnailSize;
};

function ThumbnailImage({ resume, renderPdf, size }: ThumbnailImageProps) {
	const thumbnail = useResumeThumbnail(resume, size, renderPdf);
	if (thumbnail.status === "ready")
		return (
			<div
				aria-hidden
				className="absolute inset-0 bg-white bg-contain bg-center bg-no-repeat transition-opacity duration-standard ease-enter starting:opacity-0"
				style={{ backgroundImage: `url(${thumbnail.url})` }}
			/>
		);
	if (thumbnail.status === "error")
		return (
			<div className="absolute inset-0 flex items-center justify-center text-ink-3">
				<Icon name="file-text" size={24} />
			</div>
		);
	return <Skeleton className="absolute inset-0 rounded-none" />;
}
