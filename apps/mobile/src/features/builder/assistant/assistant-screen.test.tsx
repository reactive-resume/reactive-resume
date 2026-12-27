import { fireEvent, render, waitFor } from "@testing-library/react-native";

let mockDecline = () => {};
const mockSend = jest.fn(
	(_input: unknown) => new Promise<void>((_resolve, reject) => (mockDecline = () => reject(new Error("declined")))),
);
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({}), useRouter: () => ({ push: jest.fn() }) }));
jest.mock("../share/document", () => ({ useDocumentId: () => "resume" }));
jest.mock("@/dev/storyboard/harness", () => ({ STORYBOARD: false }));
jest.mock("@/data", () => {
	const stream = { status: "idle", text: "", chunks: [], send: (input: unknown) => mockSend(input), stop: jest.fn() };
	return {
		useAIProviders: () => ({
			data: [{ id: "provider", label: "Demo", model: "Demo", enabled: true }],
			isSuccess: true,
		}),
		useAssistantStream: () => stream,
		usePlatformActions: () => ({ run: async () => ({ id: "thread" }) }),
		providerConnection: () => ({}),
		ensureApproved: async () => true,
		ensureStoryboardApproved: async () => true,
		isSharingDeclined: () => true,
		setFakeStreamDelay: jest.fn(),
		setFakeStreamFailure: jest.fn(),
	};
});
jest.mock("@/ui", () => {
	const { View, Text, TextInput } = require("react-native");
	const Box = ({ children, footer }: { children?: React.ReactNode; footer?: React.ReactNode }) => (
		<View>
			{children}
			{footer}
		</View>
	);
	const Label = ({ label, onPress }: { label?: string; onPress?: () => void }) => (
		<Text onPress={onPress}>{label}</Text>
	);
	return {
		PushScreen: Box,
		Box,
		Text,
		Bubble: ({ children }: { children: string }) => <Text testID="bubble">{children}</Text>,
		Composer: (props: { value: string; onChangeText: (text: string) => void; onSend: () => void }) => (
			<>
				<TextInput testID="composer" value={props.value} onChangeText={props.onChangeText} />
				<Text onPress={props.onSend}>Send</Text>
			</>
		),
		Button: Label,
		Chip: Label,
		ContextChip: Label,
		ConnectionChip: Label,
		IconButton: () => null,
		WorkingLabel: () => null,
		haptic: jest.fn(),
		useChatFollow: () => ({}),
	};
});
import { AssistantScreen } from "./assistant-screen";

test("keeps a declined message with what was typed while the prompt was open", async () => {
	const view = await render(<AssistantScreen />);
	await fireEvent.changeText(view.getByTestId("composer"), "Shorten my summary");
	await fireEvent.press(view.getByText("Send"));
	await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
	expect(view.getByTestId("bubble")).toBeTruthy();
	await fireEvent.changeText(view.getByTestId("composer"), "Check my dates");
	mockDecline();
	await waitFor(() => expect(view.queryByTestId("bubble")).toBeNull());
	expect(view.getByTestId("composer").props.value).toBe("Shorten my summary\n\nCheck my dates");
});
