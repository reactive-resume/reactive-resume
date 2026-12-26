import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { ReactNode } from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { i18n } from "@lingui/core";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { PageScreen } from "./PageScreen";

let mockData: ResumeData;
const mockToast = jest.fn();
const mockSegmented = jest.fn();

jest.mock("../shared/document", () => ({
	BuilderScreen: ({ children, overlay }: { children: ReactNode; overlay?: ReactNode }) => [children, overlay],
	editResume: (recipe: (draft: ResumeData) => void) => recipe(mockData),
	useResumeData: () => mockData,
	useSaveWord: () => "Saved",
}));
jest.mock("./TypographyScreen", () => ({
	FieldLabel: () => null,
	designUndo: (message: string) => mockToast(message),
}));
jest.mock("@/ui", () => {
	const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
	return {
		haptic: () => {},
		BottomSheet: ({ children }: { children: ReactNode }) => children,
		Icon: () => null,
		Text: () => null,
		Switch: () => null,
		IconButton: ({ label, onPress }: { label: string; onPress: () => void }) => <Text onPress={onPress}>{label}</Text>,
		ListRow: ({ title, onPress, trailing }: { title: string; onPress?: () => void; trailing?: ReactNode }) => (
			<>
				<Text onPress={onPress}>{title}</Text>
				{trailing === "caret" ? null : trailing}
			</>
		),
		Segmented: (props: { accessibilityLabel: string; value: string | null }) => {
			mockSegmented(props.accessibilityLabel, props.value);
			return null;
		},
		useSwitchRow: (value: boolean, change: (next: boolean) => void) => ({ onPress: () => change(!value) }),
	};
});

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	mockData = structuredClone(sampleResumeData);
	Object.assign(mockData.metadata.page, { marginX: 14, marginY: 12 });
	mockToast.mockClear();
	mockSegmented.mockClear();
});

test("showing and hiding the sides of even margins changes nothing and offers no Undo", async () => {
	const before = structuredClone(mockData.metadata.page);
	const screen = await render(<PageScreen />);
	await fireEvent.press(screen.getByText("Set each side"));
	expect(screen.getByText("Larger left margin")).toBeTruthy();
	await fireEvent.press(screen.getByText("Set each side"));
	expect(screen.queryByText("Larger left margin")).toBeNull();
	expect(mockData.metadata.page).toEqual(before);
	expect(mockToast).not.toHaveBeenCalled();
});

test("uneven margins select no preset and average out when the sides are switched off", async () => {
	Object.assign(mockData.metadata.page, { marginTop: 12, marginRight: 14, marginBottom: 12, marginLeft: 30 });
	const screen = await render(<PageScreen />);
	expect(mockSegmented).toHaveBeenCalledWith("Margins", null);
	await fireEvent.press(screen.getByText("Set each side"));
	expect(mockData.metadata.page).toMatchObject({ marginX: 22, marginY: 12 });
	expect(mockData.metadata.page).not.toHaveProperty("marginLeft");
	expect(mockToast).toHaveBeenCalledTimes(1);
});

test("a side steps by one point on its own", async () => {
	Object.assign(mockData.metadata.page, { marginTop: 12, marginRight: 14, marginBottom: 12, marginLeft: 30 });
	const screen = await render(<PageScreen />);
	await fireEvent.press(screen.getByText("Larger left margin"));
	expect(mockData.metadata.page).toMatchObject({ marginTop: 12, marginRight: 14, marginBottom: 12, marginLeft: 31 });
});

test("the date format sheet switches to compact dates and back", async () => {
	mockData.metadata.page.dateFormat = "short";
	const before = structuredClone(mockData.metadata.page);
	const screen = await render(<PageScreen />);
	await fireEvent.press(screen.getByText("Mar 2022"));
	await fireEvent.press(screen.getByText("03/22"));
	expect(mockData.metadata.page).toEqual({ ...before, dateFormat: "numeric", shortYear: true });
	expect(mockToast).toHaveBeenCalledWith("Date format changed");

	await screen.rerender(<PageScreen />);
	await fireEvent.press(screen.getByText("03/22"));
	await fireEvent.press(screen.getByText("Mar 2022"));
	expect(mockData.metadata.page).toStrictEqual(before);
});
