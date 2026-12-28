import { t } from "@lingui/core/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useContext, useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { DockDocumentId } from "../shared/document";
import { useResume, useResumeStore, useLetter, useLetterStore, useDataBackend } from "@/data";
import { pageRenderer, type PageRenderRequest, type PageRenderResult } from "@/render/page-renderer";
import { Button, IconButton, Skeleton, Text } from "@/ui";

export function useDocumentId() {
	const { id } = useLocalSearchParams<{ id: string }>();
	const dock = useContext(DockDocumentId);
	return id ?? dock;
}
export function BuilderActions({ id }: { id: string }) {
	const router = useRouter();
	return (
		<>
			<IconButton icon="sparkle" label={t`Assistant`} onPress={() => router.push(`/builder/${id}/assistant`)} />
			<IconButton icon="dots-three" label={t`More`} onPress={() => router.push(`/builder/${id}/menu`)} />
		</>
	);
}
export function useBuilderDocument(id: string) {
	const draft = useResumeStore((s) => (s.document?.id === id ? s.document : null));
	const query = useResume(id, !draft);
	return {
		data: draft ?? query.data,
		isPending: !draft && query.isPending,
		isError: !draft && query.isError,
		refetch: query.refetch,
	};
}
export function useLetterDocument(id: string) {
	const draft = useLetterStore((s) => (s.document?.id === id ? s.document : null));
	const query = useLetter(id, !draft);
	return {
		data: draft ?? query.data,
		isPending: !draft && query.isPending,
		isError: !draft && query.isError,
		refetch: query.refetch,
	};
}

// Drafts are immutable. The in-memory key needs only their identity. The renderer hashes content once on disk.
const identities = new WeakMap<object, number>();
let nextIdentity = 1;
function identity(value: object | undefined) {
	if (!value) return 0;
	let number = identities.get(value);
	if (number === undefined) identities.set(value, (number = nextIdentity++));
	return number;
}

export const RENDER_SETTLE_MS = 800;
type LivePage = Pick<PageRenderRequest, "kind" | "id" | "revision" | "data" | "letter" | "output" | "page" | "fixture">;

export function useRenderedPage(live: LivePage | undefined) {
	const { scope, backend } = useDataBackend();
	const cache = useQueryClient();
	const focused = useIsFocused();
	const { kind, id, revision, data, letter, output = "all", page = 0 } = live ?? {};
	const fixture = backend.kind === "fake" ? live?.fixture : undefined;
	const document = useMemo(() => {
		if (!scope || !kind || !id || revision === undefined) return;
		return { scope, kind, id, revision, ...(data ? { data } : {}), ...(letter ? { letter } : {}) };
	}, [scope, kind, id, revision, data, letter]);

	// Open and page turns are immediate. Debounce edits only, never an account or document switch.
	const [settled, setSettled] = useState(document);
	const [wasFocused, setWasFocused] = useState(focused);
	if (wasFocused !== focused) setWasFocused(focused);
	const switched = settled?.scope !== scope || settled?.id !== id || settled?.kind !== kind;
	// Returning from the editor should never start a request for the draft we left behind.
	const immediate = switched || (focused && !wasFocused);
	const current = immediate ? document : settled;
	if (immediate && settled !== document) setSettled(document);
	useEffect(() => {
		if (!focused || current === document) return;
		const timer = setTimeout(() => setSettled(document), RENDER_SETTLE_MS);
		return () => clearTimeout(timer);
	}, [current, document, focused]);

	const key = [scope, "document-page", kind, id, current?.revision, identity(current?.data ?? current?.letter)];
	return useQuery({
		queryKey: [...key, output, page, fixture],
		queryFn: () => {
			if (!current) throw new Error("No document to render.");
			return pageRenderer.render({
				kind: current.kind,
				id: current.id,
				revision: current.revision,
				...(current.data ? { data: current.data } : {}),
				...(current.letter ? { letter: current.letter } : {}),
				output,
				page,
				...(fixture ? { fixture } : {}),
			});
		},
		enabled: focused && !!current,
		retry: 3,
		gcTime: 30_000,
		meta: { persist: false },
		placeholderData: (previous, query) => {
			if (!current) return;
			if (
				query?.queryKey[0] === scope &&
				query.queryKey[2] === kind &&
				query.queryKey[3] === id &&
				query.queryKey[6] === output
			)
				return previous;
			// Keep the editor band visible through the transition until the first full-resolution page is ready.
			if (output === "page" && page === 0 && !fixture)
				return cache.getQueryData<PageRenderResult>([...key, "thumbnail", 0, undefined]);
		},
	});
}

export function DocumentState({
	loading,
	error,
	retry,
	height = 156,
}: {
	loading: boolean;
	error: boolean;
	retry: () => void;
	height?: number;
}) {
	if (loading)
		return (
			<View style={{ margin: 24 }}>
				<Skeleton height={height} />
			</View>
		);
	if (error)
		return (
			<View accessibilityRole="alert" style={{ margin: 24, gap: 12 }}>
				<Text color="dangerText">{t`Couldn't load this document. Try again.`}</Text>
				<Button label={t`Try again`} onPress={retry} />
			</View>
		);
	return null;
}
