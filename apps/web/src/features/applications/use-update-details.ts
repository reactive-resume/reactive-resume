import type { Application } from "./types";
import type { RouterInput, RouterOutput } from "@/libs/orpc/client";
import type { QueryFilters } from "@tanstack/react-query";
import { matchQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useInvalidateApplications } from "./use-application-actions";
import { getAccountGeneration } from "@/libs/auth/account-scope";
import { orpc } from "@/libs/orpc/client";

type DetailEdit = Pick<
	RouterInput["applications"]["update"],
	"id" | "notes" | "contacts" | "tags" | "source" | "salary"
>;

/** The detail sheet edits these fields in place. Stage changes, attachments and
 * reminders have other side effects and still use their own refresh paths. */
export function useUpdateDetails(onError: () => void) {
	const queryClient = useQueryClient();
	const invalidate = useInvalidateApplications();
	const update = useMutation({
		...orpc.applications.update.mutationOptions({ meta: { noInvalidate: true } }),
		onMutate: ({ id }) => {
			const key = orpc.applications.getById.queryKey({ input: { id } });
			const state = queryClient.getQueryState<Application>(key);
			return {
				generation: getAccountGeneration(),
				key,
				writes: state?.dataUpdateCount,
				version: state?.data?.replyVersion,
			};
		},
		onSuccess: (saved, { id, tags, source }, before) => {
			if (before.generation !== getAccountGeneration()) return;
			const state = queryClient.getQueryState<Application>(before.key);
			const current = state?.data;
			// A delayed response cannot certify a concurrent edit, an optimistic
			// move or a read already in flight. Reconcile those with the server.
			if (
				!state ||
				!current ||
				state.fetchStatus !== "idle" ||
				state.isInvalidated ||
				state.dataUpdateCount !== before.writes ||
				current.replyVersion !== before.version ||
				current.status !== saved.status ||
				current.laneId !== saved.laneId ||
				current.closedReason !== saved.closedReason
			) {
				invalidate(id);
				return;
			}
			// The update returns the full current row, including both conflict tokens.
			queryClient.setQueryData(before.key, saved);

			// The job timestamp contributes to the coaching context. Only generated
			// items can acquire an outdated badge. Submitted answers are snapshots.
			const savedKey = orpc.career.savedItems.queryKey({ input: { applicationId: id } });
			const items = queryClient.getQueryState<RouterOutput["career"]["savedItems"]>(savedKey);
			if (
				items &&
				(items.fetchStatus !== "idle" || items.data?.some((item) => item.data.kind !== "answers" && !item.outdated))
			) {
				void queryClient.invalidateQueries({ queryKey: savedKey });
			}

			// These lists use updatedAt for ordering. The open workspace only
			// needs navigation counts from the board, which the edit cannot change.
			const app = orpc.applications;
			const lists = [
				app.list.key(),
				app.listSummary.key(),
				app.agenda.key(),
				app.choices.key(),
				app.documentLinks.key(),
				app.priorNoResponse.key(),
			];
			if (tags !== undefined) lists.push(app.tags.key());
			if (source !== undefined) lists.push(app.stats.key());
			const affected: QueryFilters = {
				queryKey: app.key(),
				predicate: (query) => lists.some((queryKey) => matchQuery({ queryKey }, query)),
			};
			void queryClient.invalidateQueries({
				...affected,
				refetchType: queryClient.isFetching(affected) ? "active" : "none",
			});
		},
		onError: (_error, { id }, before) => {
			if (before?.generation !== getAccountGeneration()) return;
			invalidate(id);
			onError();
		},
	});
	return {
		isError: update.isError,
		isPending: update.isPending,
		mutate: (input: DetailEdit) => update.mutate(input),
		mutateAsync: (input: DetailEdit) => update.mutateAsync(input),
	};
}
