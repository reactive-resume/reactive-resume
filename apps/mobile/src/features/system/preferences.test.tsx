import { act, render } from "@testing-library/react-native";
import { Appearance, Text } from "react-native";
import { DevicePreferences } from "./preferences";
import { setHapticsEnabled } from "@/ui/motion";
import { useThemeName, useThemeStore, type ThemePreference } from "@/ui/theme";

let mockSettings: { theme: ThemePreference; haptics: boolean } | undefined;
jest.mock("@/data", () => ({ useSettings: () => ({ data: mockSettings }) }));
jest.mock("@/i18n", () => ({ useDeviceLanguage: jest.fn() }));
jest.mock("@/ui/motion", () => ({ setHapticsEnabled: jest.fn() }));

function Sample() {
	const name = useThemeName();
	return <Text>{name}</Text>;
}

function App() {
	return (
		<>
			<DevicePreferences />
			<Sample />
			<Sample />
		</>
	);
}

afterEach(() => {
	jest.restoreAllMocks();
	jest.clearAllMocks();
	useThemeStore.setState({ preference: "system", system: "light", override: null });
});

test("restores native appearance and haptics, then drops the old account preference on sign-out", async () => {
	const scheme = jest.spyOn(Appearance, "setColorScheme").mockImplementation(() => {});
	jest.spyOn(Appearance, "getColorScheme").mockReturnValue("light");
	mockSettings = { theme: "dark", haptics: false };
	const view = await render(<App />);
	expect(view.getAllByText("dark")).toHaveLength(2);
	expect(scheme).toHaveBeenLastCalledWith("dark");
	expect(setHapticsEnabled).toHaveBeenLastCalledWith(false);
	mockSettings = undefined;
	await view.rerender(<App />);
	expect(view.getAllByText("light")).toHaveLength(2);
	expect(scheme).toHaveBeenLastCalledWith("auto");
	expect(setHapticsEnabled).toHaveBeenLastCalledWith(true);
	await view.unmount();
});

test("system mode uses one listener and a pinned theme leaves the saved preference alone", async () => {
	mockSettings = { theme: "system", haptics: true };
	const get = jest.spyOn(Appearance, "getColorScheme").mockReturnValue("light");
	const subscribe = jest.spyOn(Appearance, "addChangeListener");
	jest.spyOn(Appearance, "setColorScheme").mockImplementation(() => {});
	const view = await render(<App />);
	expect(subscribe).toHaveBeenCalledTimes(1);
	get.mockReturnValue("dark");
	await act(() => subscribe.mock.calls[0]?.[0]({ colorScheme: "dark" }));
	expect(view.getAllByText("dark")).toHaveLength(2);
	await act(() => useThemeStore.getState().setOverride("light"));
	expect(view.getAllByText("light")).toHaveLength(2);
	expect(useThemeStore.getState().preference).toBe("system");
	await act(() => useThemeStore.getState().setOverride(null));
	expect(view.getAllByText("dark")).toHaveLength(2);
	await view.unmount();
});
