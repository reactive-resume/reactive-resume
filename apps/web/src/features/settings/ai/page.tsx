import type { SharingMode } from "@reactive-resume/ai/sharing";
import type { MemoryMode } from "@reactive-resume/schema/career";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { sharingModes } from "@reactive-resume/ai/sharing";
import { aiDestination } from "@reactive-resume/ai/types";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@reactive-resume/ui/components/dropdown-menu";
import { Icon } from "@reactive-resume/ui/components/icon";
import { useHasUsableAiProvider } from "../integrations/hooks/use-has-usable-ai-provider";
import { SettingsRow, SettingsSection, TextAction } from "../section";
import { ApiKeysSection } from "./api-keys";
import { ConnectedAppsSection } from "./connected-apps";
import { McpSection } from "./mcp";
import { ProvidersSection } from "./providers";
import { AiUsageSection } from "./usage";
import { WebAccessSection } from "./web-access";
import { useProfile } from "@/features/career/knowledge/preferences";
import { getAccountId } from "@/libs/auth/account-scope";
import { dataKindNoun, readSharing, resetSharing, saveSharingMode } from "@/libs/orpc/ai-sharing";

/** What the app's own AI features run on: connections, this week's use, web access, and what AI may use. */
export function AiSettings() {
	const { hasUsableProvider } = useHasUsableAiProvider();
	return (
		<>
			<ProvidersSection />
			{/* With no connection there is nothing to count. */}
			{hasUsableProvider && <AiUsageSection />}
			<WebAccessSection />
			<SettingsSection title={<Trans>What AI can use</Trans>}>
				<SharingSettings />
				<MemorySetting />
			</SettingsSection>
		</>
	);
}

/** How often this browser asks before data goes to an AI connection, and what it no longer asks about. */
export function SharingSettings() {
	const { providers } = useHasUsableAiProvider();
	const [account] = useState(getAccountId);
	const [{ mode, approvals }, setSharing] = useState(() => readSharing(account));
	if (!account) return null;
	const refresh = () => setSharing(readSharing(account));
	const modes: Record<SharingMode, { label: string; hint: string }> = {
		ask: { label: t`Always ask`, hint: t`You approve every request before anything is sent` },
		first: {
			label: t`First time only`,
			hint: t`Asks once for each kind of data and connection, and again if the connection changes`,
		},
		allow: {
			label: t`Always allow`,
			hint: t`Asks once for each new or changed connection. Schedules and connection tests still ask.`,
		},
	};
	const approved = providers.flatMap((provider) => {
		const approval = approvals[provider.id];
		return approval?.connection === aiDestination(provider) ? [{ provider, kinds: approval.kinds }] : [];
	});
	return (
		<>
			<SettingsRow title={<Trans>Ask before sending to AI</Trans>} description={modes[mode].hint}>
				<DropdownMenu>
					<DropdownMenuTrigger
						aria-label={`${t`Ask before sending to AI`}: ${modes[mode].label}`}
						className="flex items-center gap-1 rounded-xs text-[13px]/[18px] font-medium text-ink-2 hover:text-ink"
					>
						{modes[mode].label}
						<Icon name="caret-down" size={16} />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuRadioGroup
							value={mode}
							onValueChange={(value) => {
								saveSharingMode(account, value as SharingMode);
								refresh();
							}}
						>
							{sharingModes.map((value) => (
								<DropdownMenuRadioItem key={value} value={value}>
									{modes[value].label}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</SettingsRow>
			{/* Always ask ignores earlier approvals, so there is nothing to reset. */}
			{mode !== "ask" &&
				approved.map(({ provider, kinds }) => (
					<SettingsRow
						key={provider.id}
						title={provider.label}
						description={`${t`Sent before`}: ${kinds.map(dataKindNoun).join(", ")}`}
					>
						<TextAction
							aria-label={`${t`Reset`}: ${provider.label}`}
							onClick={() => {
								resetSharing(account, provider.id);
								refresh();
							}}
						>
							<Trans>Reset</Trans>
						</TextAction>
					</SettingsRow>
				))}
		</>
	);
}

/** What the coach may keep from your messages. The same setting is on Career › Knowledge. */
function MemorySetting() {
	const { profile, save } = useProfile();
	const modes: Record<MemoryMode, { label: string; hint: string }> = {
		ask: { label: t`Ask first`, hint: t`A new fact is saved to Knowledge only after you agree` },
		auto: { label: t`Automatically`, hint: t`The coach saves facts you state, and tells you. You can undo.` },
		off: { label: t`Never`, hint: t`The coach doesn't remember anything from your messages` },
	};
	// Never claim a privacy default that wasn't read from the saved setting.
	if (!profile) return null;
	const mode = profile.memoryMode;
	return (
		<SettingsRow title={<Trans>Remember facts from my messages</Trans>} description={modes[mode].hint}>
			<DropdownMenu>
				<DropdownMenuTrigger
					aria-label={t`Remember facts from my messages: ${modes[mode].label}`}
					className="flex items-center gap-1 rounded-xs text-[13px]/[18px] font-medium text-ink-2 hover:text-ink"
				>
					{modes[mode].label}
					<Icon name="caret-down" size={16} />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuRadioGroup value={mode} onValueChange={(value) => save({ memoryMode: value as MemoryMode })}>
						{(Object.keys(modes) as MemoryMode[]).map((value) => (
							<DropdownMenuRadioItem key={value} value={value}>
								{modes[value].label}
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
		</SettingsRow>
	);
}

/** What lets outside tools act as this account: API keys, connected applications and the MCP server. */
export function DeveloperSettings() {
	const { newKey } = useSearch({ from: "/dashboard/settings/developer" });
	return (
		<>
			<ApiKeysSection openNewKey={newKey ?? false} />
			<ConnectedAppsSection />
			<McpSection />
		</>
	);
}
