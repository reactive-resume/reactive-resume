import type { QueryKey } from "@tanstack/react-query";
import { orpc } from "@/libs/orpc/client";

/** Follow-ups also change the application's due date, note and context version. */
export function relatedScheduleKeys(kind: string, applicationId: string | null | undefined): QueryKey[] {
	if (kind !== "follow-up") return [];
	return [
		orpc.applications.key(),
		applicationId ? orpc.career.savedItems.key({ input: { applicationId } }) : orpc.career.savedItems.key(),
	];
}

export const saveScheduleOptions = () =>
	orpc.career.saveSchedule.mutationOptions({
		meta: { noInvalidate: true },
		onSettled: (_row, error, input, _result, { client }) => {
			// The write can cancel a queued job. Only the schedule list has the new lastRun.
			void client.invalidateQueries({ queryKey: orpc.career.schedules.key() });
			for (const queryKey of relatedScheduleKeys(input.kind, input.applicationId))
				void client.invalidateQueries({ queryKey });
			// Before validating an enabled search the server can set the first search region.
			// That profile change also affects generated items' outdated flags.
			if (input.kind === "discovery" && input.enabled !== false) {
				const queryKey = orpc.career.profile.queryKey();
				if (client.getQueryData(queryKey)?.searchRegions === undefined) {
					void client.invalidateQueries({ queryKey });
					void client.invalidateQueries({ queryKey: orpc.career.savedItems.key() });
				}
			}
			if (error && input.kind === "discovery") void client.invalidateQueries({ queryKey: orpc.webAccess.status.key() });
			if (error && input.kind === "prepare") void client.invalidateQueries({ queryKey: orpc.aiProviders.list.key() });
		},
	});
