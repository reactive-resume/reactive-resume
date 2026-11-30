import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import { CollectionState, DocumentPlaceholders } from "./shared";
import { getAccountScope } from "@/auth/session";
import { moveToTrash, restore, unarchive, useArchive, useDataBackend, timeZone, type DocumentRef } from "@/data";
import {
	Dialog,
	DocThumb,
	ListRow,
	PageSubtitle,
	PushScreen,
	RowLink,
	SwipeRow,
	haptic,
	showToast,
	useRowMotion,
} from "@/ui";

type ArchiveItem = { ref: DocumentRef; name: string; isLocked: boolean };

export function ArchiveScreen() {
	const { scope } = useDataBackend();
	return <ScopedArchiveScreen key={scope} />;
}

/**
 * Archived resumes and letters. Nothing here expires; archived documents are hidden everywhere else and a resume isn't
 * shared, so they don't open from here. Unarchive brings one back to the library at once.
 */
function ScopedArchiveScreen() {
	const { i18n } = useLingui();
	const query = useArchive();
	const { scope } = useDataBackend();
	const cache = useQueryClient();
	const motion = useRowMotion();
	const busy = useRef(false);
	const [selection, setSelection] = useState<ArchiveItem | null>(null);
	const [error, setError] = useState<string>();
	// A failed swipe remounts its row in place, as in the library.
	const [failedSwipes, setFailedSwipes] = useState<Record<string, number>>({});
	const documents = [...(query.data ?? [])].sort(
		(a, b) => (b.archivedAt?.getTime() ?? 0) - (a.archivedAt?.getTime() ?? 0),
	);

	/** Runs one change for the current account only; a failure says so and keeps the row. */
	const act = async (
		task: () => Promise<unknown>,
		done: string,
		failure: string,
		undo?: { label: string; onPress: () => void },
	): Promise<boolean> => {
		if (busy.current || getAccountScope() !== scope) return false;
		busy.current = true;
		try {
			await task();
			if (getAccountScope() !== scope) return false;
			haptic("success");
			setSelection(null);
			await cache.invalidateQueries();
			if (getAccountScope() === scope) showToast({ message: done, ...(undo ? { action: undo } : {}) });
			return true;
		} catch {
			if (getAccountScope() !== scope) return false;
			setError(failure);
			haptic("error");
			return false;
		} finally {
			busy.current = false;
		}
	};
	const unarchiveItem = (item: ArchiveItem) =>
		act(() => unarchive(item.ref), t`Unarchived “${item.name}”`, t`Couldn't unarchive the document. Try again.`);
	const trashItem = (item: ArchiveItem) =>
		act(
			() => moveToTrash(item.ref),
			t`“${item.name}” moved to Trash`,
			t`Couldn't move the document to Trash. Unlock it first if it's locked.`,
			{
				label: t`Undo`,
				// Trash took it out of Archive, so Undo brings it back to the library.
				onPress: () => {
					if (getAccountScope() !== scope) return;
					void restore(item.ref)
						.then(() => cache.invalidateQueries())
						.catch(() => showToast({ message: t`Couldn't restore the document. Try again.` }));
				},
			},
		);

	return (
		<View style={{ flex: 1 }}>
			<PushScreen
				title={t`Archive`}
				subtitle={
					<PageSubtitle status>
						{t`Archived documents are hidden and not shared. They stay here until you unarchive them.`}
					</PageSubtitle>
				}
			>
				{query.isError ? (
					<CollectionState
						message={t`Couldn't load Archive. Try again.`}
						action={t`Retry`}
						onPress={() => {
							void query.refetch();
						}}
					/>
				) : null}
				{error ? <CollectionState message={error} action={t`Dismiss`} onPress={() => setError(undefined)} /> : null}
				{query.isPending ? (
					<DocumentPlaceholders />
				) : !documents.length ? (
					<CollectionState
						message={t`Archive a resume or cover letter to put it away without deleting it. It stays here until you unarchive it.`}
					/>
				) : (
					documents.map((doc, index) => {
						const item: ArchiveItem = { ref: { type: doc.type, id: doc.id }, name: doc.name, isLocked: doc.isLocked };
						const kind = doc.type === "resume" ? t`Resume` : t`Cover letter`;
						const date = doc.archivedAt
							? new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium", timeZone: timeZone() }).format(
									doc.archivedAt,
								)
							: null;
						return (
							<Animated.View
								key={`${doc.type}-${doc.id}`}
								exiting={motion.foldOut}
								{...(motion.layoutShift ? { layout: motion.layoutShift } : {})}
								style={{ overflow: "hidden" }}
							>
								<SwipeRow
									key={failedSwipes[doc.id] ?? 0}
									start={{
										key: "unarchive",
										label: t`Unarchive`,
										icon: "arrow-counter-clockwise",
										tone: "accent",
										onCommit: () => {
											void unarchiveItem(item).then((done) => {
												if (!done)
													setFailedSwipes((failures) => ({ ...failures, [doc.id]: (failures[doc.id] ?? 0) + 1 }));
											});
										},
									}}
								>
									<ListRow
										wrapTitle
										wrapSecondary
										title={doc.name}
										secondary={date ? t`${kind} · archived ${date}` : kind}
										leading={<DocThumb letter={doc.type === "letter"} />}
										trailing={
											<RowLink
												label={t`Unarchive`}
												onPress={() => {
													void unarchiveItem(item);
												}}
											/>
										}
										trailingAction
										onPress={() => setSelection(item)}
										last={index === documents.length - 1}
										testID={`archive-${doc.id}`}
									/>
								</SwipeRow>
							</Animated.View>
						);
					})
				)}
			</PushScreen>
			<Dialog
				open={!!selection}
				onClose={() => setSelection(null)}
				title={selection?.name ?? ""}
				{...(selection?.isLocked ? { message: t`Locked. Unlock it to move it to Trash.` } : {})}
				actions={
					selection
						? [
								{
									label: t`Unarchive`,
									tone: "primary",
									onPress: () => {
										void unarchiveItem(selection);
									},
								},
								...(selection.isLocked
									? []
									: [
											{
												label: t`Move to Trash`,
												tone: "ghostDanger" as const,
												onPress: () => {
													void trashItem(selection);
												},
											},
										]),
								{ label: t`Cancel`, tone: "secondary", onPress: () => setSelection(null) },
							]
						: []
				}
			/>
		</View>
	);
}
