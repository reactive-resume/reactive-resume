import type { AIProvider } from "@reactive-resume/ai/types";
import { isAIProviderBaseURL } from "@reactive-resume/ai/defaults";
import { AI_PROVIDER_DEFAULT_BASE_URLS } from "@reactive-resume/ai/types";
import { env } from "@reactive-resume/env/server";
import { fetchPublic, isPrivateOrLoopbackHost, parseUrl } from "@reactive-resume/utils/url-security.node";

type ResolveAiBaseUrlInput = {
	provider: AIProvider;
	baseURL?: string | null;
};

function assertSafeUrl(provider: AIProvider, input: string, errorCode: string, options?: { allowUnsafe?: boolean }) {
	const parsed = parseUrl(input);
	if (!parsed || !isAIProviderBaseURL(provider, parsed)) throw new Error(errorCode);

	if (!options?.allowUnsafe) {
		if (parsed.protocol !== "https:") throw new Error(errorCode);
		if (isPrivateOrLoopbackHost(parsed.hostname)) throw new Error(errorCode);
	}

	parsed.hash = "";
	return parsed.toString();
}

export function resolveAiBaseUrl(input: ResolveAiBaseUrlInput) {
	const baseURL = input.baseURL?.trim() || AI_PROVIDER_DEFAULT_BASE_URLS[input.provider];
	if (!baseURL) throw new Error("INVALID_AI_BASE_URL");

	return assertSafeUrl(input.provider, baseURL, "INVALID_AI_BASE_URL", {
		allowUnsafe: env.FLAG_ALLOW_UNSAFE_AI_BASE_URL,
	});
}

/** Local or plain-HTTP endpoints are operator-managed, so their models keep their own generation limits. */
export function isLocalAiBaseUrl(input: ResolveAiBaseUrlInput) {
	const baseURL = input.baseURL?.trim() || AI_PROVIDER_DEFAULT_BASE_URLS[input.provider];
	const parsed = baseURL ? parseUrl(baseURL) : null;

	return parsed !== null && (parsed.protocol === "http:" || isPrivateOrLoopbackHost(parsed.hostname));
}

/**
 * Where a user chooses the endpoint, requests may only reach public addresses, checked when each connection opens, and
 * never follow redirects. Server AI (`AI_PROVIDER`) and the unsafe flag are operator choices, so they use plain fetch.
 */
export function aiTransport(): { fetch?: typeof fetch } {
	return env.AI_PROVIDER || env.FLAG_ALLOW_UNSAFE_AI_BASE_URL ? {} : { fetch: fetchPublic };
}
