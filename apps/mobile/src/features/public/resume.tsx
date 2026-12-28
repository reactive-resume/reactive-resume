import { t } from "@lingui/core/macro";
import { useQuery } from "@tanstack/react-query";
import { Directory, File } from "expo-file-system";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Image, ScrollView, Share, View } from "react-native";
import { getResumeExportData } from "@reactive-resume/resume/export-sections";
import { buildMarkdown } from "@reactive-resume/resume/markdown";
import { PageNavigation, PageReader } from "../documents/page-reader";
import { getServer } from "@/auth/session";
import { usePublicResume, useDataBackend, useAccount } from "@/data";
import { pageRenderer } from "@/render/page-renderer";
import { Button, FooterBar, IconButton, PushScreen, Text, haptic } from "@/ui";

export function PublicResumeScreen() {
	// Storyboard flows view the link as its owner with `as=owner` (the fixture account's username differs from "alex").
	const { username, slug, as } = useLocalSearchParams<{ username: string; slug: string; as?: string }>();
	const query = usePublicResume({ username, slug });
	const account = useAccount();
	const router = useRouter();
	const { backend, scope, generation } = useDataBackend();
	const fake = backend.kind === "fake";
	const owner = fake ? as === "owner" : account.data?.username === username;
	const [index, setIndex] = useState(0);
	const [failed, setFailed] = useState(false);
	const [reading, setReading] = useState(false);
	const [saving, setSaving] = useState(false);
	const resume = query.isError ? undefined : query.data;
	const fixture = fake ? Image.resolveAssetSource(require("../../../assets/fixtures/page-public-full.png")) : undefined;
	const key = [scope, "document-page", "public", username, slug, resume?.id, query.dataUpdatedAt, generation];
	const preview = useQuery({
		queryKey: [...key, index],
		enabled: !!resume && !reading && !fake,
		meta: { persist: false },
		gcTime: 30_000,
		placeholderData: (previous, entry) =>
			entry && key.every((value, i) => value === entry.queryKey[i]) ? previous : undefined,
		queryFn: () => {
			if (!resume) throw new Error("No public resume.");
			return pageRenderer.render({
				kind: "resume",
				id: resume.id,
				// The renderer hashes the redacted data. Don't retain another copy in the revision.
				revision: "public",
				data: resume.data,
				public: true,
				publicPath: { username, slug },
				fixture: "page-public-full",
				output: "page",
				page: index,
			});
		},
	});
	const rendered = preview.data;
	if (rendered && !preview.isPlaceholderData && index >= rendered.pageCount) setIndex(rendered.pageCount - 1);
	const text = useMemo(
		() => (reading && resume ? buildMarkdown(getResumeExportData(resume.data, "resume")) : ""),
		[reading, resume],
	);
	const url = `${getServer()}/${encodeURIComponent(username)}/${encodeURIComponent(resume?.slug ?? slug)}`;
	const save = async () => {
		if (!resume || saving) return;
		setSaving(true);
		try {
			const printable = fake ? (await preview.refetch()).data : rendered;
			if (!printable || printable.stale) throw new Error("No current PDF");
			const directory = await Directory.pickDirectoryAsync();
			const target = new File(directory, `${slug.replace(/[^a-z0-9-]/gi, "-") || "resume"}.pdf`);
			if (target.exists) throw new Error("File already exists.");
			await new File(printable.pdfFile).copy(target);
			if (!target.exists || target.size === 0) throw new Error("File was not saved.");
			haptic("success");
		} catch {
			setFailed(true);
		} finally {
			setSaving(false);
		}
	};
	return (
		<PushScreen
			back="none"
			bg="sunken"
			scroll={false}
			barCenter={<Text variant="topBarTitle">{fake ? "rx.cv/alex" : `${username}/${resume?.slug ?? slug}`}</Text>}
			barEnd={
				<>
					{owner && resume ? <Button label={t`Edit`} onPress={() => router.push(`/builder/${resume.id}`)} /> : null}
					<IconButton
						icon="share-network"
						label={t`Share`}
						onPress={() => void Share.share({ url, message: url }).catch(() => setFailed(true))}
					/>
				</>
			}
			footer={
				resume?.showDownloadButtons ? (
					<FooterBar>
						<Button
							label={t`Download PDF`}
							icon="download-simple"
							size="lg"
							tone="primary"
							grow
							disabled={(!fake && (!rendered || rendered.stale)) || saving}
							onPress={() => void save()}
						/>
					</FooterBar>
				) : undefined
			}
		>
			{owner && resume ? (
				<Text variant="ui" color="ink2" style={{ textAlign: "center", paddingHorizontal: 16, paddingBottom: 4 }}>
					{t`This is how visitors see it`}
				</Text>
			) : null}
			{query.isError ? (
				<View style={{ padding: 24, gap: 20 }}>
					<Text variant="body">
						{query.error && "code" in query.error && query.error.code === "NEED_PASSWORD"
							? t`This resume is password protected. Open its public link in your browser to enter the password.`
							: t`This resume isn't shared right now.`}
					</Text>
					<Button label={t`Try again`} onPress={() => void query.refetch()} />
				</View>
			) : (
				<PageReader
					page={
						fixture?.width && fixture.height
							? { uri: fixture.uri, width: fixture.width, height: fixture.height, index: 0 }
							: rendered?.pages[0]
					}
					hasFooter={!!resume?.showDownloadButtons}
					toggleText={() => setReading(!reading)}
					text={
						reading ? (
							<ScrollView contentContainerStyle={{ padding: 24 }}>
								<Text variant="prose">{text}</Text>
							</ScrollView>
						) : null
					}
					panel={
						<>
							{preview.isError ? (
								<Button label={t`Try again`} onPress={() => void preview.refetch()} />
							) : rendered?.stale ? (
								<Text>{t`Offline. Showing the last saved page.`}</Text>
							) : null}
							{!reading && rendered && rendered.pageCount > 1 ? (
								<PageNavigation
									index={rendered.pages[0]?.index ?? 0}
									count={rendered.pageCount}
									onPage={setIndex}
									loading={preview.isFetching}
								/>
							) : null}
						</>
					}
				/>
			)}
			{failed ? (
				<Text
					variant="body"
					color="dangerText"
					style={{ paddingHorizontal: 24 }}
				>{t`Couldn't finish this. Try again.`}</Text>
			) : null}
		</PushScreen>
	);
}
