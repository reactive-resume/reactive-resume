import { lazyRouteComponent } from "@tanstack/react-router";
import { preparePdfRenderer } from "../export/pdf-document";

// The route loaders and the Suspense boundary use the same lazy component. An already resolved
// import can render immediately, without a second fallback while React resolves a fresh promise.
export const ResumePreviewClient = lazyRouteComponent(() => import("./preview.browser"), "ResumePreviewClient");
export const WebPagePreview = lazyRouteComponent(() => import("../share/web-page-preview"), "WebPagePreview");
export const PublicPreview = lazyRouteComponent(() => import("../share/public-preview"), "PublicPreview");

/** Wait for a real visit and a successful document load before allocating a worker. */
export function startPreviewRenderer(kind: "pdf" | "web") {
	preparePdfRenderer();
	// The web preview only needs the PDF for its page count. For a canvas,
	// start the reader from the same module the route is already loading.
	if (kind === "pdf") {
		void import("./preview.browser").then(({ preparePdfReader }) => preparePdfReader()).catch(() => {}); // The actual render owns the fallback and error UI.
	}
}
