import { t } from "@lingui/core/macro";
import { useIsFocused, useLocalSearchParams } from "expo-router";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useBuilderDocument, useDocumentId, useLetterDocument, DocumentState } from "../share/document";
import { deliverExport, deliverExports, prepareExport, type ExportFormat } from "./export-file";
import { differsOnlyInFileName, resumeExportName, savedResumeFileName } from "./export-model";
import { useConnectivity, useDataBackend, useLetterStore, useResumeStore, useResume } from "@/data";
import { STORYBOARD } from "@/dev/storyboard/harness";
import {
	Button,
	FooterBar,
	ListRow,
	Radio,
	Form,
	TextField,
	SheetScreen,
	SheetScrollView,
	PushScreen,
	Text,
	Spinner,
	TextLink,
	haptic,
	showToast,
} from "@/ui";

/**
 * The text format's row title. The app exports Markdown, as the web app does; the storyboard names that row "Plain
 * text", so the storyboard variant shows the drawn word while real use says what the file is.
 */
const textFormatLabel = () => (STORYBOARD ? t`Plain text` : t`Markdown`);

function ExportContent({ letter = false }: { letter?: boolean }) {
	const id = useDocumentId();
	const resume = useBuilderDocument(letter ? "" : id);
	const coverLetter = useLetterDocument(letter ? id : "");
	const query = letter ? coverLetter : resume;
	const document = query.data;
	const linkedResume = useResume(coverLetter.data?.sourceResumeId ?? "");
	// The server's copy, without this device's unsaved edits.
	const savedResume = useResume(letter ? "" : id);
	const [pair, setPair] = useState(false);
	const kind = letter ? "letter" : "resume";
	const [format, setFormat] = useState<ExportFormat>("pdf");
	const [more, setMore] = useState(false);
	const [name, setName] = useState<string>();
	// Each visit to the file name field is one undo step.
	const fileNameVisit = useRef(0);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const focused = useIsFocused();
	// Offline, only PDF and JSON are made on the device (storyboard flows: `preset=offline`).
	const { preset } = useLocalSearchParams<{ preset?: string }>();
	const offline = useConnectivity().offline || (STORYBOARD && preset === "offline");
	const guest = useDataBackend().backend.kind === "guest";
	const needsServer = (id: string) =>
		(offline && id !== "pdf" && id !== "json") || (guest && (id === "docx" || id === "odt"));
	const resumeDraft = useResumeStore();
	const letterDraft = useLetterStore();
	const generatedName = document
		? `${"data" in document ? document.data.basics.name : document.style.basics.name} ${letter ? "Cover Letter" : "Resume"}`
		: "";
	// A resume keeps its file name with its data, so an edited one is there next time and on the web.
	const resumeData = letter
		? undefined
		: resumeDraft.document?.id === id
			? resumeDraft.document.data
			: resume.data?.data;
	const fileName = name ?? resumeExportName(resumeData?.metadata.fileName, generatedName);
	// A locked resume can't be edited: like a letter's, its typed name lasts only for this export.
	const locked = !letter && (resumeDraft.document?.id === id ? resumeDraft.locked : (resume.data?.isLocked ?? false));
	const keepsName = !letter && !locked;
	const changeName = (next: string) => {
		setName(next);
		if (!keepsName || resumeDraft.document?.id !== id) return;
		resumeDraft.update(
			(d) => {
				d.metadata.fileName = savedResumeFileName(next, generatedName);
			},
			{ coalesceKey: `metadata.fileName:${fileNameVisit.current}`, sameStep: true },
		);
	};
	const exportFile = async (save: boolean) => {
		if (!document || busy) return;
		setBusy(true);
		setError("");
		try {
			const draft = letter ? letterDraft : resumeDraft;
			// A pending name change is safe. Never export stale content from a saved server revision.
			const needsSavedContent = format === "pdf" || format === "docx" || format === "odt";
			let source: typeof document | null = null;
			if (draft.document?.id === id) {
				await draft.flush();
				const state = letter ? useLetterStore.getState() : useResumeStore.getState();
				const pending = useResumeStore.getState().document;
				if (
					!letter &&
					state.status !== "saved" &&
					needsSavedContent &&
					pending?.id === id &&
					savedResume.data &&
					differsOnlyInFileName(pending.data, savedResume.data.data)
				)
					source = savedResume.data;
				else if (state.status !== "saved" && needsSavedContent)
					throw new Error("Save your changes before exporting the page.");
			}
			const current = letter ? useLetterStore.getState().document : useResumeStore.getState().document;
			const file = await prepareExport(
				source ?? (current?.id === id ? current : document),
				kind,
				format,
				letter ? fileName : resumeExportName(fileName, generatedName),
			);
			if (pair) {
				if (!linkedResume.data) throw new Error("Choose a linked resume first.");
				const resumeFile = await prepareExport(
					linkedResume.data,
					"resume",
					"pdf",
					resumeExportName(linkedResume.data.data.metadata.fileName, `${linkedResume.data.data.basics.name} Resume`),
				);
				await deliverExports([resumeFile, file], save);
				if (save) showToast({ message: t`Downloaded your resume and this letter` });
			} else await deliverExport(file, save);
			if (save && focused) haptic("success");
		} catch {
			setError(t`Download failed. Try again.`);
			if (focused) haptic("error");
		} finally {
			setBusy(false);
		}
	};
	const footer = (
		<FooterBar bg={letter ? "bg" : "raised"} divider={false} inset={letter}>
			<Button
				label={busy ? t`Preparing…` : t`Save to Files`}
				size="lg"
				grow
				leading={busy ? <Spinner /> : undefined}
				disabled={busy || !document || needsServer(format)}
				onPress={() => void exportFile(true)}
			/>
			<Button
				label={t`Share`}
				size="lg"
				grow
				tone="primary"
				disabled={busy || !document || needsServer(format)}
				onPress={() => void exportFile(false)}
			/>
		</FooterBar>
	);
	const body = (
		<View style={letter ? null : { paddingTop: 8 }}>
			<DocumentState loading={query.isPending} error={query.isError} retry={() => void query.refetch()} />
			{/* Above the formats, so it shows without scrolling the fixed-height sheet. */}
			{error && (
				<View accessibilityRole="alert" style={{ marginHorizontal: 24, marginBottom: 8, gap: 8 }}>
					<Text color="dangerText">{error}</Text>
					{format !== "pdf" && (
						<Button
							label={t`Download PDF instead`}
							onPress={() => {
								setError("");
								setFormat("pdf");
							}}
						/>
					)}
				</View>
			)}
			{letter && (
				<>
					<ListRow
						title={t`Letter only`}
						onPress={() => {
							if (pair) haptic("selection");
							setPair(false);
						}}
						leading={<Radio selected={!pair} interactive={false} />}
					/>
					<ListRow
						title={t`Resume + letter · 2 files`}
						disabled={!linkedResume.data}
						onPress={() => {
							if (!pair) haptic("selection");
							setPair(true);
							setFormat("pdf");
						}}
						leading={<Radio selected={pair} interactive={false} />}
					/>
				</>
			)}
			{(
				[
					{ id: "pdf", label: t`PDF`, reason: t`Best for applying` },
					{ id: "docx", label: t`Word`, reason: t`For portals that ask for it` },
					{ id: "md", label: textFormatLabel(), reason: t`For pasting into forms` },
					{ id: "json", label: t`JSON backup`, reason: t`Imports back into Reactive Resume` },
					...(more ? [{ id: "odt", label: t`OpenDocument`, reason: t`For editable documents` }] : []),
				] as const
			).map((item) => (
				<ListRow
					key={item.id}
					title={item.label}
					secondary={needsServer(item.id) ? t`Connect to make this format.` : item.reason}
					disabled={needsServer(item.id)}
					last={item.id === (more ? "odt" : "json")}
					leading={<Radio selected={format === item.id} interactive={false} />}
					onPress={() => {
						if (format !== item.id) {
							haptic("selection");
							setFormat(item.id as ExportFormat);
							setPair(false);
						}
					}}
					accessibilityRole="radio"
					accessibilityState={{ checked: format === item.id }}
				/>
			))}
			<View style={{ paddingHorizontal: 24, height: 44, justifyContent: "center" }}>
				<TextLink label={t`More formats`} icon={more ? "caret-up" : "caret-down"} onPress={() => setMore(!more)} />
			</View>
			{/* The file name sits 16 dp under More formats (B14), not a form's usual 24. */}
			<View style={{ marginTop: -8 }}>
				<Form>
					<TextField
						label={t`File name`}
						value={fileName}
						onChangeText={changeName}
						onFocus={() => fileNameVisit.current++}
						// A resume's name lives in its draft, so after editing the field follows it (and Undo) again.
						onBlur={() => {
							if (keepsName) setName(undefined);
						}}
						suffix={`.${format}`}
					/>
				</Form>
			</View>
		</View>
	);
	return letter ? (
		<PushScreen title={t`Export`} docked footer={footer}>
			{body}
		</PushScreen>
	) : (
		<SheetScreen title={t`Other formats`} height={620} footer={footer}>
			{/* With More formats open the list outgrows the fixed-height sheet: scroll to the file name. */}
			<SheetScrollView>{body}</SheetScrollView>
		</SheetScreen>
	);
}
export function DownloadScreen() {
	return <ExportContent />;
}
export function LetterExportScreen() {
	return <ExportContent letter />;
}
