import { act, render } from "@testing-library/react-native";
import { Text } from "react-native";
import { useLocalValue, writeLocal } from "./local-state";
import Storage, { resetFixtureStorage } from "./storage";

const mockContext = { scope: "storyboard", generation: 1 };
jest.mock("./provider", () => ({ useDataBackend: () => mockContext }));
jest.mock("./scope", () => ({ assertDataScope: jest.fn() }));
jest.mock("expo-sqlite/kv-store", () => ({ __esModule: true, default: {} }));

test("local readers update by key, do not reread unchanged values, and release cached data on unmount", async () => {
	resetFixtureStorage();
	const read = jest.spyOn(Storage, "getItemSync");
	function Value({ name }: { name: string }) {
		const value = useLocalValue(name, "");
		return <Text>{value.value}</Text>;
	}
	const first = await render(<Value name="draft" />);
	read.mockClear();
	await act(() => writeLocal("storyboard", "another", "unrelated"));
	await first.rerender(<Value name="draft" />);
	await act(() => writeLocal("storyboard", "draft", "latest"));
	expect(first.getByText("latest")).toBeTruthy();
	expect(read).not.toHaveBeenCalled();
	await first.unmount();
	writeLocal("storyboard", "draft", "after unmount");
	const second = await render(<Value name="draft" />);
	expect(second.getByText("after unmount")).toBeTruthy();
	await second.rerender(<Value name="another" />);
	expect(second.getByText("unrelated")).toBeTruthy();
	read.mockRestore();
});
