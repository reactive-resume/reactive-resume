import type { RefObject } from "react";
import { useEffect, useState } from "react";

const watchers = new Map<Element, (near: boolean) => void>();
let observer: IntersectionObserver | undefined;

/**
 * One observer for the whole grid. Start the first viewport immediately. Wait for a newly
 * scrolled-to card to stay nearby before reading a full document, and let revisits use the
 * cached image at once. Leaving the viewport always cancels work without a delay.
 */
export function useThumbnailVisibility(ref: RefObject<HTMLElement | null>, controlled?: boolean) {
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		const card = ref.current;
		if (!card || controlled !== undefined) return;
		observer ??= new IntersectionObserver(
			(entries) => {
				for (const entry of entries)
					watchers.get(entry.target)?.(entry.isIntersecting && entry.intersectionRatio >= 0.1);
			},
			{ threshold: 0.1 },
		);

		let initial = true;
		let visited = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const show = () => {
			visited = true;
			setVisible(true);
		};
		watchers.set(card, (near) => {
			clearTimeout(timer);
			if (!near) setVisible(false);
			else if (initial || visited) show();
			else timer = setTimeout(show, 300);
			initial = false;
		});
		observer.observe(card);
		return () => {
			clearTimeout(timer);
			watchers.delete(card);
			observer?.unobserve(card);
			if (!watchers.size) {
				observer?.disconnect();
				observer = undefined;
			}
		};
	}, [ref, controlled]);

	return controlled ?? visible;
}
