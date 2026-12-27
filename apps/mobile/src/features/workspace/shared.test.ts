const mockProviders = jest.fn();
const mockUpload = jest.fn();
jest.mock("@/data", () => ({
	useApplication: () => ({}),
	useCareerOffers: () => ({ data: [] }),
	useAIProviders: () => ({ data: mockProviders() }),
	useWorkspaceActions: () => ({}),
	providerConnection: ({ id }: { id: string }) => ({ id }),
	uploadPracticeAudio: (...args: unknown[]) => mockUpload(...args),
	ensureStoryboardApproved: async () => true,
	isSharingDeclined: () => false,
}));
jest.mock("@/ui", () => ({ haptic: jest.fn() }));
import { act, renderHook } from "@testing-library/react-native";
import { useAIRun, useWorkspace } from "./shared";

const connection = { id: "chosen", model: "text-only", enabled: true, isDefault: true };
beforeEach(() => mockUpload.mockReset());

it.each([
	["openai", "gpt-transcribe"],
	["vercel-ai-gateway", "openai/gpt-transcribe"],
	["groq", "whisper-large-v3-turbo"],
])("uses the %s transcription model for a recording on the selected connection", async (provider, model) => {
	mockProviders.mockReturnValue([{ ...connection, provider }]);
	const { result } = await renderHook(() => useWorkspace("application"));
	const signal = new AbortController().signal;
	await result.current.transcribe("file:///take.m4a", signal);
	expect(mockUpload).toHaveBeenCalledWith(
		expect.objectContaining({ applicationId: "application", connection: { id: connection.id }, model }),
		signal,
	);
});

it("does not send audio to another connection when the selected provider cannot transcribe", async () => {
	mockProviders.mockReturnValue([
		{ ...connection, provider: "anthropic" },
		{ ...connection, id: "other", isDefault: false, provider: "openai" },
	]);
	const { result } = await renderHook(() => useWorkspace("application"));
	await expect(result.current.transcribe("file:///take.m4a", new AbortController().signal)).rejects.toThrow();
	expect(mockUpload).not.toHaveBeenCalled();
});

describe("one AI run at a time", () => {
	const provider = { id: "chosen" } as Parameters<typeof useAIRun>[0];
	const pending = () => {
		let finish = () => {};
		const send = jest.fn((_signal: AbortSignal) => new Promise<void>((resolve) => (finish = resolve)));
		return { send, finish: () => finish() };
	};

	it("ignores a second run until the first is done", async () => {
		const { result } = await renderHook(() => useAIRun(provider));
		const [recording, typed] = [pending(), pending()];
		await act(async () => void result.current.run("audio", recording.send));
		await act(async () => void result.current.run("chat", typed.send));
		expect(typed.send).not.toHaveBeenCalled();
		expect(result.current.running).toBe(true);
		await act(async () => recording.finish());
		expect(result.current.running).toBe(false);
		await act(async () => void result.current.run("chat", typed.send));
		expect(typed.send).toHaveBeenCalledTimes(1);
	});

	it("cancels the run on Stop, and its late end leaves the next run working", async () => {
		const { result } = await renderHook(() => useAIRun(provider));
		const [first, second] = [pending(), pending()];
		await act(async () => void result.current.run("chat", first.send));
		await act(async () => result.current.stop());
		expect(first.send.mock.calls[0]?.[0].aborted).toBe(true);
		await act(async () => void result.current.run("chat", second.send));
		await act(async () => first.finish());
		expect(result.current.running).toBe(true);
		expect(second.send.mock.calls[0]?.[0].aborted).toBe(false);
	});
});
