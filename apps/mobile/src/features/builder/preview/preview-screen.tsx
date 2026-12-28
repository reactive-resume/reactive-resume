import { t } from "@lingui/core/macro";
import { File } from "expo-file-system";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, ScrollView, View } from "react-native";
import { getResumeSectionTitle } from "@reactive-resume/pdf/section-title";
import { getResumeExportData } from "@reactive-resume/resume/export-sections";
import { buildMarkdown } from "@reactive-resume/resume/markdown";
import { PageNavigation, PageReader } from "../../documents/page-reader";
import { prepareExport, deliverExport } from "../download/export-file";
import { useBuilderDocument, useDocumentId, useRenderedPage, DocumentState } from "../share/document";
import { previewHeroId } from "../shared/page-band";
import { useResumeStore, useVersionActions, useVersionPreview } from "@/data";
import { STORYBOARD } from "@/dev/storyboard/harness";
import { PushScreen, Button, IconButton, Text, FooterBar, Spinner, flyBack, haptic, showToast } from "@/ui";

export function PreviewScreen({ version = false }: { version?: boolean }) {
	const id = useDocumentId();
	const router = useRouter();
	// Storyboard flows reach B18's states with `preset=updating` and `preset=offline`.
	const params = useLocalSearchParams<{ marker?: string; version?: string; name?: string; preset?: string }>();
	const [index, setIndex] = useState(0);
	const document = useBuilderDocument(version ? "" : id);
	// B15: a version's own page, and Restore this version.
	const versionPreview = useVersionPreview(version ? id : "", version ? (params.version ?? "") : "", index);
	const versionActions = useVersionActions();
	const [restoring, setRestoring] = useState(false);
	const restore = async () => {
		if (!params.version || restoring) return;
		setRestoring(true);
		try {
			const draft = useResumeStore.getState();
			if (draft.document?.id === id) await draft.flush();
			await versionActions.restoreResume({ resumeId: id, versionId: params.version });
			// The open draft takes the restored resume.
			if (useResumeStore.getState().document?.id === id) {
				await useResumeStore.getState().close();
				await useResumeStore.getState().open(id);
			}
			haptic("success");
			showToast({
				message: params.name
					? t`Restored “${params.name}”. Your previous state is saved as “Before restoring “${params.name}””.`
					: t`Restored. Your previous state is saved as “Before restore”.`,
			});
			router.dismissTo(`/builder/${id}`);
		} catch {
			setShareError(t`Couldn't restore this version. Try again.`);
			haptic("error");
		} finally {
			setRestoring(false);
		}
	};
	const page = useRenderedPage(
		!version && document.data
			? {
					kind: "resume",
					id,
					revision: document.data.updatedAt.toISOString(),
					data: document.data.data,
					fixture: "page-resume-full",
					output: "page",
					page: index,
				}
			: undefined,
	);
	const [asText, setAsText] = useState(false);
	const [shareError, setShareError] = useState("");
	useEffect(() => {
		let active = true;
		void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
			if (active) setAsText(enabled);
		});
		return () => {
			active = false;
		};
	}, []);
	const data = version ? versionPreview.version.data?.data : document.data?.data;
	const readable = useMemo(() => {
		if (!asText || !data) return [];
		const exported = getResumeExportData(data, "resume");
		return buildMarkdown(exported, (section) => getResumeSectionTitle(exported, section))
			.split("\n\n")
			.filter(Boolean);
	}, [asText, data]);
	const close = () => {
		if (!version && !asText) void flyBack(previewHeroId(id));
		router.back();
	};
	const shown = version ? versionPreview.preview : page;
	const current = shown.data?.pages[0];
	const count = shown.data?.pageCount ?? 1;
	if (shown.data && !shown.isPlaceholderData && index >= count) setIndex(count - 1);
	const share = async () => {
		try {
			if (version) {
				if (shown.data && !shown.data.stale) await deliverExport(new File(shown.data.pdfFile), false);
			} else if (document.data) {
				await deliverExport(
					await prepareExport(document.data, "resume", "pdf", `${document.data.data.basics.name} Resume`),
					false,
				);
			}
		} catch {
			setShareError(t`Download failed. Try again.`);
			haptic("error");
		}
	};
	const footer = version ? (
		<FooterBar>
			<Button label={t`Back to now`} onPress={close} grow size="lg" />
			<Button
				label={restoring ? t`Restoring…` : t`Restore this version`}
				disabled={restoring || !versionPreview.version.data}
				grow
				size="lg"
				tone="primary"
				onPress={() => void restore()}
			/>
		</FooterBar>
	) : params.marker ? (
		<FooterBar>
			<Button label={t`Review this issue`} onPress={() => router.push(`/builder/${id}/check`)} size="lg" block />
		</FooterBar>
	) : undefined;
	return (
		<PushScreen
			scroll={false}
			back="close"
			onBack={close}
			bg="sunken"
			barCenter={
				<PageNavigation
					count={count}
					index={current?.index ?? 0}
					onPage={asText ? undefined : setIndex}
					loading={shown.isFetching}
				/>
			}
			barEnd={
				<IconButton
					icon="share-network"
					label={t`Share PDF`}
					disabled={version ? !shown.data || shown.data.stale : !document.data}
					onPress={() => void share()}
				/>
			}
			footer={footer}
		>
			<PageReader
				page={current}
				hasFooter={!!footer}
				onDismiss={close}
				{...(!version ? { heroId: previewHeroId(id) } : {})}
				toggleText={() => setAsText(!asText)}
				text={
					asText && data ? (
						<ScrollView contentContainerStyle={{ padding: 24, gap: 16 }}>
							{readable.map((paragraph, i) => (
								<Text
									key={i}
									variant={/^#{1,6} /.test(paragraph) ? "sheetTitle" : "prose"}
									accessibilityRole={/^#{1,6} /.test(paragraph) ? "header" : undefined}
								>
									{paragraph.replace(/^#{1,6} /, "")}
								</Text>
							))}
						</ScrollView>
					) : null
				}
				panel={
					<>
						<DocumentState
							loading={false}
							error={shown.isError || (version ? versionPreview.version.isError : document.isError)}
							retry={() => {
								if (!data) void (version ? versionPreview.version.refetch() : document.refetch());
								else void shown.refetch();
							}}
						/>
						{shareError && (
							<Text color="dangerText" accessibilityRole="alert" style={{ marginHorizontal: 24 }}>
								{shareError}
							</Text>
						)}
						{((shown.isFetching && shown.data && !shown.isPlaceholderData) ||
							(STORYBOARD && params.preset === "updating")) && (
							<View style={{ flexDirection: "row", gap: 8, margin: 16 }}>
								<Spinner />
								<Text>{t`Updating…`}</Text>
							</View>
						)}
						{(shown.data?.stale || (STORYBOARD && params.preset === "offline")) && (
							<Text style={{ marginHorizontal: 24 }}>{t`Offline. Showing the last saved page.`}</Text>
						)}
					</>
				}
			/>
		</PushScreen>
	);
}
