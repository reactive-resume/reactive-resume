import {
	addSharingApproval,
	type DataKind,
	DEFAULT_SHARING_MODE,
	isSharingApproved,
	isSharingMode,
	type SharingApproval,
	type SharingMode,
} from "@reactive-resume/ai/sharing";
import { AI_PROVIDER_DEFAULT_BASE_URLS, type AIProvider } from "@reactive-resume/ai/types";
import { getAccountScope } from "@/auth/session";
import { isFake } from "@/data/fixtures";
import Storage from "@/data/storage";

export type { DataKind, SharingMode };
export type Connection = {
	id: string;
	provider: string;
	host: string;
	keyFingerprint: string;
	/** The server's identity for the key, model and address together. */
	recipientVersion?: string | undefined;
};
export type ConsentRequest = {
	kind: DataKind;
	connection: Connection;
	scope: string;
	mode?: SharingMode;
	disclosure?: string;
};
/** The person chose not to share, so nothing was sent. Screens go back to how they were instead of showing a failure. */
export class SharingDeclinedError extends Error {
	override name = "AbortError";
}
export const isSharingDeclined = (error: unknown) => error instanceof SharingDeclinedError;
export type ConsentDecision = boolean | { approved: boolean; remember: boolean } | { outcome: "local" };
export type ConsentPresenter = (request: ConsentRequest) => Promise<ConsentDecision>;
let presenter: ConsentPresenter | undefined;
export function setConsentPresenter(next?: ConsentPresenter) {
	presenter = next;
}
export const connectionKey = (connection: Connection) =>
	JSON.stringify([connection.provider, connection.host, connection.keyFingerprint]);
/** What a sending approval covers. Unlike `connectionKey`, a changed model asks again too. */
const approvalKey = (connection: Connection) =>
	connection.recipientVersion
		? JSON.stringify([connectionKey(connection), connection.recipientVersion])
		: connectionKey(connection);
export function providerConnection(provider: {
	id: string;
	provider: AIProvider;
	baseURL: string | null;
	apiKeyFingerprint: string;
	recipientVersion?: string | undefined;
}): Connection {
	return {
		id: provider.id,
		provider: provider.provider,
		host: new URL(provider.baseURL || AI_PROVIDER_DEFAULT_BASE_URLS[provider.provider]).origin,
		keyFingerprint: provider.apiKeyFingerprint,
		recipientVersion: provider.recipientVersion,
	};
}
const storageKey = (scope: string) => `s7:${scope}`;
const modeKey = (scope: string) => `s7-mode:${scope}`;
export function sharingMode(scope = getAccountScope()): SharingMode {
	const stored = scope ? Storage.getItemSync(modeKey(scope)) : null;
	return isSharingMode(stored) ? stored : DEFAULT_SHARING_MODE;
}
export function setSharingMode(mode: SharingMode, scope = getAccountScope()) {
	if (scope) Storage.setItemSync(modeKey(scope), mode);
}
const resets = new Map<string, number>();
const resetKey = (scope: string, id: string) => JSON.stringify([scope, id]);
type Approvals = Record<string, SharingApproval>;
function read(scope: string): Approvals {
	return JSON.parse(Storage.getItemSync(storageKey(scope)) ?? "{}");
}
export function listApprovals(scope = getAccountScope()) {
	return scope ? read(scope) : {};
}
export function resetApprovals(scope = getAccountScope()) {
	if (scope) {
		for (const id of Object.keys(read(scope)))
			resets.set(resetKey(scope, id), (resets.get(resetKey(scope, id)) ?? 0) + 1);
		Storage.removeItemSync(storageKey(scope));
	}
}
export function approvalsForConnection(connection: Connection, scope = getAccountScope()) {
	const entry = scope ? read(scope)[connection.id] : undefined;
	return entry?.connection === approvalKey(connection) ? [...entry.kinds] : [];
}
export function resetConnectionApproval(connectionId: string, scope = getAccountScope()) {
	if (!scope) return;
	resets.set(resetKey(scope, connectionId), (resets.get(resetKey(scope, connectionId)) ?? 0) + 1);
	const entries = read(scope);
	delete entries[connectionId];
	Storage.setItemSync(storageKey(scope), JSON.stringify(entries));
}
/** Explicit local choice is preserved for callers offering an on-device alternative. */
export function chooseConsent(request: ConsentRequest): Promise<ConsentDecision> {
	return presenter ? presenter(request) : Promise.resolve(false);
}
const pending = new Map<string, Promise<boolean>>();
/**
 * A screen's check for a kind of data its request doesn't ask about itself, such as the resume that goes with a chat.
 * With "Always ask", the request asks once with the full details, so asking here as well would show several sheets.
 */
export function ensureApproved(kind: DataKind, connection: Connection): Promise<boolean> {
	return sharingMode() === "ask" ? Promise.resolve(true) : approveSend(kind, connection);
}
/**
 * A screen's check for the kind its request asks about. The request asks, so only the storyboard, which sends nothing,
 * asks here: two checks would show two sheets when the first answer isn't remembered.
 */
export function ensureStoryboardApproved(kind: DataKind, connection: Connection): Promise<boolean> {
	return isFake() ? ensureApproved(kind, connection) : Promise.resolve(true);
}
/**
 * The check every AI request goes through (src/api/ai-consent.ts).
 * The opaque server recipientVersion fingerprints the saved key; raw keys never enter this store.
 */
export function approveSend(
	kind: DataKind,
	connection: Connection,
	disclosure?: string,
	recipient?: string,
): Promise<boolean> {
	const scope = getAccountScope();
	if (!scope || !connection.keyFingerprint) return Promise.resolve(false);
	const mode = sharingMode(scope);
	const key = approvalKey(connection);
	const revision = resets.get(resetKey(scope, connection.id)) ?? 0;
	const previous = read(scope);
	const saved = previous[connection.id];
	if (saved?.connection !== key) {
		// Approvals saved before the model was part of the key carry over once.
		const kinds = saved?.connection === connectionKey(connection) ? saved.kinds : [];
		previous[connection.id] = { connection: key, kinds };
		Storage.setItemSync(storageKey(scope), JSON.stringify(previous));
	}
	const request = { connection: key, kind, ...(recipient ? { recipient } : {}) };
	if (isSharingApproved(mode, previous[connection.id], request)) return Promise.resolve(true);
	const flightKey = JSON.stringify([scope, connection.id, key, kind, revision, mode, recipient]);
	const existing = pending.get(flightKey);
	if (existing) return existing;
	const result = (async () => {
		if (!presenter) return false;
		const decision = await presenter({ kind, connection, scope, mode, ...(disclosure ? { disclosure } : {}) });
		if (
			scope !== getAccountScope() ||
			read(scope)[connection.id]?.connection !== key ||
			revision !== (resets.get(resetKey(scope, connection.id)) ?? 0)
		)
			return false;
		const approved = typeof decision === "boolean" ? decision : "approved" in decision && decision.approved;
		const remember =
			mode === "allow" ||
			(mode === "first" && (typeof decision === "boolean" || ("remember" in decision && decision.remember)));
		if (approved && remember) {
			const current = read(scope);
			current[connection.id] = addSharingApproval(current[connection.id], request);
			Storage.setItemSync(storageKey(scope), JSON.stringify(current));
		}
		return approved;
	})().finally(() => pending.delete(flightKey));
	pending.set(flightKey, result);
	return result;
}
export type RecurringApproval = { connection: string; scope: string };
export function approveRecurring(connection: Connection): RecurringApproval {
	const scope = getAccountScope();
	if (!scope) throw new Error("Sign in again.");
	return { scope, connection: connectionKey(connection) };
}
export function recurringStatus(approval: RecurringApproval, connection: Connection): "active" | "paused" {
	return approval.scope === getAccountScope() && approval.connection === connectionKey(connection)
		? "active"
		: "paused";
}
export function recordRecurringApproval(workId: string, connection: Connection): void {
	const approval = approveRecurring(connection);
	Storage.setItemSync(`recurring:${approval.scope}:${workId}`, JSON.stringify(approval));
}
export function recurringWorkStatus(workId: string, connection: Connection): "active" | "paused" {
	const scope = getAccountScope();
	if (!scope) return "paused";
	const raw = Storage.getItemSync(`recurring:${scope}:${workId}`);
	return raw ? recurringStatus(JSON.parse(raw), connection) : "paused";
}
/** An approval was saved for this work and the connection is no longer the one approved (paused until reviewed). */
export function recurringApprovalChanged(workId: string, connection: Connection): boolean {
	const scope = getAccountScope();
	const raw = scope ? Storage.getItemSync(`recurring:${scope}:${workId}`) : null;
	return !!raw && recurringStatus(JSON.parse(raw), connection) === "paused";
}
