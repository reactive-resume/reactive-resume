import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { careerGenerationBudget, generateCareerJson, stripQuoted } from "./generate";

const envMock = vi.hoisted(() => ({ careerTimeoutMs: 120_000 }));
vi.mock("@reactive-resume/env/server", async (original) => {
	const module = await original<typeof import("@reactive-resume/env/server")>();
	return {
		...module,
		env: {
			...module.env,
			get AI_CAREER_GENERATION_TIMEOUT_MS() {
				return envMock.careerTimeoutMs;
			},
		},
	};
});

const aiMock = vi.hoisted(() => ({ generateJson: vi.fn() }));
vi.mock("../ai/application-generation", () => ({ generateJson: aiMock.generateJson }));

describe("pasted employer messages", () => {
	it("preserves a full email's current body and removes later quoted headers", () => {
		expect(
			stripQuoted(
				"From: Recruiter <recruiter@example.test>\nSent: Tuesday\nTo: Alice\nSubject: Invitation\n\nCan you do Tuesday?\n\nFrom: Alice\nOld message",
			),
		).toBe("Can you do Tuesday?");
	});
	it("returns no body for headers alone", () => {
		expect(stripQuoted("From: Recruiter\nSubject: Invitation")).toBe("");
	});
	it.each([
		["a signature", "Can you do Tuesday?\n\n-- \nMaya Example\nRecruiter, ACME"],
		[
			"quoted history",
			"Can you do Tuesday?\n\nOn Mon, 5 Oct 2026 at 10:00, Alice <alice@example.test> wrote:\n> My notes",
		],
		[
			"a forwarded header",
			"Can you do Tuesday?\r\n> Earlier line\r\nFrom: Maya Example <maya@acme.test>\r\nSent: Monday",
		],
	])("drops %s before the message is sent to the model", (_, message) => {
		expect(stripQuoted(message)).toBe("Can you do Tuesday?");
	});
});

describe("career generation deadline", () => {
	afterEach(() => {
		envMock.careerTimeoutMs = 120_000;
		vi.unstubAllEnvs();
	});

	it("aborts the generation at the configured AI_CAREER_GENERATION_TIMEOUT_MS", async () => {
		envMock.careerTimeoutMs = 25;
		const { signal } = careerGenerationBudget();
		await new Promise((resolve) => setTimeout(resolve, 250));
		expect(signal.aborted).toBe(true);
	});

	it("still waits two minutes by default, so existing behaviour is unchanged", async () => {
		// The default must not depend on the workspace .env: an empty value counts as unset, and an
		// existing process.env entry wins over the file's.
		vi.stubEnv("AI_CAREER_GENERATION_TIMEOUT_MS", "");
		vi.resetModules();
		const actual = await vi.importActual<typeof import("@reactive-resume/env/server")>("@reactive-resume/env/server");
		expect(actual.env.AI_CAREER_GENERATION_TIMEOUT_MS).toBe(120_000);
		const { signal } = careerGenerationBudget();
		await new Promise((resolve) => setTimeout(resolve, 250));
		expect(signal.aborted).toBe(false);
	});

	it("keeps honouring a caller-supplied signal", () => {
		expect(careerGenerationBudget(AbortSignal.abort()).signal.aborted).toBe(true);
	});

	it("lets a scheduled job keep its own budget past the configured timeout", async () => {
		envMock.careerTimeoutMs = 25;
		const { signal } = careerGenerationBudget(AbortSignal.timeout(120_000), true);
		await new Promise((resolve) => setTimeout(resolve, 250));
		expect(signal.aborted).toBe(false);
	});

	it("gives an on-demand generation the configured deadline as its provider wait", () => {
		envMock.careerTimeoutMs = 240_000;
		expect(careerGenerationBudget().timeoutMs).toBe(240_000);
	});

	it("keeps a scheduled generation on the scheduler tick's own share of the budget", () => {
		// The tick runs two jobs back to back inside a 300-second function cap, so a scheduled
		// generation may not claim more than its 120-second share whatever the knob says.
		envMock.careerTimeoutMs = 240_000;
		expect(careerGenerationBudget(undefined, true).timeoutMs).toBe(120_000);
	});

	it("sends the career deadline to the model call instead of the shared request timeout", async () => {
		envMock.careerTimeoutMs = 240_000;
		const budget = careerGenerationBudget();
		await generateCareerJson({} as never, { prompt: "hello" }, {} as never, budget, 0);
		expect(aiMock.generateJson).toHaveBeenCalledWith({}, { prompt: "hello" }, {}, budget.signal, 0, 240_000);
	});
});
