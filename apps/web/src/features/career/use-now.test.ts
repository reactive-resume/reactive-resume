// @vitest-environment happy-dom

import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useNow } from "./use-now";

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it("shares a minute tick across cards, catches up on visibility and releases the last subscription", () => {
	vi.useFakeTimers();
	const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
	const every = vi.spyOn(window, "setInterval");
	const clear = vi.spyOn(window, "clearInterval");
	const first = renderHook(useNow);
	const second = renderHook(useNow);
	const start = first.result.current;
	expect(every).toHaveBeenCalledTimes(1);
	expect(second.result.current).toBe(start);
	act(() => vi.advanceTimersByTime(60_000));
	expect(first.result.current.getTime()).toBe(start.getTime() + 60_000);
	expect(second.result.current).toBe(first.result.current);
	first.unmount();
	visibility.mockReturnValue(true);
	act(() => vi.advanceTimersByTime(120_000));
	expect(second.result.current.getTime()).toBe(start.getTime() + 60_000);
	visibility.mockReturnValue(false);
	act(() => {
		document.dispatchEvent(new Event("visibilitychange"));
	});
	expect(second.result.current.getTime()).toBe(start.getTime() + 180_000);
	second.unmount();
	expect(clear).toHaveBeenCalledWith(every.mock.results[0]?.value);
});
