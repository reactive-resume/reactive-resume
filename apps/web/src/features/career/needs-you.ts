import type { AgendaApplication } from "@/features/applications/types";
import { useCareerTime, useNow } from "./shared";
import { useApplicationNavigation } from "@/features/applications/navigation";
import { compareNextStepSortKeys, getNextStep, needsYou, sortKeyForStep } from "@/features/applications/next-step";
import { offerHintFor, useOfferHints } from "@/features/applications/queries";

/**
 * Applications whose next step you owe now, most urgent first: due follow-ups, late replies, offers to answer. The
 * same rule as Applications' "Needs you"; interviews this week are on Today's Coming up instead.
 */
export function useApplicationsNeedingAttention(now: Date, applications: readonly AgendaApplication[] | undefined) {
	const { timeZone } = useCareerTime();
	const hints = useOfferHints(applications?.some((application) => application.status === "offer") ?? false);
	const attention = (applications ?? [])
		.flatMap((application) => {
			const hint = offerHintFor(hints, application.id);
			const step = getNextStep(application, now, timeZone, hint);
			return needsYou(step, now) ? [{ application, step, key: sortKeyForStep(application, step) }] : [];
		})
		.sort((a, b) => compareNextStepSortKeys(a.key, b.key, a.application.id, b.application.id));
	return { hints, attention };
}

/** The sidebar needs counts, not the sorted list or a second request for stage statistics. */
export function useApplicationCounts() {
	const now = useNow();
	const { timeZone } = useCareerTime();
	const data = useApplicationNavigation();
	// A saved deadline only affects the badge when it overrides a follow-up.
	const hints = useOfferHints(data?.attention.some((job) => job.status === "offer" && !!job.followUpAt) ?? false);
	if (!data) return undefined;

	let owed = 0;
	for (const at of data.replyDueAt) {
		if (at <= now.getTime()) owed++;
	}
	for (const application of data.attention) {
		const step = getNextStep(application, now, timeZone, offerHintFor(hints, application.id));
		if (needsYou(step, now)) owed++;
	}
	return { active: data.active, owed };
}
