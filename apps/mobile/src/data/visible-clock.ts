import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { now, timeZone } from "./clock";

const minute = 60_000;
const readClock = () => ({ now: now(), zone: timeZone() });

/** Keep deadline labels and rankings current without ticking hidden tabs or waking a suspended app. */
export function useVisibleClock() {
	const [clock, setClock] = useState(readClock);
	const focused = useIsFocused();
	useEffect(() => {
		if (!focused) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const tick = () => {
			const next = readClock();
			setClock((last) =>
				last.zone === next.zone && Math.floor(last.now.getTime() / minute) === Math.floor(next.now.getTime() / minute)
					? last
					: next,
			);
			timer = setTimeout(tick, minute - (Date.now() % minute));
		};
		const update = (state: typeof AppState.currentState) => {
			clearTimeout(timer);
			if (state === "active" || state == null) tick();
		};
		const listener = AppState.addEventListener("change", update);
		update(AppState.currentState);
		return () => {
			clearTimeout(timer);
			listener.remove();
		};
	}, [focused]);
	return clock;
}
