import { act, fireEvent, render } from "@testing-library/react-native";
import { Text } from "react-native";
import { GestureHandlerRootView, State } from "react-native-gesture-handler";
import { fireGestureHandler, getByGestureTestId } from "react-native-gesture-handler/jest-utils";
import { setUpTests } from "react-native-reanimated";
import { BottomSheet, SheetList } from "./BottomSheet";

jest.unmock("react-native-reanimated");
jest.mock("react-native-gesture-handler", () => {
	jest.requireActual("react-native-gesture-handler/jestSetup");
	return jest.requireActual("react-native-gesture-handler");
});
jest.mock("react-native-safe-area-context", () => ({
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
setUpTests();
afterEach(() => {
	jest.useRealTimers();
});

test("a fast downward swipe inside a scrolled picker stays in the list, the handle can still dismiss it", async () => {
	jest.useFakeTimers();
	const close = jest.fn();
	const screen = await render(
		<GestureHandlerRootView>
			<BottomSheet title="Documents" height={480} startOpenAt={0} onClose={close}>
				<SheetList
					data={Array.from({ length: 240 }, (_, i) => String(i))}
					keyExtractor={(item) => item}
					renderItem={({ item }) => <Text>{item}</Text>}
				/>
			</BottomSheet>
		</GestureHandlerRootView>,
	);
	expect(screen.getByText("0")).toBeTruthy();
	expect(screen.queryByText("239")).toBeNull();
	await fireEvent(screen.getByTestId("sheet-body"), "layout", {
		nativeEvent: { layout: { x: 0, y: 72, width: 390, height: 408 } },
	});
	await fireEvent.scroll(screen.getByTestId("sheet-list"), {
		nativeEvent: {
			contentOffset: { x: 0, y: 1600 },
			layoutMeasurement: { width: 390, height: 408 },
			contentSize: { width: 390, height: 16000 },
		},
	});
	const swipe = async (y: number) => {
		await act(() =>
			fireGestureHandler(getByGestureTestId("sheet-pan"), [
				{ state: State.BEGAN, y },
				{ state: State.ACTIVE, y, translationY: 30 },
				{ state: State.ACTIVE, y, translationY: 165 },
				{ state: State.END, y, translationY: 165, velocityY: 1600 },
			]),
		);
		await act(async () => jest.advanceTimersByTime(600));
	};
	await swipe(140);
	expect(close).not.toHaveBeenCalled();
	await swipe(24);
	expect(close).toHaveBeenCalledTimes(1);
});
