import type { Document } from "./model";
import { t } from "@lingui/core/macro";
import { useQueryClient } from "@tanstack/react-query";
import { Directory } from "expo-file-system";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import { documentDetail } from "./display";
import { parseDocumentTags } from "./model";
import {
	AccountAvatar,
	CollectionState,
	DocumentPlaceholders,
	DocumentThumbnail,
	useOpenDocument,
	useArchiveDocument,
	useTrashDocument,
} from "./shared";
import { useArchive, useDocumentActions, downloadDocuments, useDocuments, useDataBackend } from "@/data";
import { now as clockNow } from "@/data/clock";
import { STORYBOARD } from "@/dev/storyboard/harness";
import {
	FooterBar,
	Text,
	Dialog,
	TextField,
	showToast,
	Checkbox,
	IconButton,
	ListRow,
	SectionHeading,
	SwipeRow,
	TabScreen,
	TextLink,
	haptic,
	useRowMotion,
} from "@/ui";

const documentKey = (document: Document) => `${document.type}:${document.id}`;

export function LibraryScreen() {
	const { scope } = useDataBackend();
	return <ScopedLibraryScreen key={scope} />;
}

function ScopedLibraryScreen() {
	const router = useRouter();
	const cache = useQueryClient();
	const params = useLocalSearchParams<{ select?: string; q?: string; state?: string }>();
	// Storyboard flows reach the load error with `state=error`.
	const loadError = STORYBOARD && params.state === "error";
	const query = typeof params.q === "string" ? params.q : "";
	const documents = useDocuments(query ? { q: query } : undefined);
	const trash = useDocuments({ trashed: true });
	const archived = useArchive();
	const archiveDocument = useArchiveDocument();
	const now = clockNow();
	const { backend } = useDataBackend();
	const open = useOpenDocument();
	const trashDocument = useTrashDocument();
	const rowMotion = useRowMotion();
	const actions = useDocumentActions();
	const [tagging, setTagging] = useState(false);
	const [tags, setTags] = useState("");
	const [batching, setBatching] = useState(false);
	const [batchError, setBatchError] = useState<string>();
	const [selecting, setSelecting] = useState(params.select === "1");
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [failedSwipes, setFailedSwipes] = useState<Record<string, number>>({});
	const toggle = (id: string) =>
		setSelected((ids) => {
			const next = new Set(ids);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	const renderRow = (document: Document, last: boolean) => {
		const key = documentKey(document);
		let secondary = documentDetail(document, now);
		// Fixture lacks these edited dates and the linked-job baseline drawn in D1.
		if (backend.kind === "fake") {
			if (document.id === "resume-lead") secondary = t`Edited 3 Oct`;
			if (document.id === "resume-lumen") secondary = t`Edited yesterday · For Lumen`;
			if (document.id === "letter-1") secondary = t`Edited 30 Oct`;
		}
		const row = (
			<ListRow
				{...(selecting
					? ({ accessibilityRole: "checkbox", accessibilityState: { checked: selected.has(key) } } as const)
					: {})}
				wrapTitle
				wrapSecondary
				title={document.name}
				secondary={secondary}
				leading={
					selecting ? (
						<Checkbox value={selected.has(key)} interactive={false} />
					) : (
						<DocumentThumbnail document={document} />
					)
				}
				trailing={selecting ? null : "caret"}
				last={last}
				onPress={() => (selecting ? !batching && toggle(key) : void open(document))}
				onLongPress={
					selecting ? undefined : () => router.push(`/documents/${document.id}/actions?type=${document.type}`)
				}
				testID={`document-${document.id}`}
			/>
		);
		return (
			<Animated.View
				exiting={rowMotion.foldOut}
				{...(rowMotion.layoutShift ? { layout: rowMotion.layoutShift } : {})}
				style={{ overflow: "hidden" }}
			>
				{selecting ? (
					row
				) : (
					<SwipeRow
						rowId={`${document.type}:${document.id}:${failedSwipes[document.id] ?? 0}`}
						start={{
							key: "trash",
							label: t`Move to Trash`,
							icon: "trash",
							tone: "danger",
							onCommit: () => {
								void trashDocument(document, true).then((done) => {
									if (!done)
										setFailedSwipes((failures) => ({ ...failures, [document.id]: (failures[document.id] ?? 0) + 1 }));
								});
							},
						}}
					>
						{row}
					</SwipeRow>
				)}
			</Animated.View>
		);
	};
	const visible = !loadError && documents.data?.length ? documents.data : undefined;
	const sections = useMemo(() => {
		if (!visible) return [];
		const resumes: Document[] = [];
		const letters: Document[] = [];
		for (const doc of visible) (doc.type === "resume" ? resumes : letters).push(doc);
		return [
			{
				key: "resumes",
				heading: <SectionHeading title={t`Resumes`} count={String(resumes.length)} first />,
				items: resumes,
			},
			{
				key: "letters",
				heading: <SectionHeading title={t`Cover letters`} count={String(letters.length)} />,
				items: letters,
			},
		].filter((section) => section.items.length > 0);
	}, [visible]);

	// Keep actions within reach even in a library that spans hundreds of screens.
	const chosen = useMemo(
		() => (selected.size && visible ? visible.filter((item) => selected.has(documentKey(item))) : []),
		[visible, selected],
	);
	const finish = () => {
		setSelecting(false);
		setSelected(new Set());
	};
	const moveChosen = async (move: typeof archiveDocument) => {
		if (batching || !chosen.length) return;
		setBatching(true);
		try {
			const failed = new Set<string>();
			for (const doc of chosen) {
				if (!(await move(doc, true, false))) failed.add(documentKey(doc));
			}
			if (failed.size < chosen.length) {
				haptic("light");
				await cache.invalidateQueries();
			}
			setSelected(failed);
			if (!failed.size) setSelecting(false);
		} finally {
			setBatching(false);
		}
	};
	const download = async () => {
		if (batching || !chosen.length) return;
		setBatching(true);
		try {
			const directory = await Directory.pickDirectoryAsync();
			await downloadDocuments(chosen, "pdf", directory, new AbortController().signal);
			showToast({ message: t`Saved to Files` });
		} catch {
			setBatchError(t`Couldn't download every document. Completed files are kept. Try again.`);
		} finally {
			setBatching(false);
		}
	};
	const disabled = batching || !chosen.length;
	const tools = selecting ? (
		<FooterBar inset={false}>
			<View
				style={{
					flex: 1,
					flexDirection: "row",
					alignItems: "center",
					justifyContent: "space-between",
					flexWrap: "wrap",
				}}
			>
				<View>
					<TextLink label={t`Done`} onPress={batching ? undefined : finish} />
				</View>
				<Text variant="ui" accessibilityLiveRegion="polite">
					{chosen.length}
				</Text>
				<IconButton icon="tag" label={t`Tags`} disabled={disabled} onPress={() => setTagging(true)} />
				<IconButton icon="download-simple" label={t`Download`} disabled={disabled} onPress={() => void download()} />
				<IconButton
					icon="archive"
					label={t`Archive`}
					disabled={disabled}
					onPress={() => void moveChosen(archiveDocument)}
				/>
				<IconButton
					icon="trash"
					color="dangerText"
					label={t`Move to Trash`}
					disabled={disabled}
					onPress={() => void moveChosen(trashDocument)}
				/>
			</View>
		</FooterBar>
	) : null;
	const links =
		!selecting && visible ? (
			<View
				style={{
					paddingHorizontal: 24,
					paddingTop: 16,
					flexDirection: "row",
					flexWrap: "wrap",
					gap: 28,
					alignItems: "center",
				}}
			>
				<TextLink label={t`Select`} icon="check-square" color="ink3" onPress={() => setSelecting(true)} />
				<TextLink
					label={t`Trash · ${trash.data?.length ?? 0}`}
					icon="trash"
					color="ink3"
					onPress={() => router.push("/trash")}
				/>
			</View>
		) : null;
	const long = !!visible && visible.length > 6;
	const footer = (
		<>
			{long ? null : links}
			{/* Remains reachable after archiving the last live document. */}
			{archived.data?.length ? (
				<View style={{ paddingHorizontal: 24, paddingTop: 16 }}>
					<TextLink
						label={t`Archive · ${archived.data.length}`}
						icon="archive"
						color="ink3"
						onPress={() => router.push("/archive")}
					/>
				</View>
			) : null}
		</>
	);

	return (
		<>
			<TabScreen
				list={{ sections, renderRow, keyOf: documentKey, footer }}
				footer={tools}
				title={t`Documents`}
				avatar={<AccountAvatar />}
				refreshing={documents.isRefetching && !documents.isPlaceholderData}
				onRefresh={() => {
					void documents.refetch();
				}}
				actions={
					<>
						<IconButton icon="magnifying-glass" label={t`Search`} onPress={() => router.push("/search")} />
						<IconButton icon="plus" label={t`New`} onPress={() => router.push("/new")} />
					</>
				}
			>
				{long ? links : null}
				{batchError ? (
					<CollectionState message={batchError} action={t`Dismiss`} onPress={() => setBatchError(undefined)} />
				) : null}
				{documents.isError || loadError ? (
					<CollectionState
						message={t`Couldn't load your documents. Try again.`}
						action={t`Retry`}
						onPress={() => {
							void documents.refetch();
						}}
					/>
				) : null}
				{loadError ? null : documents.isPending ? (
					<>
						<SectionHeading title={t`Resumes`} first />
						<DocumentPlaceholders />
						<SectionHeading title={t`Cover letters`} />
						<DocumentPlaceholders count={2} />
					</>
				) : !visible && !documents.isError ? (
					<CollectionState
						message={query ? t`No matching documents` : t`Import or create a resume`}
						action={query ? t`Clear filters` : t`New`}
						onPress={() => (query ? router.replace("/documents") : router.push("/new"))}
					/>
				) : null}
			</TabScreen>
			<Dialog
				open={tagging}
				onClose={() => setTagging(false)}
				title={t`Tags`}
				actions={[
					{
						label: t`Save`,
						tone: "primary",
						onPress: () => {
							const parsed = parseDocumentTags(tags);
							if (!parsed || batching) return;
							setBatching(true);
							void actions
								.batchTags(chosen.map((doc) => ({ id: doc.id, type: doc.type, tags: parsed })))
								.then(() => setTagging(false))
								.catch(() => setBatchError(t`Couldn't save your changes. Try again.`))
								.finally(() => setBatching(false));
						},
					},
					{ label: t`Cancel`, tone: "secondary", onPress: () => setTagging(false) },
				]}
			>
				<TextField label={t`Tags`} value={tags} onChangeText={setTags} />
			</Dialog>
		</>
	);
}
