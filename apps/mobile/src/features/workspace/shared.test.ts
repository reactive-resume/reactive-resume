const mockProviders = jest.fn();
const mockUpload = jest.fn();
jest.mock("@/data", () => ({
	useApplication: () => ({}),
	useCareerOffers: () => ({ data: [] }),
	useAIProviders: () => ({ data: mockProviders() }),
	useWorkspaceActions: () => ({}),
	providerConnection: ({ id }: { id: string }) => ({ id }),
	uploadPracticeAudio: (...args: unknown[]) => mockUpload(...args),
}));
jest.mock("@/ui", () => ({}));
import { renderHook } from "@testing-library/react-native";
import { useWorkspace } from "./shared";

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
