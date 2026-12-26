import { useSyncExternalStore } from "react";

const subscribers = new Set<() => void>();
let now: Date | undefined;
let timer: number | undefined;

const snapshot = () => (now ??= new Date());

function tick() {
	if (document.hidden) return;
	now = new Date();
	for (const notify of subscribers) notify();
}

function subscribe(notify: () => void) {
	subscribers.add(notify);
	if (subscribers.size === 1) {
		timer = window.setInterval(tick, 60_000);
		document.addEventListener("visibilitychange", tick);
	}
	return () => {
		subscribers.delete(notify);
		if (subscribers.size > 0) return;
		window.clearInterval(timer);
		document.removeEventListener("visibilitychange", tick);
		now = undefined;
	};
}

/** One clock for the board, lists, deadlines and navigation. Catch up when the tab becomes visible. */
export function useNow() {
	return useSyncExternalStore(subscribe, snapshot, snapshot);
}
