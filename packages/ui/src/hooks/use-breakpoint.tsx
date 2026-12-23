import { useSyncExternalStore } from "react";

/** Design-system breakpoints: mobile < 640, tablet 640–1023, desktop ≥ 1024, wide ≥ 1280. */
export type Breakpoint = "mobile" | "tablet" | "desktop" | "wide";

const QUERIES = {
	tablet: "(min-width: 640px)",
	desktop: "(min-width: 1024px)",
	wide: "(min-width: 1280px)",
} as const;

// The editor and lists have many readers. Each query needs one native listener per window.
const subscribers = new Set<() => void>();
let media: Record<keyof typeof QUERIES, MediaQueryList> | undefined;

function getMedia() {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
	return (media ??= {
		wide: window.matchMedia(QUERIES.wide),
		desktop: window.matchMedia(QUERIES.desktop),
		tablet: window.matchMedia(QUERIES.tablet),
	});
}

export function readBreakpoint(): Breakpoint {
	const lists = getMedia();
	if (!lists) return "desktop";
	if (lists.wide.matches) return "wide";
	if (lists.desktop.matches) return "desktop";
	if (lists.tablet.matches) return "tablet";
	return "mobile";
}

function notify() {
	for (const subscriber of subscribers) subscriber();
}

function subscribe(onChange: () => void) {
	const lists = getMedia();
	if (!lists) return () => {};
	if (subscribers.size === 0) {
		for (const list of Object.values(lists)) list.addEventListener("change", notify);
	}
	subscribers.add(onChange);
	return () => {
		subscribers.delete(onChange);
		if (subscribers.size > 0) return;
		for (const list of Object.values(lists)) list.removeEventListener("change", notify);
		media = undefined;
	};
}

export function useBreakpoint(): Breakpoint {
	return useSyncExternalStore(subscribe, readBreakpoint, () => "desktop");
}
