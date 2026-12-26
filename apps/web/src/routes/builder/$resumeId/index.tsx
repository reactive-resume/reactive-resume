import { createFileRoute } from "@tanstack/react-router";
import { PagePlaceholder } from "./-components/editor-pending";
import { PageCanvas } from "./-components/panels";

export const Route = createFileRoute("/builder/$resumeId/")({
	component: PageCanvas,
	pendingComponent: PagePlaceholder,
});
