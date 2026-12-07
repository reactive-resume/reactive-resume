import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { prepareApplication } from "../applications/prepare";
import { generateCareer } from "./generate";
import { suggestTargetRoles } from "./role-suggestions";

const mocks = vi.hoisted(() => {
	// Read once when the deadline module loads, so it has to be set before the imports above.
	process.env.AI_REQUEST_TIMEOUT_MS = "600000";
	const signals: AbortSignal[] = [];
	return {
		signals,
		// Stands in for the slow provider call: records the deadline it was given, then ends the action.
		record: (signal: AbortSignal) => {
			signals.push(signal);
			return Promise.reject(new Error("provider call"));
		},
	};
});

vi.mock("@reactive-resume/db/client", () => ({ db: {} }));
vi.mock("../ai-providers/service", () => {
	const provider = { id: "provider", recipientVersion: "v1", provider: "openai-compatible", model: "local" };
	return {
		aiProvidersService: {
			getDefaultRunnable: async () => provider,
			getRunnableById: async () => provider,
		},
	};
});
vi.mock("../ai/application-generation", () => ({
	generateJson: (_model: unknown, _prompt: unknown, _schema: unknown, signal: AbortSignal) => mocks.record(signal),
}));
vi.mock("../ai/service", () => ({ getModel: () => ({}) }));
vi.mock("../ai/usage", () => ({ createAiUsage: () => ({ operationId: "operation" }) }));
vi.mock("../documents/live", () => ({ isLive: () => undefined }));
vi.mock("./service", () => ({
	hasFitEvidence: () => true,
	careerService: {
		assertMemoryVersion: async () => {},
		context: async () => ({
			application: { company: "Acme", role: "Engineer", requirements: [], contacts: [] },
			facts: [{ id: "fact", text: "Built things", category: "experience" }],
			stories: [],
			resume: null,
			letter: null,
			interview: null,
		}),
	},
}));
vi.mock("../applications/resume-review", () => ({
	reviewApplicationResume: ({ signal }: { signal: AbortSignal }) => mocks.record(signal),
}));
vi.mock("../applications/service", () => ({ applicationService: {} }));
vi.mock("../cover-letters/draft", () => ({ draftLetterBody: vi.fn() }));
vi.mock("../cover-letters/service", () => ({ coverLetterService: {} }));
vi.mock("../resume/service", () => ({ resumeService: {} }));

beforeEach(() => {
	mocks.signals.length = 0;
	vi.useFakeTimers();
	vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
		const controller = new AbortController();
		setTimeout(() => controller.abort(), ms);
		return controller.signal;
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("AI_REQUEST_TIMEOUT_MS", () => {
	it.each([
		[
			"a job fit check",
			() => generateCareer({ userId: "user", applicationId: "application", locale: "en-US", task: { task: "fit" } }),
		],
		[
			"preparing an application",
			() => prepareApplication({ userId: "user", id: "id", questions: [], locale: "en-US" }),
		],
		[
			"target role suggestions",
			() =>
				suggestTargetRoles("user", {
					providerId: "provider",
					recipientVersion: "v1",
					includeKnowledge: true,
					locale: "en-US",
				} as Parameters<typeof suggestTargetRoles>[1]),
		],
	])("sets the deadline for %s", async (_, run) => {
		await expect(run()).rejects.toThrow("provider call");
		const [signal] = mocks.signals;

		vi.advanceTimersByTime(599_999);
		expect(signal?.aborted).toBe(false);
		vi.advanceTimersByTime(1);
		expect(signal?.aborted).toBe(true);
	});
});
