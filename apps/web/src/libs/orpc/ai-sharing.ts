import type { DataKind, SharingApproval, SharingMode, SharingRequest } from "@reactive-resume/ai/sharing";
import { t } from "@lingui/core/macro";
import { addSharingApproval, DEFAULT_SHARING_MODE, isSharingMode } from "@reactive-resume/ai/sharing";

/** Kept per account in this browser, like the phone app keeps it per account on the device. */
const storageKey = (accountId: string) => `ai-sharing:${accountId}`;
type SharingSettings = {
	mode: SharingMode;
	approvals: Record<string, SharingApproval>;
	/** How many times each connection was reset, so an answer given before a reset, in any tab, isn't remembered after it. */
	resets?: Record<string, number>;
};

/** Unreadable storage falls back to asking: nothing counts as approved. */
export function readSharing(accountId: string | null): SharingSettings {
	try {
		const stored = JSON.parse((accountId && localStorage.getItem(storageKey(accountId))) || "{}");
		return {
			mode: isSharingMode(stored.mode) ? stored.mode : DEFAULT_SHARING_MODE,
			approvals: stored.approvals && typeof stored.approvals === "object" ? stored.approvals : {},
			...(stored.resets && typeof stored.resets === "object" ? { resets: stored.resets } : {}),
		};
	} catch {
		return { mode: DEFAULT_SHARING_MODE, approvals: {} };
	}
}

function write(accountId: string, settings: SharingSettings) {
	try {
		localStorage.setItem(storageKey(accountId), JSON.stringify(settings));
	} catch {
		// Without storage every request keeps asking.
	}
}

export const saveSharingMode = (accountId: string, mode: SharingMode) =>
	write(accountId, { ...readSharing(accountId), mode });

/** `asked` is the settings the person was asked under. */
export function rememberSharing(
	accountId: string,
	connectionId: string,
	request: SharingRequest,
	asked: SharingSettings,
) {
	const settings = readSharing(accountId);
	if (settings.resets?.[connectionId] !== asked.resets?.[connectionId]) return;
	const approval = addSharingApproval(settings.approvals[connectionId], request);
	write(accountId, { ...settings, approvals: { ...settings.approvals, [connectionId]: approval } });
}

export function resetSharing(accountId: string, connectionId: string) {
	const settings = readSharing(accountId);
	const { [connectionId]: _removed, ...approvals } = settings.approvals;
	const resets = { ...settings.resets, [connectionId]: (settings.resets?.[connectionId] ?? 0) + 1 };
	write(accountId, { ...settings, approvals, resets });
}

/** "Don't ask again for files". */
export function dataKindNoun(kind: DataKind): string {
	switch (kind) {
		case "file":
			return t`files`;
		case "audio":
			return t`recordings`;
		case "resume-and-facts":
			return t`your resume and facts`;
		case "posting":
			return t`postings`;
		case "chat":
			return t`chats`;
	}
}
