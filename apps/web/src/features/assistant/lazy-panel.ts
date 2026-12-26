import { lazyRouteComponent } from "@tanstack/react-router";

// An assistant URL and the toolbar warm the same component the dock displays.
export const AssistantPanel = lazyRouteComponent(() => import("./assistant-panel"), "AssistantPanel");
