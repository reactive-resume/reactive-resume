import type { ImageLoader } from "./images";
import { loadImage } from "./images";

// The upload service assigns a new filename on every change. Never reuse remote, private or signed URLs.
const picture = /^\/(?:api\/)?uploads\/[A-Za-z0-9_-]+\/pictures\/[a-f0-9-]{36}\.(?:png|jpe?g|webp)$/;

/** Share one public portrait while drawing successive edits and the template chooser in the browser. */
export function createPreviewImageLoader(load: ImageLoader = loadImage): ImageLoader {
	let recent: { source: string; pending: ReturnType<ImageLoader> } | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const clear = () => {
		recent = undefined;
		clearTimeout(timer);
	};
	return (source) => {
		const origin = globalThis.location?.origin;
		const path = origin && source.startsWith(origin + "/") ? source.slice(origin.length) : source;
		if (path !== "/photos/sample-picture.jpg" && !picture.test(path)) return load(source);
		if (recent?.source === source) return recent.pending;
		clear();
		const pending = load(source);
		recent = { source, pending };
		// Keep at most 2 MiB of encoded image data. Failures must be retried on the next draw.
		void pending.then(
			(image) => {
				if (recent?.pending !== pending) return;
				if (image.src.length > 2 * 1024 * 1024) clear();
				else timer = setTimeout(clear, 30_000);
			},
			() => {
				if (recent?.pending === pending) clear();
			},
		);
		return pending;
	};
}
