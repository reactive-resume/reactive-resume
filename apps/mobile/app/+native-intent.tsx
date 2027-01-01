import { parseDeepLink } from "@/data/linking";
// Incoming system links. The dev haptics link only switches the haptic log, so it never moves the screen under a
// Maestro flow. OAuth callbacks are handled by the browser auth session and must not navigate the router; every
// other link opens as before.
import { applyHapticsLink } from "@/dev/haptics-link";

export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
	if (applyHapticsLink(path)) return null;
	return parseDeepLink(path, "")?.kind === "callback" ? null : path;
}
