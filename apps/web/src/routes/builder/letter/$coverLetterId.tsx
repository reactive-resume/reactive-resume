import { t } from "@lingui/core/macro";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useBlocker } from "@tanstack/react-router";
import { useEffect } from "react";
import z from "zod";
import { toast } from "@reactive-resume/ui/components/toast";
import { readBreakpoint } from "@reactive-resume/ui/hooks/use-breakpoint";
import { LetterShell } from "./-components/letter-shell";
import { LetterDesignPanel } from "./-components/panels";
import { AssistantPanel } from "@/features/assistant/lazy-panel";
import { useLetterEditorStore } from "@/features/letters/store";
import { ResumePreviewClient, startPreviewRenderer } from "@/features/resume/preview/client";
import { orpc } from "@/libs/orpc/client";
import { getPageTitle, createNoindexFollowMeta } from "@/libs/seo";

const searchSchema = z.object({
	// Write is the default and stays out of the URL. Letters have no Check.
	mode: z.enum(["write", "design"]).optional().catch(undefined),
	// Opens History on this version, read-only; Applications' "Open" on what was sent links here.
	version: z.string().optional().catch(undefined),
	// Opens the assistant on a conversation ("new" for a fresh one).
	assistant: z.string().optional().catch(undefined),
	// Fills the assistant's composer. Never sent without the user pressing Send: anyone can make a link.
	ask: z.string().max(2_000).optional().catch(undefined),
	applicationId: z.string().optional().catch(undefined),
});

function preloadPanel(search: z.infer<typeof searchSchema>) {
	if (search.version) return;
	if (search.assistant || search.ask) return AssistantPanel.preload?.();
	if (search.mode === "design") return LetterDesignPanel.preload?.();
}

export const Route = createFileRoute("/builder/letter/$coverLetterId")({
	component: RouteComponent,
	validateSearch: searchSchema,
	beforeLoad: ({ context, location, preload, search }) => {
		if (!context.session) throw redirect({ to: "/auth/login", search: { callbackURL: location.href }, replace: true });
		if (preload) {
			void import("@/features/letters/compose").catch(() => {});
			if (readBreakpoint() !== "mobile") void ResumePreviewClient.preload?.();
		}
		return { session: context.session, panelReady: preload ? undefined : preloadPanel(search) };
	},
	// A hover warms only code. Fetch current linked details once per visit, then the draft owns
	// the letter across Write, Design, Page, History and assistant changes to the URL.
	preload: false,
	shouldReload: ({ cause }) => cause === "enter",
	loader: {
		staleReloadMode: "blocking",
		handler: async ({ params, context, abortController }) => {
			const withCanvas = readBreakpoint() !== "mobile";
			if (withCanvas) void ResumePreviewClient.preload?.();

			// Letter wording pulls in the composer; loaded here so every other page's startup skips it.
			const compose = import("@/features/letters/compose");

			// Always fetched fresh: linked details come from the resume as it reads now.
			const letter = await context.queryClient.fetchQuery({
				...orpc.coverLetters.getById.queryOptions({ input: { id: params.coverLetterId } }),
				staleTime: 0,
			});
			if (withCanvas && !abortController.signal.aborted) startPreviewRenderer("pdf");
			const { letterWordsQueryOptions } = await compose;
			await context.queryClient.ensureQueryData(letterWordsQueryOptions(letter.style.metadata.page.locale));
			if (context.panelReady) await context.panelReady;
			return { name: letter.name };
		},
	},
	head: ({ loaderData }) => ({
		meta: loaderData
			? [{ title: getPageTitle(loaderData.name) }, createNoindexFollowMeta()]
			: [createNoindexFollowMeta()],
	}),
});

function RouteComponent() {
	const { coverLetterId } = Route.useParams();
	const queryClient = useQueryClient();
	const { data: letter } = useSuspenseQuery(orpc.coverLetters.getById.queryOptions({ input: { id: coverLetterId } }));
	const loaded = useLetterEditorStore((state) => state.letter?.id === coverLetterId);
	const name = useLetterEditorStore((state) =>
		state.letter?.id === coverLetterId ? (state.savedName ?? letter.name) : letter.name,
	);
	useEffect(() => {
		document.title = getPageTitle(name);
	}, [name]);

	useBlocker({
		shouldBlockFn: async ({ next }) => {
			if ("coverLetterId" in next.params && next.params.coverLetterId === coverLetterId) return false;
			const { draft } = useLetterEditorStore.getState();
			if (draft.phase === "streaming" || draft.phase === "ready") {
				toast.add({
					type: "warning",
					description: t`This letter has an unkept draft. Click Keep to save it, or Discard to leave without it.`,
				});
				return true;
			}
			let timeout: ReturnType<typeof setTimeout> | undefined;
			const saved = await Promise.race([
				useLetterEditorStore.getState().flush(),
				new Promise<boolean>((resolve) => {
					timeout = setTimeout(() => resolve(false), 10_000);
				}),
			]);
			clearTimeout(timeout);
			if (!saved)
				toast.add({ type: "error", description: t`Couldn't save your changes. Try again before continuing.` });
			return !saved;
		},
		enableBeforeUnload: false,
	});

	// The editor owns the letter from here; later refetches don't overwrite what's being typed.
	useEffect(() => {
		if (useLetterEditorStore.getState().letter?.id !== letter.id) useLetterEditorStore.getState().load(letter);
	}, [letter]);

	// A visit that didn't change the letter leaves the lists warm. Compare revisions after
	// flushing, when we also know whether this is still the same editing session.
	useEffect(() => {
		const { letter: initial, sessionId: openingSession } = useLetterEditorStore.getState();
		const revision = initial?.revision;
		return () => {
			const sessionId = useLetterEditorStore.getState().sessionId;
			void useLetterEditorStore
				.getState()
				.flush()
				.then((saved) => {
					if (!saved) return;
					const state = useLetterEditorStore.getState();
					if (state.letter && state.letter.id === coverLetterId && state.sessionId === sessionId) {
						const unchanged = sessionId === openingSession && state.letter.revision === revision;
						state.reset();
						if (unchanged) return;
					}
					void queryClient.invalidateQueries({ queryKey: orpc.coverLetters.key() });
					void queryClient.invalidateQueries({ queryKey: orpc.documents.key() });
					void queryClient.invalidateQueries({ queryKey: orpc.applications.key() });
				});
		};
	}, [coverLetterId, queryClient]);

	if (!loaded) return null;

	return <LetterShell />;
}
