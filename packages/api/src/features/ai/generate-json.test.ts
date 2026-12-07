import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// The shared timeout is read when the module loads, so each case re-imports it with its own value.
const loadGenerateJson = async (requestTimeoutMs: string) => {
	vi.stubEnv("AI_REQUEST_TIMEOUT_MS", requestTimeoutMs);
	vi.resetModules();
	return await vi.importActual<typeof import("./generate-json")>("./generate-json");
};

describe("the shared provider-wait budget", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("waits for AI_REQUEST_TIMEOUT_MS when the caller brings no budget of its own", async () => {
		const { aiDeadline } = await loadGenerateJson("20");
		const signal = aiDeadline();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(signal.aborted).toBe(true);
	});

	it("lets a caller's own budget replace the shared one instead of being shortened by it", async () => {
		const { aiDeadline } = await loadGenerateJson("20");
		const signal = aiDeadline(undefined, 240_000);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(signal.aborted).toBe(false);
	});

	it("still honours the caller's own cancellation under a caller-supplied budget", async () => {
		const { aiDeadline } = await loadGenerateJson("20");
		expect(aiDeadline(AbortSignal.abort(), 240_000).aborted).toBe(true);
	});
});
