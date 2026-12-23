import type { ApplicationLane } from "./lanes";
import type { AgendaApplication, Application, ApplicationSummary } from "./types";
import type { ApplicationClosedReason, ApplicationStatus } from "@reactive-resume/schema/applications/data";
import { plural, t } from "@lingui/core/macro";
import { matchQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { stageBaselinesFor } from "@reactive-resume/schema/applications/stage-baselines";
import { toast } from "@reactive-resume/ui/components/toast";
import { getCategoryLane, getLaneLabel, laneMoveInput } from "./lanes";
import { applicationDetailQueryKey, applicationsListQueryKey } from "./queries";
import { STAGE_SCOPE } from "./stage-scope";
import { useApplicationLanes } from "./use-application-lanes";
import { withUndo } from "@/features/career/shared";
import { getAccountGeneration } from "@/libs/auth/account-scope";
import { toastError } from "@/libs/error-message";
import { client, orpc, prepareRpc } from "@/libs/orpc/client";

/** Refreshes everything that shows applications: the list, the open one, stats, tags and documents' job lines. */
export function useInvalidateApplications() {
	const queryClient = useQueryClient();

	// Parent keys already include lanes, details and workspaces. Refresh once per domain, skipping
	// unrelated jobs' details when the write was scoped to a single application.
	return (id?: string) => {
		void queryClient.invalidateQueries({
			queryKey: orpc.applications.key(),
			predicate: (query) =>
				!id ||
				!matchQuery({ queryKey: orpc.applications.getById.key() }, query) ||
				matchQuery({ queryKey: applicationDetailQueryKey(id) }, query),
		});
		void queryClient.invalidateQueries({
			queryKey: orpc.career.key(),
			predicate: (query) =>
				!id ||
				!matchQuery({ queryKey: orpc.career.workspace.key() }, query) ||
				matchQuery({ queryKey: orpc.career.workspace.queryKey({ input: { applicationId: id } }) }, query),
		});
		void queryClient.invalidateQueries({ queryKey: orpc.agent.key() });
		void queryClient.invalidateQueries({ queryKey: orpc.documents.key() });
	};
}

type MoveWithUndoInput = {
	applications: readonly Pick<ApplicationSummary, "id">[];
	lane: ApplicationLane;
	/** For a Closed lane without a preset outcome. */
	closedReason?: ApplicationClosedReason | null | undefined;
	/** What the toast says; Undo sits beside it. */
	description: string;
};

type Stage = Pick<AgendaApplication, "status" | "laneId" | "closedReason">;

const stageOf = ({ status, laneId, closedReason }: Stage): Stage => ({
	status,
	laneId,
	closedReason: closedReason ?? null,
});

export { listedApplication, STAGE_SCOPE } from "./stage-scope";

/**
 * Moves applications to a lane with Undo, the way Delete and Dismiss work: the list shows the move at once, the server
 * gets it when the toast closes (after 6 seconds, when another toast replaces it, or when the page is hidden), and Undo
 * puts the rows back without a write, so no stage history is recorded for a move that was taken back.
 *
 * The write carries each row's stage from before the move, and the server leaves any row whose stage has changed since:
 * a move made to one of these rows in the meantime, here or on another device, wins. A second move of a row made here
 * before the first is saved is saved after it, from what it saved. Undo and a failed write put back only these rows,
 * and only those still showing this move.
 */
export function useMoveWithUndo(source?: "offers") {
	const queryClient = useQueryClient();
	const invalidate = useInvalidateApplications();
	const { mode } = useApplicationLanes();
	const listKey = applicationsListQueryKey();
	// Offers carries just the stage IDs needed to check for intervening moves.
	const offerKey = source === "offers" ? orpc.applications.agenda.queryKey({ input: { scope: source } }) : undefined;

	return ({ applications, lane, closedReason, description }: MoveWithUndoInput) => {
		const generation = getAccountGeneration();
		const current = () => generation === getAccountGeneration();
		const ids = applications.map((application) => application.id);
		if (ids.length === 0) return;
		const input = laneMoveInput(lane, mode, closedReason);
		const status = lane.category;
		const reason = status === "closed" ? (input.closedReason ?? null) : null;
		const moved: Partial<Stage> = { status, closedReason: reason, ...(mode === "lanes" ? { laneId: lane.id } : {}) };
		const showsMove = (row: Stage) =>
			row.status === status && (row.closedReason ?? null) === reason && (mode !== "lanes" || row.laneId === lane.id);

		void queryClient.cancelQueries({ queryKey: listKey });
		if (offerKey) void queryClient.cancelQueries({ queryKey: offerKey });
		const offers = offerKey && queryClient.getQueryData(offerKey);
		const patchOffers = offerKey && offers ? offerKey : undefined;
		const before = new Map<string, Stage>();
		const listed = new Map<string, Stage & Pick<ApplicationSummary, "activity">>();
		const list = queryClient.getQueryData<ApplicationSummary[]>(listKey);
		const byId = ids.length > 1 ? new Map(list?.map((row) => [row.id, row])) : undefined;
		for (const id of ids) {
			// Match the picker’s data source. An old detail can still be cached after leaving a job.
			const row =
				(byId ? byId.get(id) : list?.find((item) => item.id === id)) ??
				offers?.items.find((item) => item.id === id) ??
				queryClient.getQueryData<Application>(applicationDetailQueryKey(id));
			if (!row) continue;
			before.set(id, stageOf(row));
			listed.set(id, row);
		}
		const { baselines, settle, isLatest } = stageBaselinesFor(queryClient).begin(STAGE_SCOPE, listed);

		const revert = <Row extends Stage & { id: string }>(row: Row): Row => {
			const stage = before.get(row.id);
			return stage && showsMove(row) ? { ...row, ...stage } : row;
		};
		const selected = new Set(ids);
		const apply = <Row extends Stage & { id: string }>(row: Row): Row =>
			selected.has(row.id) && isLatest(row.id) ? { ...row, ...moved } : row;

		const update = (patch: typeof apply) => {
			queryClient.setQueryData<ApplicationSummary[]>(listKey, (current) => current?.map(patch));
			if (patchOffers)
				queryClient.setQueryData(patchOffers, (current) => current && { ...current, items: current.items.map(patch) });
			for (const id of ids)
				queryClient.setQueryData<Application>(applicationDetailQueryKey(id), (current) => current && patch(current));
		};

		const restore = () => {
			settle([]);
			if (!current()) return;
			update(revert);
			invalidate();
		};

		const failed = (error: unknown) => {
			restore();
			if (current()) toastError(error, t`Couldn't update the applications. Try again.`);
		};
		withUndo({
			description,
			prepare: async () => {
				try {
					const expectedStages = await Promise.all(
						[...baselines].map(async ([id, baseline]) => ({ id, ...(await baseline) })),
					);
					if (!current()) throw new DOMException("", "AbortError");
					for (const stage of expectedStages) before.set(stage.id, stageOf(stage));
					const request = await prepareRpc(client.applications.bulkUpdate, { ids, ...input, expectedStages });
					return {
						send: request.send,
						cancel: () => {
							request.cancel();
							settle([]);
						},
					};
				} catch (error) {
					settle([]);
					throw error;
				}
			},
			onReady: () => update(apply),
			onPrepareError: failed,
			commit: async (result) => {
				try {
					const { updated, stages } = await result;
					settle(stages ?? []);
					if (!current()) return;
					const kept = ids.length - updated;
					if (kept > 0)
						toast.add({
							description: plural(kept, {
								one: "# application changed in the meantime, so it keeps its newer stage",
								other: "# applications changed in the meantime, so they keep their newer stage",
							}),
						});
					invalidate();
				} catch (error) {
					failed(error);
				}
			},
			onUndo: restore,
		});
	};
}

/** Only the generations returned by this write can be undone, even if a row is restored and trashed again. */
function trashedToast(items: { id: string; trashedAt: Date }[], invalidate: () => void) {
	const generation = getAccountGeneration();
	const current = () => generation === getAccountGeneration();
	const undo = async () => {
		if (!current()) return;
		const failure = t`Couldn't restore the application. Try again.`;
		try {
			const restored = await client.applications.restoreSelection({ items });
			if (current() && restored < items.length) toastError(undefined, failure);
		} catch (error) {
			if (current()) toastError(error, failure);
		} finally {
			if (current()) invalidate();
		}
	};
	toast.add({
		description:
			items.length === 1
				? t`Moved to Trash`
				: plural(items.length, { one: "# application moved to Trash", other: "# applications moved to Trash" }),
		actionProps: { children: t`Undo`, onClick: () => void undo() },
	});
}

/** Moves applications to Trash at once and offers Undo; Trash keeps them for 30 days. */
export function useTrashWithUndo() {
	const invalidate = useInvalidateApplications();

	return async (applications: readonly Pick<ApplicationSummary, "id">[]) => {
		if (!applications.length) return;
		const generation = getAccountGeneration();
		try {
			const items = await client.applications.trashSelection({ ids: applications.map((row) => row.id) });
			if (generation !== getAccountGeneration()) return;
			invalidate();
			trashedToast(items, invalidate);
		} catch (error) {
			if (generation === getAccountGeneration())
				toastError(error, t`Couldn't move the applications to Trash. Try again.`);
		}
	};
}

/** Today only logs follow-ups. It doesn't need to load the user's lanes to do so. */
export function useLogFollowUp() {
	const invalidate = useInvalidateApplications();
	return useMutation({
		...orpc.applications.logFollowUp.mutationOptions({ meta: { noInvalidate: true } }),
		onSuccess: () => toast.add({ description: t`Followed up` }),
		onError: (error) => toastError(error, t`Couldn't log the follow-up. Check the timeline before trying again.`),
		onSettled: (_result, _error, input) => invalidate(input.id),
	});
}

/**
 * Stage changes, closing and deleting, shared by the list, board and detail sheet. A move shows at once (the list
 * updates optimistically) and says so in a toast, whichever way it was made. Reaching Offer offers to add the offer's
 * terms; accepting an offer offers to close the other open applications, only if the user chooses to.
 */
export function useApplicationActions() {
	const queryClient = useQueryClient();
	const invalidate = useInvalidateApplications();
	const listKey = applicationsListQueryKey();
	const { lanes, mode } = useApplicationLanes();
	const router = useRouter();
	const moveWithUndo = useMoveWithUndo();

	const update = useMutation({
		...orpc.applications.update.mutationOptions({ meta: { noInvalidate: true } }),
		onMutate: async (input) => {
			await queryClient.cancelQueries({ queryKey: listKey });
			const previous = queryClient.getQueryData<ApplicationSummary[]>(listKey);
			const lane = input.laneId ? lanes.find((item) => item.id === input.laneId) : undefined;
			const status = lane?.category ?? (input.status as ApplicationStatus | undefined);
			// A move to another category lands in that category's default lane, as the server does.
			const laneId = lane?.id ?? (mode === "lanes" && status ? getCategoryLane(lanes, status).id : undefined);
			const closedReason =
				input.closedReason !== undefined
					? input.closedReason
					: lane?.closedReason
						? lane.closedReason
						: status && status !== "closed"
							? null
							: undefined;
			queryClient.setQueryData<ApplicationSummary[]>(listKey, (rows) =>
				rows?.map((row): ApplicationSummary =>
					row.id === input.id
						? {
								...row,
								...(status ? { status } : {}),
								...(laneId ? { laneId } : {}),
								...(closedReason !== undefined ? { closedReason } : {}),
							}
						: row,
				),
			);
			return { previous };
		},
		onError: (error, _input, context) => {
			if (context?.previous) queryClient.setQueryData(listKey, context.previous);
			toastError(error, t`Couldn't update the application. Try again.`);
		},
		// Toasts live on the mutation, not on mutate(): a board card's menu unmounts when the card changes column, and
		// mutate()'s own callbacks die with it.
		onSuccess: (_data, input, context) => {
			const lane = input.laneId
				? lanes.find((item) => item.id === input.laneId)
				: input.status
					? getCategoryLane(lanes, input.status as ApplicationStatus)
					: undefined;
			if (!lane) return;
			const label = getLaneLabel(lane);
			const reason = input.closedReason ?? lane.closedReason;

			if (lane.category === "offer") {
				toast.add({
					description: t`Moved to ${label}`,
					actionProps: {
						children: t`Add the offer's terms`,
						onClick: () =>
							void router.navigate({
								to: "/dashboard/applications/$applicationId/{-$tab}",
								params: { applicationId: input.id, tab: "messages" },
								search: { offer: "new" },
							}),
					},
				});
				return;
			}

			if (lane.category === "closed" && reason === "accepted") {
				const others = (queryClient.getQueryData<ApplicationSummary[]>(listKey) ?? []).filter(
					(row) => row.id !== input.id && row.status !== "closed",
				);
				if (others.length === 0) {
					toast.add({ description: t`Closed as Accepted offer` });
					return;
				}
				const closedLane = getCategoryLane(lanes, "closed");
				toast.add({
					description: plural(others.length, {
						one: "Closed as Accepted offer. Close your other open application as Accepted another offer?",
						other: "Closed as Accepted offer. Close your # other open applications as Accepted another offer?",
					}),
					// A choice, not a notice: it stays until it's answered or dismissed.
					timeout: 0,
					actionProps: {
						children: plural(others.length, { one: "Close it", other: "Close all #" }),
						onClick: () =>
							moveWithUndo({
								applications: others,
								lane: closedLane,
								closedReason: "accepted-other",
								description: plural(others.length, {
									one: "# application closed as Accepted another offer",
									other: "# applications closed as Accepted another offer",
								}),
							}),
					},
				});
				return;
			}

			// A move is reversible: Undo moves it back to the stage it was in (its timeline keeps both moves).
			const before = context?.previous?.find((row) => row.id === input.id);
			const back = before
				? (lanes.find((item) => item.id === before.laneId) ?? getCategoryLane(lanes, before.status))
				: undefined;
			toast.add({
				description:
					lane.category !== "closed"
						? t`Moved to ${label}`
						: lane.systemKey
							? t`Application closed`
							: t`Closed as ${label}`,
				...(before && back && back.id !== lane.id
					? {
							actionProps: {
								children: t`Undo`,
								onClick: () =>
									update.mutate({ id: input.id, ...laneMoveInput(back, mode, before.closedReason ?? null) }),
							},
						}
					: {}),
			});
		},
		onSettled: (_result, _error, input) => invalidate(input.id),
	});

	const remove = useMutation({
		...orpc.applications.trashSelection.mutationOptions({ meta: { noInvalidate: true } }),
		onMutate: () => getAccountGeneration(),
		onSuccess: (items, _input, generation) => {
			if (generation === getAccountGeneration()) trashedToast(items, invalidate);
		},
		onSettled: (_result, _error, input, generation) => {
			if (generation === getAccountGeneration()) invalidate(input.ids[0]);
		},
		onError: (error, _input, generation) => {
			if (generation === getAccountGeneration()) toastError(error, t`Couldn't delete the application. Try again.`);
		},
	});
	const logFollowUp = useLogFollowUp();

	return {
		update,
		remove,
		logFollowUp,
		/** Moves to a lane; a Closed lane without a preset needs the outcome. */
		moveTo: (
			application: Pick<ApplicationSummary, "id">,
			lane: ApplicationLane,
			closedReason?: ApplicationClosedReason | null,
			onMoved?: () => void,
		) =>
			update.mutate(
				{ id: application.id, ...laneMoveInput(lane, mode, closedReason) },
				onMoved ? { onSuccess: onMoved } : undefined,
			),
		/** Closes into the default Closed lane with an outcome. */
		close: (application: Pick<ApplicationSummary, "id">, closedReason: ApplicationClosedReason) =>
			update.mutate({ id: application.id, ...laneMoveInput(getCategoryLane(lanes, "closed"), mode, closedReason) }),
	};
}
