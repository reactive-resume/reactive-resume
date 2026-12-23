import { t } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";
import z from "zod";
import { workspaceTabSchema } from "@reactive-resume/schema/career-defaults";
import { ApplicationDetailSheet, InterviewDialog } from "@/features/applications/components/lazy-forms";
import { ChatView, CoachSheet } from "@/features/career/lazy-coach";
import { Workspace } from "@/features/career/workspace/shell";
import { workspaceTabs } from "@/features/career/workspace/tabs";
import { orpc } from "@/libs/orpc/client";
import { getPageTitle } from "@/libs/seo";

export const Route = createFileRoute("/dashboard/applications/$applicationId/{-$tab}")({
	head: () => ({ meta: [{ title: getPageTitle(t`Job application workspace`) }] }),
	// Sheets and dialogs are URL state, so back, forward, reload and notification links all open them.
	validateSearch: z.object({
		// true: the newest conversation about this job; "new": a fresh one; otherwise that conversation's id.
		coach: z
			.union([z.literal(true), z.string().min(1)])
			.optional()
			.catch(undefined),
		details: z.boolean().optional().catch(undefined),
		edit: z.literal("interview").optional().catch(undefined),
		version: z.string().min(1).optional().catch(undefined),
		// Practise opens with Speak selected ("Rehearse one answer aloud").
		speak: z.boolean().optional().catch(undefined),
		story: z.string().min(1).optional().catch(undefined),
		warmup: z.boolean().optional().catch(undefined),
		// "Add the offer's terms": Messages opens with the offer form.
		offer: z.literal("new").optional().catch(undefined),
		// The interview round to work on, from links to a later round of the same application.
		round: z.string().min(1).optional().catch(undefined),
	}),
	beforeLoad: ({ context, params, search, preload }) => {
		if (preload) return { viewReady: undefined };
		// Import exactly the tab and overlays named in the URL alongside the
		// workspace. Suspending again just after the shell paints delays the panel.
		const tab = workspaceTabSchema.safeParse(params.tab);
		const viewReady = Promise.all([
			tab.success ? workspaceTabs[tab.data].preload?.() : undefined,
			search.details ? ApplicationDetailSheet.preload?.() : undefined,
			search.edit === "interview" ? InterviewDialog.preload?.() : undefined,
			search.coach !== undefined ? CoachSheet.preload?.() : undefined,
		]);
		if (search.coach === undefined) return { viewReady };
		// Load the conversation's dependencies while the sheet is downloading.
		if (search.coach !== "new") void ChatView.preload?.();
		const { queryClient } = context;
		const { applicationId } = params;
		void queryClient.prefetchQuery(orpc.agent.threads.list.queryOptions());
		void queryClient.prefetchQuery(orpc.applications.getById.queryOptions({ input: { id: applicationId } }));
		void queryClient.prefetchQuery(orpc.career.savedItems.queryOptions({ input: { applicationId } }));
		void queryClient.prefetchQuery(orpc.aiProviders.list.queryOptions());
		return { viewReady };
	},
	loader: async ({ context }) => {
		await context.viewReady;
	},
	component: RouteComponent,
});

function RouteComponent() {
	const { applicationId, tab } = Route.useParams();
	const search = Route.useSearch();
	const parsed = workspaceTabSchema.safeParse(tab);
	return <Workspace applicationId={applicationId} tab={parsed.success ? parsed.data : undefined} search={search} />;
}
