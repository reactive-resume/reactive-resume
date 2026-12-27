import type { AiVoiceOperation } from "./types";

/** How often a person is asked before their data goes to an AI connection. Kept per account on each device. */
export const sharingModes = ["ask", "first", "allow"] as const;
export type SharingMode = (typeof sharingModes)[number];
export const DEFAULT_SHARING_MODE: SharingMode = "first";
export const isSharingMode = (value: unknown): value is SharingMode => sharingModes.includes(value as SharingMode);

/** What a request sends, in the terms approvals are remembered by. */
export type DataKind = "file" | "audio" | "resume-and-facts" | "posting" | "chat";

/** Approvals remembered for one connection. `connection` identifies its key, model and address when approved. */
export type SharingApproval = { connection: string; kinds: DataKind[]; recipients?: string[] };
export type SharingRequest = {
	connection: string;
	kind: DataKind;
	/** What else receives the data: the web services (`webRecipient`) or the voice model (`voiceRecipient`). */
	recipient?: string;
};

/** `revision` is the server's identity for the web connection's service, key and address and its search address. */
export const webRecipient = (revision: string, nativeSearch: boolean) =>
	JSON.stringify(["web", revision, nativeSearch]);
/** A voice model is chosen per request, so the connection's own identity doesn't cover it. */
export const voiceRecipient = (voice: AiVoiceOperation) => JSON.stringify(["voice", voice.kind, voice.model]);

export function sharingKind(operation: string): DataKind {
	switch (operation) {
		case "career.voice.transcribe":
			return "audio";
		case "agent.attachments.create":
		case "ai.parsePdf":
		case "ai.parseDocx":
			return "file";
		case "applications.ai.parsePosting":
			return "posting";
		case "agent.messages.send":
		case "coverLetters.draft":
			return "chat";
		default:
			return "resume-and-facts";
	}
}

/** Whether a request can go without asking. A new or changed destination always asks, in every mode. */
export function isSharingApproved(mode: SharingMode, approval: SharingApproval | undefined, request: SharingRequest) {
	if (mode === "ask" || approval?.connection !== request.connection) return false;
	if (request.recipient && !approval.recipients?.includes(request.recipient)) return false;
	return mode === "allow" ? approval.kinds.length > 0 : approval.kinds.includes(request.kind);
}

/** The approval to store once a person agrees; approvals for an earlier version of the connection are dropped. */
export function addSharingApproval(approval: SharingApproval | undefined, request: SharingRequest): SharingApproval {
	const current = approval?.connection === request.connection ? approval : undefined;
	const recipients = [...new Set([...(current?.recipients ?? []), ...(request.recipient ? [request.recipient] : [])])];
	return {
		connection: request.connection,
		kinds: [...new Set([...(current?.kinds ?? []), request.kind])],
		...(recipients.length > 0 ? { recipients } : {}),
	};
}
