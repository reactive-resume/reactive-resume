import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { useBreakpoint } from "./use-breakpoint";

let width = 1440;
const listeners = new Set<() => void>();

Object.defineProperty(window, "matchMedia", {
	writable: true,
	configurable: true,
	value: vi.fn().mockImplementation((query: string) => {
		const min = Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0);
		return {
			get matches() {
				return width >= min;
			},
			media: query,
			addEventListener: (_: string, listener: () => void) => listeners.add(listener),
			removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
		};
	}),
});

describe("useBreakpoint", () => {
	it("shares media queries across subscribers and removes the last listener on unmount", () => {
		const { result, unmount } = renderHook(() => useBreakpoint());
		const second = renderHook(() => useBreakpoint());
		expect(window.matchMedia).toHaveBeenCalledTimes(3);
		expect(listeners.size).toBe(1);
		expect(result.current).toBe("wide");

		act(() => {
			width = 800;
			for (const listener of listeners) listener();
		});

		expect(result.current).toBe("tablet");
		expect(second.result.current).toBe("tablet");
		unmount();
		expect(listeners.size).toBe(1);
		act(() => {
			width = 390;
			for (const listener of listeners) listener();
		});
		expect(second.result.current).toBe("mobile");
		second.unmount();
		expect(listeners.size).toBe(0);
	});
});
