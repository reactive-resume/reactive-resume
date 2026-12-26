import type { QueryClient } from "@tanstack/react-query";
import { orpc } from "@/libs/orpc/client";

/** Refresh source labels and the IDs selected for new prompts together. */
export function refreshFactSources(client: QueryClient) {
	return Promise.all([
		client.invalidateQueries({ queryKey: orpc.career.facts.key() }),
		client.invalidateQueries({ queryKey: orpc.career.knowledgeSummary.key() }),
	]);
}

/** A fact or story can change the evidence behind saved items, answers, Fit and new coach prompts. */
export function refreshKnowledge(client: QueryClient, change: "fact" | "story" | "patched") {
	// The all-facts list already has the returned row after a quick edit. Mark other
	// scopes stale too, without immediately downloading every fact again.
	void client.invalidateQueries({
		queryKey: orpc.career.facts.key(),
		refetchType: change === "patched" ? "none" : "active",
	});
	if (change === "story") void client.invalidateQueries({ queryKey: orpc.career.stories.key() });
	for (const queryKey of [
		orpc.career.knowledgeSummary.key(),
		orpc.career.fitEvidence.key(),
		orpc.career.savedItems.key(),
		orpc.career.answers.key(),
		orpc.agent.threads.key(),
	])
		void client.invalidateQueries({ queryKey });
}
