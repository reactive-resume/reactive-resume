import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { ReactNode } from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { i18n } from "@lingui/core";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { EntryScreen } from "./EntryScreen";

type MockPressProps = { label?: string; title?: string; value?: string; onPress?: () => void; children?: ReactNode };

let mockData: ResumeData;
let mockParams = { id: "resume", section: "experience", item: "" };

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock("../shared/document", () => ({
	BuilderScreen: ({ children, overlay }: { children: ReactNode; overlay: ReactNode }) => (
		<>
			{children}
			{overlay}
		</>
	),
	editResume: (recipe: (draft: ResumeData) => void) => recipe(mockData),
	useBuilderParams: () => mockParams,
	useLocked: () => false,
	useResumeData: () => mockData,
	useSaveWord: () => "Saved",
}));
jest.mock("../shared/entries", () => ({ createEntryWith: jest.fn(), deleteEntry: jest.fn() }));
jest.mock("../shared/storyboard", () => ({ useBuilderStoryboard: () => null }));
jest.mock("./MonthPickerSheet", () => ({ MonthPickerSheet: () => null }));
jest.mock("@/data", () => ({
	resumeFieldFocus: { onFocus: jest.fn(), onBlur: jest.fn() },
	useResumeStore: { getState: () => ({}) },
}));
jest.mock("@/ui", () => {
	const { Text, View } = jest.requireActual<typeof import("react-native")>("react-native");
	const Pressable = ({ label, title, value, onPress }: MockPressProps) => (
		<Text accessibilityRole="button" accessibilityLabel={label ?? title} onPress={onPress}>
			{value}
		</Text>
	);
	const Container = ({ children }: MockPressProps) => <View>{children}</View>;
	return {
		BottomSheet: Container,
		Card: Container,
		FieldRow: Container,
		Form: Container,
		Touch: Container,
		haptic: jest.fn(),
		Icon: () => null,
		IconButton: () => null,
		ListRow: Pressable,
		Text,
		TextField: Pressable,
		TextLink: () => null,
	};
});

beforeEach(() => {
	mockData = structuredClone(sampleResumeData);
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
});

test("picks an experience's employment type from a sheet and clears it again", async () => {
	const experience = mockData.sections.experience.items[0];
	if (!experience) throw new Error("Missing sample experience");
	mockParams = { id: "resume", section: "experience", item: experience.id };
	const view = await render(<EntryScreen />);

	await fireEvent.press(view.getByRole("button", { name: "Employment type" }));
	await fireEvent.press(view.getByRole("button", { name: "Full-time" }));
	expect(experience.employmentType).toBe("full-time");

	await view.rerender(<EntryScreen />);
	expect(view.getByRole("button", { name: "Employment type" })).toHaveTextContent("Full-time");
	await fireEvent.press(view.getByRole("button", { name: "Employment type" }));
	await fireEvent.press(view.getByRole("button", { name: "Not set" }));
	expect(experience.employmentType).toBe("");
});
