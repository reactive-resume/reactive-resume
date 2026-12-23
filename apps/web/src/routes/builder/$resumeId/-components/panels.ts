import type { DesignCategory } from "@/components/calm/category-strip";
import type { EditorMode } from "@/features/resume/editor/store";
import { lazyRouteComponent } from "@tanstack/react-router";

export const CheckPanel = lazyRouteComponent(() => import("@/features/resume/editor/check/check-panel"), "CheckPanel");
export const DesignPanel = lazyRouteComponent(() => import("./design-panel"), "DesignPanel");
export const SharePanel = lazyRouteComponent(() => import("@/features/resume/share/share-panel"), "SharePanel");
// Preload this same component from the document loader. Importing just the file
// would leave a second lazy boundary to resolve when the canvas mounts.
export const PageCanvas = lazyRouteComponent(() => import("./page-canvas"), "PageCanvas");

// Only Typography needs the font catalog. A direct link starts it alongside the rest of Design.
export const TypographySectionBuilder = lazyRouteComponent(
	() => import("../-sidebar/right/sections/typography"),
	"TypographySectionBuilder",
);

export function preloadMode(mode: EditorMode, category?: DesignCategory) {
	if (mode === "design") {
		return Promise.all([
			DesignPanel.preload?.(),
			category === "typography" ? TypographySectionBuilder.preload?.() : undefined,
		]);
	}
	if (mode === "check") return CheckPanel.preload?.();
	if (mode === "share") return SharePanel.preload?.();
}
