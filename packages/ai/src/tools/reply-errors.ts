/**
 * Why a reply failed, as the server words it. Plain English so older clients still read it; current clients look the
 * message up and show their own translation. Provider failures are the ones a different connection can fix.
 */
export const AGENT_REPLY_ERRORS = {
	providerKey: "The AI provider rejected the saved key. Check the key in Settings, or change the connection.",
	providerModel: "The AI provider doesn't offer this model. Choose another model, or change the connection.",
	providerLimit:
		"The AI provider is limiting requests (rate limit or quota). Wait a minute and try again, or change the connection.",
	providerDown: "The AI provider is unavailable right now. Try again in a moment, or change the connection.",
	provider: "The AI provider couldn't finish this reply. Try again, or change the connection.",
	failed: "This reply couldn't finish. Try again.",
} as const;
export type AgentReplyError = keyof typeof AGENT_REPLY_ERRORS;

/** The reply error a message names, or null for any other message (a safe server reason or a browser error). */
export const agentReplyError = (message: string): AgentReplyError | null =>
	(Object.keys(AGENT_REPLY_ERRORS) as AgentReplyError[]).find((key) => AGENT_REPLY_ERRORS[key] === message) ?? null;
