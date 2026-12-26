import { lazyRouteComponent } from "@tanstack/react-router";

export const LetterDesignPanel = lazyRouteComponent(() => import("./design-panel"), "LetterDesignPanel");
