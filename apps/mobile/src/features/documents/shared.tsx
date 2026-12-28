import type { PageRenderResult } from "@/render/page-renderer";
import { t } from "@lingui/core/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { View } from "react-native";
import { documentHref, type Document } from "./model";
import { getAccountScope } from "@/auth/session";
import { archive, moveToTrash, restore, unarchive, useAccount, useDataBackend } from "@/data";
import { STORYBOARD } from "@/dev/storyboard/harness";
import { AvatarButton, Button, HeroSource, DocThumb, Page, prepareHero, showToast, haptic, Skeleton, Text } from "@/ui";

export function AccountAvatar() {
	const account = useAccount();
	const router = useRouter();
	const initials = (account.data?.name ?? "")
		.split(/\s+/)
		.map((part) => part[0])
		.slice(0, 2)
		.join("");
	return <AvatarButton initials={initials} label={t`Settings`} onPress={() => router.push("/settings")} />;
}

type DocumentThumbnailProps = { document: Document };
export function DocumentThumbnail({ document }: DocumentThumbnailProps) {
	return (
		<HeroSource id={`page-${document.id}`}>
			<DocThumb letter={document.type === "letter"} />
		</HeroSource>
	);
}

export function useOpenDocument() {
	const router = useRouter();
	const cache = useQueryClient();
	const { scope } = useDataBackend();
	return async (document: Document) => {
		if (getAccountScope() !== scope) return;
		// A list row shows a glyph. Reuse a warm page for the transition, but never fetch or print a resume on mount.
		if (document.type === "resume") {
			const cached = cache.getQueriesData<PageRenderResult>({
				queryKey: [scope, "document-page", "resume", document.id, document.updatedAt.toISOString()],
			});
			const page = cached.find(([, result]) => result?.pages[0]?.index === 0 && !result.stale)?.[1]?.pages[0];
			const source = STORYBOARD
				? require("../../../assets/fixtures/page-resume-B1.png")
				: page
					? { uri: page.uri }
					: undefined;
			if (source)
				await prepareHero(`page-${document.id}`, ({ width, height }) => (
					<Page source={source} width={width} height={height} shadow={false} />
				));
		}
		if (getAccountScope() !== scope) return;
		router.push(documentHref(document));
	};
}

export function useTrashDocument() {
	const cache = useQueryClient();
	const { scope } = useDataBackend();
	return async (document: Document, swipe = false, refresh = true): Promise<boolean> => {
		if (!scope || getAccountScope() !== scope) return false;
		const ref = { type: document.type, id: document.id };
		try {
			await moveToTrash(ref);
			if (getAccountScope() !== scope) return false;
			if (!swipe) haptic("light");
			if (refresh) await cache.invalidateQueries();
			showToast({
				message: t`“${document.name}” moved to Trash`,
				action: {
					label: t`Undo`,
					onPress: () => {
						if (getAccountScope() !== scope) return;
						void restore(ref)
							.then(() => cache.invalidateQueries())
							.catch(() => showToast({ message: t`Couldn't restore the document. Try again.` }));
					},
				},
			});
			return true;
		} catch {
			if (getAccountScope() !== scope) return false;
			haptic("error");
			showToast({ message: t`Couldn't move the document to Trash. Try again.` });
			return false;
		}
	};
}

/** Archive at once, locked documents included; the toast offers Undo. */
export function useArchiveDocument() {
	const cache = useQueryClient();
	const { scope } = useDataBackend();
	return async (document: Document, swipe = false, refresh = true): Promise<boolean> => {
		if (!scope || getAccountScope() !== scope) return false;
		const ref = { type: document.type, id: document.id };
		try {
			const { archived } = await archive(ref);
			if (getAccountScope() !== scope) return false;
			if (!swipe) haptic("light");
			if (refresh) await cache.invalidateQueries();
			if (getAccountScope() !== scope) return false;
			// Already archived elsewhere: nothing of ours to undo.
			if (!archived) {
				showToast({ message: t`“${document.name}” was already archived` });
				return true;
			}
			showToast({
				message: t`“${document.name}” archived`,
				action: {
					label: t`Undo`,
					onPress: () => {
						if (getAccountScope() !== scope) return;
						void unarchive(ref)
							.then(() => cache.invalidateQueries())
							.catch(() => showToast({ message: t`Couldn't unarchive the document. Try again.` }));
					},
				},
			});
			return true;
		} catch {
			if (getAccountScope() !== scope) return false;
			haptic("error");
			showToast({ message: t`Couldn't archive the document. Try again.` });
			return false;
		}
	};
}

type DocumentPlaceholdersProps = { count?: number };
export function DocumentPlaceholders({ count = 3 }: DocumentPlaceholdersProps) {
	return (
		<View style={{ paddingHorizontal: 24 }}>
			{Array.from({ length: count }, (_, index) => (
				<View key={index} style={{ height: 75, flexDirection: "row", gap: 16, alignItems: "center" }}>
					<Skeleton width={36} height={50} />
					<View style={{ flex: 1, gap: 2 }}>
						<Skeleton height={24} />
						<Skeleton height={20} />
					</View>
				</View>
			))}
		</View>
	);
}

type CollectionStateProps = {
	message: string;
	action?: string | undefined;
	onPress?: (() => void) | undefined;
};
export function CollectionState({ message, action, onPress }: CollectionStateProps) {
	return (
		<View style={{ margin: 24, gap: 20 }} accessibilityLiveRegion="polite">
			<Text variant="body" color="ink3">
				{message}
			</Text>
			{action ? <Button label={action} onPress={onPress} /> : null}
		</View>
	);
}
