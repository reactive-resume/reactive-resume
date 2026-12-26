import type { WorkspaceTab } from "@reactive-resume/schema/career";
import { lazyRouteComponent } from "@tanstack/react-router";

export const workspaceTabs = {
	fit: lazyRouteComponent(() => import("./fit"), "FitTab"),
	apply: lazyRouteComponent(() => import("./apply"), "ApplyTab"),
	prepare: lazyRouteComponent(() => import("./prepare"), "PrepareTab"),
	practise: lazyRouteComponent(() => import("./practise"), "PractiseTab"),
	debrief: lazyRouteComponent(() => import("./debrief"), "DebriefTab"),
	messages: lazyRouteComponent(() => import("./messages"), "MessagesTab"),
	saved: lazyRouteComponent(() => import("./saved"), "SavedTab"),
};

export function preloadWorkspaceTab(tab: WorkspaceTab) {
	void workspaceTabs[tab].preload?.();
}
