import { describe, expect, it } from "vite-plus/test";
import { AI_PROVIDER_DEFAULT_BASE_URLS, canRetryWebSearch, isDirectAiProvider, supportsNativeWebSearch } from "./types";

describe("native search destination", () => {
	it("limits the coach's fallback to direct connections with an eligible search failure", () => {
		const provider = { provider: "openai" } as const;
		expect(canRetryWebSearch(provider, "auth")).toBe(true);
		expect(canRetryWebSearch(provider, "quota")).toBe(true);
		expect(canRetryWebSearch(provider, "timeout")).toBe(false);
		expect(canRetryWebSearch(provider, undefined)).toBe(false);
		expect(canRetryWebSearch(undefined, "auth")).toBe(false);
		expect(canRetryWebSearch({ ...provider, baseURL: "https://gateway.example.test/v1" }, "quota")).toBe(false);
	});

	it.each(["openai", "anthropic", "gemini"] as const)("accepts only official %s destinations", (provider) => {
		const baseURL = AI_PROVIDER_DEFAULT_BASE_URLS[provider];
		expect(supportsNativeWebSearch({ provider })).toBe(true);
		expect(supportsNativeWebSearch({ provider, baseURL: `${baseURL}/` })).toBe(true);
		for (const address of [
			"https://proxy.example.test/v1",
			`${baseURL}?key=secret`,
			`${baseURL}#fragment`,
			baseURL.replace("https://", "https://name:secret@"),
			baseURL.replace("https://", "http://"),
		]) {
			expect(supportsNativeWebSearch({ provider, baseURL: address })).toBe(false);
		}
	});

	it("does not assume a compatible API or gateway supports provider tools", () => {
		for (const provider of [
			"openai-compatible",
			"openai-responses-compatible",
			"vercel-ai-gateway",
			"openrouter",
			"ollama",
			"deepseek",
		] as const) {
			expect(supportsNativeWebSearch({ provider })).toBe(false);
		}
		expect(isDirectAiProvider({ provider: "openai", baseURL: "https://api.openai.com.evil.test/v1" })).toBe(false);
		expect(isDirectAiProvider({ provider: "openai", baseURL: "not a URL" })).toBe(false);
	});
});
