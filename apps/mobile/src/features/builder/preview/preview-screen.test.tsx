import type { ReactNode } from "react";
import { fireEvent, render } from "@testing-library/react-native";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { fitPage } from "../../documents/page-reader";
import { PreviewScreen } from "./preview-screen";

const mockSnapshot = structuredClone(defaultResumeData);
mockSnapshot.basics.name = "Snapshot name";
const mockCurrent = structuredClone(defaultResumeData);
mockCurrent.basics.name = "Current name";
const mockDeliver = jest.fn();
const mockPrepare = jest.fn();
const mockVersion = jest.fn((_resumeId: string, _version: string, page: number) => ({
	version: { data: { data: mockSnapshot } },
	preview: {
		data: {
			pageCount: 2,
			pdfFile: "file:///snapshot.pdf",
			pages: [{ index: page, uri: "file:///page.png", width: 612, height: 792 }],
		},
	},
}));

jest.mock("expo-router", () => ({ useRouter: () => ({}), useLocalSearchParams: () => ({ version: "v1" }) }));
jest.mock("expo-file-system", () => ({ File: jest.fn((uri: string) => ({ uri })) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock("@/dev/storyboard/harness", () => ({ STORYBOARD: false }));
jest.mock("../shared/page-band", () => ({ previewHeroId: (id: string) => id }));
jest.mock("../share/document", () => ({
	useDocumentId: () => "resume",
	useBuilderDocument: () => ({ data: { data: mockCurrent, updatedAt: new Date() } }),
	useRenderedPage: () => ({}),
	DocumentState: () => null,
}));
jest.mock("../download/export-file", () => ({
	prepareExport: (...args: unknown[]) => mockPrepare(...args),
	deliverExport: (...args: unknown[]) => mockDeliver(...args),
}));
jest.mock("@/data", () => ({
	useVersionPreview: (id: string, version: string, page: number) => mockVersion(id, version, page),
	useVersionActions: () => ({}),
}));
jest.mock("@/ui", () => {
	const { View, Text } = jest.requireActual<typeof import("react-native")>("react-native");
	const Action = ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled: boolean }) => (
		<Text onPress={disabled ? undefined : onPress}>{label}</Text>
	);
	return {
		PushScreen: ({ children, barCenter, barEnd }: { children: ReactNode; barCenter: ReactNode; barEnd: ReactNode }) => (
			<View>
				{barCenter}
				{barEnd}
				{children}
			</View>
		),
		PageZoom: View,
		FooterBar: View,
		Text,
		IconButton: Action,
		Button: Action,
		ZoomBar: ({ trailing }: { trailing: { label: string; onPress: () => void } }) => (
			<Text onPress={trailing.onPress}>{trailing.label}</Text>
		),
	};
});

test("the version reader turns pages and shares and reads the same snapshot", async () => {
	const view = await render(<PreviewScreen version />);
	expect(view.getByText("Page 1 of 2")).toBeTruthy();
	await fireEvent.press(view.getByText("Next page"));
	expect(mockVersion).toHaveBeenLastCalledWith("resume", "v1", 1);
	expect(view.getByText("Page 2 of 2")).toBeTruthy();
	await fireEvent.press(view.getByText("Previous page"));
	expect(view.getByText("Page 1 of 2")).toBeTruthy();
	await fireEvent.press(view.getByText("Share PDF"));
	expect(mockDeliver).toHaveBeenCalledWith({ uri: "file:///snapshot.pdf" }, false);
	expect(mockPrepare).not.toHaveBeenCalled();
	await fireEvent.press(view.getByText("Read as text"));
	expect(view.getByText(/Snapshot name/)).toBeTruthy();
	expect(view.queryByText(/Current name/)).toBeNull();
	expect(view.queryByText("Next page")).toBeNull();
	await fireEvent.press(view.getByText("Show page"));
	expect(view.getByText("Page 1 of 2")).toBeTruthy();
});

test("Fit respects the available width, height and actual aspect ratio", () => {
	expect(fitPage(332, 700, { width: 600, height: 800 })).toEqual({ width: 300, height: 400 });
	expect(fitPage(720, 232, { width: 600, height: 800 })).toEqual({ width: 150, height: 200 });
	expect(fitPage(720, 332, { width: 800, height: 600 })).toEqual({ width: 400, height: 300 });
	expect(fitPage(720, 332, { width: 1, height: 10000 })).toEqual({ width: 1, height: 300 });
	expect(fitPage(720, 332, { width: 10000, height: 1 })).toEqual({ width: 688, height: 1 });
	expect(fitPage(720, 332, { width: 0, height: 0 })).toEqual(fitPage(720, 332));
});
