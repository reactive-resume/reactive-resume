import type { WriteSearch } from "./view";
import { lazyRouteComponent } from "@tanstack/react-router";
import { selectionOf, viewOf } from "./view";

// The outline, section list and individual editors are mutually exclusive.
export const BasicsView = lazyRouteComponent(() => import("./basics-card"), "BasicsView");
export const SectionView = lazyRouteComponent(() => import("./section-view"), "SectionView");
export const EntryView = lazyRouteComponent(() => import("./entry-view"), "EntryView");

export function preloadWriteView(search: WriteSearch) {
	const view = viewOf(selectionOf(search));
	if (view.kind === "basics") return BasicsView.preload?.();
	if (view.kind === "section") return SectionView.preload?.();
	if (view.kind === "entry") return EntryView.preload?.();
}
