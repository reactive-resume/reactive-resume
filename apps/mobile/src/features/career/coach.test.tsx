import { fireEvent, waitFor } from "@testing-library/react-native";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { Slot } from "expo-router";
import { renderRouter } from "expo-router/testing-library";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { CoachScreen } from "./coach";
import { SearchApproval, type CoachMessage } from "./coach-research";

const mockSend = jest.fn(async (_input: unknown) => {});
let mockSearch = true;
let mockMessages: CoachMessage[] = [];
jest.mock("react-native-safe-area-context", () => ({
	...jest.requireActual("react-native-safe-area-context"),
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/auth/session", () => ({ getAccountScope: () => "test" }));
jest.mock("@/data", () => ({
	useDataBackend: () => ({ scope: "test", backend: { kind: "real" } }),
	useResource: (resource: string) => ({ data: resource === "webAccess" ? { search: mockSearch } : {} }),
	useAIProviders: () => ({
		data: [{ id: "provider", provider: "openai", label: "Demo", model: "Demo", enabled: true }],
	}),
	useCareerFacts: () => ({ data: [] }),
	usePlatformActions: () => ({ run: async () => ({ id: "thread" }) }),
	useCareerActions: () => ({}),
	useCoachStream: () => ({ status: "idle", send: mockSend }),
	useConversation: (id: string) => ({
		data: id ? { thread: { aiProviderId: "provider" }, messages: mockMessages } : undefined,
	}),
	useCoachDraft: () => ({ text: "Find open roles", clear: jest.fn() }),
	screenTexts: () => [],
	providerConnection: () => ({}),
	ensureApproved: async () => true,
	ensureStoryboardApproved: async () => true,
	isSharingDeclined: () => false,
}));

function Root() {
	return (
		<I18nProvider i18n={i18n}>
			<KeyboardProvider>
				<Slot />
			</KeyboardProvider>
		</I18nProvider>
	);
}

beforeEach(() => {
	mockSend.mockClear();
	mockSearch = true;
	mockMessages = [];
});

test.each([false, true])("the first mobile message uses the chosen web setting (%s)", async (web) => {
	const view = await renderRouter({ _layout: Root, index: CoachScreen });
	if (web) await fireEvent.press(view.getByText("Web research"));
	await fireEvent.press(view.getByLabelText("Send"));
	await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
	expect(mockSend.mock.calls[0]?.[0]).toMatchObject({
		context: { web, memory: true, application: true },
		message: { role: "user", parts: [{ type: "text", text: "Find open roles" }] },
	});
});

test("offers setup instead of a toggle without a search service", async () => {
	mockSearch = false;
	const view = await renderRouter({ _layout: Root, index: CoachScreen });
	expect(view.getByText("Web research · Set up")).toBeTruthy();
});

function request(id: string, query: string) {
	return {
		type: "tool-search_web",
		state: "approval-requested",
		toolCallId: id,
		approval: { id: `approval-${id}` },
		input: { query },
	} as const;
}

test("does not let one decision approve different queries sharing an approval ID", async () => {
	const message: CoachMessage = {
		id: "reply",
		role: "assistant",
		parts: [request("one", "Public roles"), { ...request("one", "Private notes"), toolCallId: "two" }],
	};
	const view = await renderRouter({
		_layout: Root,
		index: () => <SearchApproval message={message} onRespond={mockSend} />,
	});
	expect(view.queryByText("Search the web")).toBeNull();
});

test("waits for a decision on each query and sends only the reviewed search decisions", async () => {
	const message: CoachMessage = {
		id: "reply",
		role: "assistant",
		parts: [
			request("earlier", "Old query"),
			{ type: "step-start" },
			{ type: "text", text: "Search the web: unrelated text" },
			request("one", "Public roles"),
			request("two", "Private notes"),
		],
	};
	mockMessages = [message];
	const view = await renderRouter({ _layout: Root, index: CoachScreen }, { initialUrl: "/?thread=thread" });
	expect(view.queryByText("Public roles")).toBeNull();
	await fireEvent.press(view.getByText("Web research"));
	expect(view.getByText("Public roles")).toBeTruthy();
	await fireEvent.press(view.getByText("Search the web"));
	expect(mockSend).not.toHaveBeenCalled();
	expect(view.getByText("Private notes")).toBeTruthy();
	await fireEvent.press(view.getByText("Skip"));
	await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
	expect(mockSend.mock.calls[0]?.[0]).toMatchObject({
		context: { web: true },
		message: {
			id: "reply",
			role: "assistant",
			parts: [
				{ state: "approval-responded", toolCallId: "one", approval: { id: "approval-one", approved: true } },
				{ state: "approval-responded", toolCallId: "two", approval: { id: "approval-two", approved: false } },
			],
		},
	});
});
