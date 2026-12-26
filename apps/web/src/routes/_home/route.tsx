import { createFileRoute } from "@tanstack/react-router";

// Home owns its header and skip link. Keep the shared tool layout and its language
// picker in the two tool routes, alongside their prerendered content.
export const Route = createFileRoute("/_home")({});
