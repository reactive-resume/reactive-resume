// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useThumbnailVisibility } from "./use-thumbnail-visibility";

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("shares one observer and only delays the first scroll to a new card", () => {
	vi.useFakeTimers();
	const observe = vi.fn();
	const unobserve = vi.fn();
	const disconnect = vi.fn();
	let notify!: (element: Element, fraction: number) => void;
	const observer = vi.fn(function Observer(callback: IntersectionObserverCallback) {
		notify = (target, intersectionRatio) => {
			const entry = { target, isIntersecting: intersectionRatio > 0, intersectionRatio } as IntersectionObserverEntry;
			act(() => callback([entry], {} as IntersectionObserver));
		};
		return { observe, unobserve, disconnect };
	});
	vi.stubGlobal("IntersectionObserver", observer);
	const first = document.createElement("div");
	const second = document.createElement("div");
	const ref = { current: first };
	const other = { current: second };
	const a = renderHook(() => useThumbnailVisibility(ref));
	const b = renderHook(() => useThumbnailVisibility(other));
	const c = renderHook(() => useThumbnailVisibility(ref, true));
	expect(observer).toHaveBeenCalledTimes(1);
	expect(observe).toHaveBeenCalledTimes(2);
	expect(c.result.current).toBe(true);
	notify(first, 1);
	notify(second, 0.05);
	expect(a.result.current).toBe(true);
	expect(b.result.current).toBe(false);
	notify(second, 0.8);
	act(() => void vi.advanceTimersByTime(150));
	notify(second, 0);
	act(() => void vi.advanceTimersByTime(400));
	expect(b.result.current).toBe(false);
	notify(second, 1);
	act(() => void vi.advanceTimersByTime(300));
	expect(b.result.current).toBe(true);
	notify(second, 0);
	expect(b.result.current).toBe(false);
	notify(second, 0.5);
	expect(b.result.current).toBe(true);
	a.unmount();
	expect(disconnect).not.toHaveBeenCalled();
	b.unmount();
	c.unmount();
	expect(unobserve).toHaveBeenCalledTimes(2);
	expect(disconnect).toHaveBeenCalledTimes(1);
});
