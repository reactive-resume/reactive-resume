// Preserve warm workers across short tab switches. A longer absence also suspends the canvas.
export const PDF_BACKGROUND_GRACE_MS = 12_000;
const IDLE_MS = 30_000;

/** Release an idle worker after a pause, or as soon as the hidden tab has finished with it.
 * Neither deadline interrupts a render or a PDF.js document's asynchronous teardown. */
export function createWorkerLifetime(retire: () => void) {
	let idle: ReturnType<typeof setTimeout> | undefined;
	let grace: ReturnType<typeof setTimeout> | undefined;
	let background = false;
	let listening = false;

	function cancel() {
		clearTimeout(idle);
		clearTimeout(grace);
		idle = undefined;
		background = false;
		if (listening) document.removeEventListener("visibilitychange", onVisibility);
		listening = false;
	}

	function release() {
		cancel();
		retire();
	}

	function onVisibility() {
		clearTimeout(grace);
		background = false;
		if (document.hidden) {
			grace = setTimeout(() => {
				if (!document.hidden) return;
				background = true;
				if (idle !== undefined) release();
			}, PDF_BACKGROUND_GRACE_MS);
		}
	}

	return {
		busy() {
			clearTimeout(idle);
			idle = undefined;
			if (!listening && typeof document !== "undefined") {
				document.addEventListener("visibilitychange", onVisibility);
				listening = true;
				onVisibility();
			}
		},
		idle() {
			clearTimeout(idle);
			if (background) release();
			else idle = setTimeout(release, IDLE_MS);
		},
		cancel,
	};
}
