import { act, renderHook } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import { setTimeZone } from "./clock";
import { useVisibleClock } from "./visible-clock";

let mockFocused = true;
jest.mock("expo-router", () => ({ useIsFocused: () => mockFocused }));

afterEach(() => {
	jest.useRealTimers();
	jest.restoreAllMocks();
	setTimeZone();
});

test("the minute clock ticks on the boundary, pauses in the background and catches up on focus", async () => {
	jest.useFakeTimers({ now: new Date("2026-12-31T23:59:59.100Z") });
	setTimeZone("UTC");
	let notify: (state: AppStateStatus) => void = () => {};
	const remove = jest.fn();
	jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
		notify = listener;
		return { remove };
	});
	const hook = await renderHook(useVisibleClock);
	await act(() => notify("active"));
	const initial = hook.result.current;
	await act(() => jest.advanceTimersByTime(899));
	expect(hook.result.current).toBe(initial);
	await act(() => jest.advanceTimersByTime(1));
	const midnight = hook.result.current;
	expect(midnight.now.toISOString()).toBe("2027-01-01T00:00:00.000Z");
	await act(() => notify("background"));
	setTimeZone("Asia/Kolkata");
	await act(() => jest.advanceTimersByTime(2 * 60_000));
	expect(hook.result.current).toBe(midnight);
	await act(() => notify("active"));
	expect(hook.result.current.zone).toBe("Asia/Kolkata");
	expect(hook.result.current.now.getUTCMinutes()).toBe(2);
	mockFocused = false;
	await hook.rerender(undefined);
	expect(remove).toHaveBeenCalled();
	await act(() => jest.advanceTimersByTime(60_000));
	expect(hook.result.current.now.getUTCMinutes()).toBe(2);
	mockFocused = true;
	await hook.rerender(undefined);
	await act(() => notify("active"));
	expect(hook.result.current.now.getUTCMinutes()).toBe(3);
	await hook.unmount();
});
