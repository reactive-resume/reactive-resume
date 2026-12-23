import { lazyRouteComponent } from "@tanstack/react-router";

export const ApplicationFormSheet = lazyRouteComponent(
	() => import("./application-form-sheet"),
	"ApplicationFormSheet",
);
export const ApplicationDetailSheet = lazyRouteComponent(
	() => import("./application-detail-sheet"),
	"ApplicationDetailSheet",
);
export const InterviewDialog = lazyRouteComponent(() => import("./interview-dialog"), "InterviewDialog");
