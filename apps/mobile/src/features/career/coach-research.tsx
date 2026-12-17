import type { RouterOutput } from "@/api/client";
import { t } from "@lingui/core/macro";
import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { agentApprovalRequests } from "@reactive-resume/ai/tools/agent-tool-contracts";
import { canRetryWebSearch } from "@reactive-resume/ai/types";
import { useDataBackend, useResource } from "@/data";
import { Button, Card, ContextChip, Text } from "@/ui";

export type CoachMessage = RouterOutput["agent"]["threads"]["get"]["messages"][number];

export function useCoachResearch(provider: RouterOutput["aiProviders"]["list"][number] | undefined) {
	const router = useRouter();
	const { backend } = useDataBackend();
	const [selected, setSelected] = useState(false);
	const available = backend.kind === "real" && !!provider;
	const status = useResource("webAccess", {}, available);
	const eligible = available && canRetryWebSearch(provider, status.data?.testResult?.search.error);
	const capabilities = useResource("aiCapabilities", {}, eligible);
	const fallback = eligible && capabilities.data?.nativeWebSearch === 1;
	const canSearch = available && (status.data?.search === true || fallback);
	const enabled = selected && canSearch;

	if (!available) return { enabled: false, chip: null };
	if (canSearch)
		return {
			enabled,
			chip: enabled ? (
				<ContextChip label={t`Web research`} icon="globe-simple" onRemove={() => setSelected(false)} />
			) : (
				<Button label={t`Web research`} tone="ghost" onPress={() => setSelected(true)} />
			),
		};
	if (status.isPending || (eligible && capabilities.isPending))
		return { enabled: false, chip: <Button label={t`Web research`} disabled /> };
	const retry = status.isError ? status.refetch : eligible && capabilities.isError ? capabilities.refetch : null;
	return {
		enabled: false,
		chip: retry ? (
			<Button label={t`Web research · Retry`} tone="ghost" onPress={() => void retry()} />
		) : (
			<Button label={t`Web research · Set up`} tone="ghost" onPress={() => router.push("/settings/ai")} />
		),
	};
}

/** A search can only continue from the server's latest saved request. A text reply is never an approval. */
export function SearchApproval({
	message,
	onRespond,
}: {
	message: CoachMessage;
	onRespond: (answer: CoachMessage) => void;
}) {
	const [decisions, setDecisions] = useState<ReadonlyMap<string, boolean>>(new Map());
	const parts = message.parts
		.slice(message.parts.findLastIndex((part) => part.type === "step-start") + 1)
		.filter(
			(part) => part.type === "tool-search_web" && part.state === "approval-requested" && !part.approval?.isAutomatic,
		);
	const requests = agentApprovalRequests({ ...message, parts }).filter((request) => request.kind === "search");
	const pending = requests.find((request) => !decisions.has(request.id));
	// Never reuse one decision for two queries, even if a saved response has malformed approval IDs.
	if (message.role !== "assistant" || !pending || new Set(requests.map((request) => request.id)).size !== parts.length)
		return null;
	const decide = (approved: boolean) => {
		const next = new Map(decisions).set(pending.id, approved);
		if (requests.some((request) => !next.has(request.id))) {
			setDecisions(next);
			return;
		}
		onRespond({
			id: message.id,
			role: "assistant",
			parts: parts.flatMap<CoachMessage["parts"][number]>((part) => {
				if (part.type !== "tool-search_web" || part.state !== "approval-requested") return [];
				const decision = next.get(part.approval.id);
				if (decision === undefined) return [];
				return [{ ...part, state: "approval-responded", approval: { ...part.approval, approved: decision } }];
			}),
		});
	};
	return (
		<Card padding={16} gap={12}>
			<Text variant="body">{t`Send this exact query to your web search provider?`}</Text>
			<Text variant="body">{pending.text}</Text>
			<Text
				variant="small"
				color="ink2"
			>{t`If web access rejects its key or quota, this AI connection may retry the search using its own search service. This can add AI requests and charges.`}</Text>
			<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
				<Button label={t`Search the web`} tone="primary" onPress={() => decide(true)} />
				<Button label={t`Skip`} onPress={() => decide(false)} />
			</View>
		</Card>
	);
}
