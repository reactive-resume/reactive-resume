import { fireEvent, render, waitFor } from "@testing-library/react-native";

const mockGenerate = jest.fn(async (..._args: unknown[]) => {});
let mockItems: unknown[] = [];
jest.mock("expo-router", () => ({
	useLocalSearchParams: () => ({ id: "application" }),
	useRouter: () => ({ push: jest.fn() }),
}));
jest.mock("./Recorder", () => ({ MAX_BYTES: 1, Recorder: () => null }));
jest.mock("@/data/clock", () => ({
	...jest.requireActual("@/data/clock"),
	now: () => new Date("2026-12-26T12:00:00Z"),
	timeZone: () => "UTC",
}));
jest.mock("@/data", () => ({
	useApplication: () => ({
		data: {
			company: "Harbor",
			activity: [{ id: "round", type: "interview", kind: "technical", at: "2026-12-20T10:00:00Z" }],
		},
	}),
	useCareerOffers: () => ({ data: mockItems }),
	useAIProviders: () => ({ data: [{ id: "provider", enabled: true, isDefault: true }] }),
	useWorkspaceActions: () => ({ generate: mockGenerate }),
	useDataActions: () => ({ write: jest.fn() }),
	providerConnection: () => ({ id: "provider" }),
	ensureStoryboardApproved: async () => true,
	isSharingDeclined: () => false,
}));
jest.mock("@/ui", () => {
	const { View, Text } = require("react-native");
	const Box = ({ children }: { children?: React.ReactNode }) => <View>{children}</View>;
	const Label = ({ title, label, onPress }: { title?: string; label?: string; onPress?: () => void }) => (
		<Text onPress={onPress}>{title ?? label}</Text>
	);
	return {
		layout: { screenMargin: 24 },
		haptic: jest.fn(),
		showToast: jest.fn(),
		Text,
		PushScreen: Box,
		PageSubtitle: Box,
		SheetScrollView: Box,
		BottomSheet: Box,
		Button: Label,
		ListRow: Label,
		SectionHeading: Label,
		RowLink: Label,
		TextLink: Label,
		WorkingLabel: () => null,
		TextField: () => null,
	};
});
import { DebriefScreen, LibraryScreen } from "./DebriefScreen";

const unreviewed = {
	id: "debrief",
	applicationId: "application",
	interviewId: "round",
	createdAt: "2026-12-21T10:00:00Z",
	data: {
		kind: "debrief",
		origin: "external",
		question: "How did you handle the outage?",
		answer: "I coordinated the rollback.",
		landed: "well",
		title: "How did you handle the outage?",
		verdicts: [],
		nextRound: "",
		priority: "",
		plan: [],
	},
};

beforeEach(() => {
	mockGenerate.mockReset().mockResolvedValue(undefined);
	mockItems = [unreviewed];
});

test("shows what a connected app saved as not reviewed and sends those words for review", async () => {
	const view = await render(<DebriefScreen />);
	expect(view.getByText(/^Not reviewed\./)).toBeTruthy();
	expect(view.getByText(/I coordinated the rollback\.\s+Went well/)).toBeTruthy();
	await fireEvent.press(view.getByText("Review it"));
	await waitFor(() =>
		expect(mockGenerate).toHaveBeenCalledWith(
			{
				task: "debrief",
				interviewId: "round",
				question: unreviewed.data.question,
				answer: unreviewed.data.answer,
				landed: "well",
			},
			undefined,
			expect.any(AbortSignal),
		),
	);
});

test("says a failed review can be tried again and keeps the saved debrief", async () => {
	mockGenerate.mockRejectedValue(new Error("offline"));
	const view = await render(<DebriefScreen />);
	await fireEvent.press(view.getByText("Review it"));
	expect(await view.findByText("Couldn't finish this. Try again.")).toBeTruthy();
	expect(view.getByText(/I coordinated the rollback/)).toBeTruthy();
});

test("leaves a reviewed debrief to its proposals", async () => {
	mockItems = [{ ...unreviewed, data: { ...unreviewed.data, origin: undefined } }];
	const view = await render(<DebriefScreen />);
	expect(view.queryByText(/^Not reviewed\./)).toBeNull();
});

test("opens an unreviewed debrief in Library with its label", async () => {
	const view = await render(<LibraryScreen />);
	await fireEvent.press(view.getByText("Debrief"));
	expect(view.getByText(/^Not reviewed\.[\s\S]*How did you handle the outage\?/)).toBeTruthy();
});
