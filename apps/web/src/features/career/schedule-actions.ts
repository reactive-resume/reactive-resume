import type { Kind, Lead, Schedule } from "./schedule-sheet";
import { t } from "@lingui/core/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "@reactive-resume/ui/components/toast";
import { relatedScheduleKeys, saveScheduleOptions } from "./schedule-mutations";
import { rollForward, scheduleKind } from "./schedule-sheet";
import { useCareerTime, withQueryUndo } from "./shared";
import { toastError } from "@/libs/error-message";
import { client, orpc, prepareRpc } from "@/libs/orpc/client";

export function useToggleSchedule() {
	const queryClient = useQueryClient();
	const { when } = useCareerTime();
	const queryKey = orpc.career.schedules.queryKey({ input: {} });
	const save = useMutation({
		...saveScheduleOptions(),
		onMutate: (input) => {
			const previous = queryClient.getQueryData(queryKey)?.find((item) => item.id === input.id);
			queryClient.setQueryData(queryKey, (current) =>
				current?.map((item) =>
					item.id === input.id
						? {
								...item,
								enabled: input.enabled ?? item.enabled,
								nextRunAt: input.nextRunAt instanceof Date ? input.nextRunAt : item.nextRunAt,
							}
						: item,
				),
			);
			return { previous };
		},
		onSuccess: (saved, input) => {
			const { title } = scheduleKind(input.kind);
			toast.add({
				description: input.enabled ? t`${title} is on · next ${when(saved.nextRunAt)}` : t`${title} paused`,
			});
		},
		onError: (error, _input, context) => {
			const previous = context?.previous;
			if (previous)
				queryClient.setQueryData(queryKey, (current) =>
					current?.map((item) => (item.id === previous.id ? previous : item)),
				);
			toastError(error, t`Couldn't change this schedule. Try again.`, { allowServerMessage: true });
		},
	});
	return (row: Schedule, enabled: boolean, open?: (id: string) => void) => {
		// A finished one-off reminder has nothing left to run: switching it on means picking a new time.
		if (enabled && !row.intervalDays && row.lastQueuedAt && new Date(row.nextRunAt).getTime() <= Date.now())
			return open?.(row.id);
		// Turning a repeating schedule back on starts from its next future run, at the same time of day.
		const nextRunAt =
			enabled && row.intervalDays
				? rollForward(new Date(row.nextRunAt), row.intervalDays, row.timezone)
				: new Date(row.nextRunAt);
		save.mutate({
			id: row.id,
			kind: row.kind as Kind,
			applicationId: row.applicationId,
			query: row.query,
			interviewId: row.interviewId,
			lead: row.lead as Lead | null,
			enabled,
			email: row.email,
			nextRunAt,
			timezone: row.timezone,
			intervalDays: row.intervalDays,
			aiProviderId: row.aiProviderId,
		});
	};
}

export function useRemoveSchedule() {
	const queryClient = useQueryClient();
	const [deleted, setDeleted] = useState<string[]>([]);
	const remove = ({ id, kind, applicationId }: Schedule) =>
		withQueryUndo({
			queryClient,
			queryKey: orpc.career.schedules.key(),
			relatedKeys: relatedScheduleKeys(kind, applicationId),
			description: t`Schedule deleted`,
			errorMessage: t`Couldn't delete this schedule. Try again.`,
			prepare: () => prepareRpc(client.career.deleteSchedule, { id }),
			hide: () => setDeleted((current) => [...current, id]),
			restore: () => setDeleted((current) => current.filter((item) => item !== id)),
		});
	return { deleted, remove };
}
