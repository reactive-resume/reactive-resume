const mockValues = new Map<string, string>();
jest.mock("expo-sqlite/kv-store", () => ({
	__esModule: true,
	default: {
		getItemSync: (key: string) => mockValues.get(key) ?? null,
		setItemSync: (key: string, value: string) => mockValues.set(key, value),
		removeItemSync: (key: string) => mockValues.delete(key),
	},
}));
jest.mock("@/auth/session", () => ({ getAccountScope: () => "alex", getServer: () => "https://example.com" }));
import { authorizeAiRequest } from "./ai-consent";
import { approveSend, providerConnection, setConsentPresenter, setSharingMode, type SharingMode } from "@/data/consent";

const provider = {
	id: "work",
	label: "Work",
	provider: "openai-compatible" as const,
	model: "stub",
	baseURL: "https://ai.example.com/v1",
	apiKeyFingerprint: "key",
	recipientVersion: "version",
	enabled: true,
	testStatus: "success",
	managed: false,
};
const status = jest.fn();
const api = {
	aiProviders: { list: async () => [provider] },
	webAccess: { status },
	ai: { capabilities: async () => ({}) },
} as unknown as Parameters<typeof authorizeAiRequest>[2];
const presenter = jest.fn(async () => ({ approved: true, remember: true }));
const readPosting = () =>
	authorizeAiRequest(
		["applications", "ai", "parsePosting"],
		{ input: "https://example.com/job", useAI: true },
		api,
		"alex",
	);
const transcribe = (model: string) =>
	authorizeAiRequest(["career", "voice", "transcribe"], { providerId: provider.id, model }, api, "alex");

describe.each<SharingMode>(["first", "allow"])("recipients in %s mode", (mode) => {
	beforeEach(() => {
		mockValues.clear();
		presenter.mockClear();
		setConsentPresenter(presenter);
		setSharingMode(mode);
		status.mockResolvedValue({ revision: "address-a", provider: "firecrawl", searxng: true, search: true });
	});
	test("an earlier approval doesn't cover the web service that reads a posting", async () => {
		await approveSend("file", providerConnection(provider));
		await approveSend("posting", providerConnection(provider));
		presenter.mockClear();
		expect(await readPosting()).toMatchObject({ webDestination: "address-a" });
		await readPosting();
		expect(presenter).toHaveBeenCalledTimes(1);
	});
	test("a changed web address asks again", async () => {
		await readPosting();
		status.mockResolvedValue({ revision: "address-b", provider: "firecrawl", searxng: true, search: true });
		await readPosting();
		await readPosting();
		expect(presenter).toHaveBeenCalledTimes(2);
	});
	test("each voice model asks once", async () => {
		await transcribe("whisper-1");
		await transcribe("whisper-1");
		expect(presenter).toHaveBeenCalledTimes(1);
		await transcribe("gpt-transcribe");
		expect(presenter).toHaveBeenCalledTimes(2);
		expect(presenter).toHaveBeenLastCalledWith(
			expect.objectContaining({ disclosure: expect.stringContaining("gpt-transcribe") }),
		);
	});
});
