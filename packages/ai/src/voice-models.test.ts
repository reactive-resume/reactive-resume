import { describe, expect, it } from "vite-plus/test";
import { AI_PROVIDER_DEFAULT_BASE_URLS, aiVoiceModels } from "./types";

const speechShutdown = Date.parse("2027-01-06T00:00:00Z");
const transcriptionShutdown = Date.parse("2027-02-26T00:00:00Z");

describe("voice model availability", () => {
	it("keeps saved OpenAI choices available until each REST endpoint shuts down", () => {
		const openai = { provider: "openai", baseURL: AI_PROVIDER_DEFAULT_BASE_URLS.openai + "/" } as const;
		expect(aiVoiceModels(openai, "speech", speechShutdown - 1)).toEqual(["gpt-4o-mini-tts", "tts-1"]);
		expect(aiVoiceModels(openai, "speech", speechShutdown)).toEqual([]);
		expect(aiVoiceModels(openai, "transcription", transcriptionShutdown - 1)).toEqual([
			"gpt-transcribe",
			"gpt-4o-mini-transcribe",
			"gpt-4o-transcribe",
			"whisper-1",
		]);
		expect(aiVoiceModels(openai, "transcription", transcriptionShutdown)).toEqual(["gpt-transcribe"]);
	});

	it("keeps the gateway's other providers and uses the gateway model prefix", () => {
		const gateway = { provider: "vercel-ai-gateway" } as const;
		expect(aiVoiceModels(gateway, "speech", speechShutdown - 1)).toContain("openai/tts-1");
		expect(aiVoiceModels(gateway, "speech", speechShutdown)).toEqual(["google/gemini-3.8-flash-tts"]);
		expect(aiVoiceModels(gateway, "transcription", transcriptionShutdown - 1)).toEqual([
			"openai/gpt-transcribe",
			"openai/gpt-4o-mini-transcribe",
			"google/gemini-3.5-transcribe",
			"openai/whisper-1",
		]);
		expect(aiVoiceModels(gateway, "transcription", transcriptionShutdown)).toEqual([
			"openai/gpt-transcribe",
			"google/gemini-3.5-transcribe",
		]);
	});

	it("does not apply OpenAI's retirement dates to other providers or proxy endpoints", () => {
		const proxy = { provider: "openai", baseURL: "https://proxy.example.test/v1" } as const;
		expect(aiVoiceModels(proxy, "speech", transcriptionShutdown)).toContain("tts-1");
		expect(aiVoiceModels(proxy, "transcription", transcriptionShutdown)).toContain("whisper-1");
		expect(aiVoiceModels({ provider: "groq" }, "transcription", transcriptionShutdown)).toContain("whisper-large-v3");
		expect(aiVoiceModels({ provider: "openai-compatible" }, "transcription", transcriptionShutdown)).toEqual([]);
	});
});
