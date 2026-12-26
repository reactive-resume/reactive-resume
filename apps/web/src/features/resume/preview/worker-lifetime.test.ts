import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createWorkerLifetime } from "./worker-lifetime";

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function hide(hidden: boolean) {
	Object.assign(document, { hidden });
	document.dispatchEvent(new Event("visibilitychange"));
}

it("waits for outstanding work, including teardown, even after the grace period", () => {
	const stop = vi.fn();
	const lifetime = createWorkerLifetime(stop);
	lifetime.busy();
	hide(true);
	vi.advanceTimersByTime(60_000);
	expect(stop).not.toHaveBeenCalled();
	lifetime.idle();
	expect(stop).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("resets the grace period on return and removes listeners before another worker starts", () => {
	const stop = vi.fn();
	const lifetime = createWorkerLifetime(stop);
	const unsubscribe = vi.spyOn(document, "removeEventListener");
	lifetime.busy();
	lifetime.idle();
	hide(true);
	vi.advanceTimersByTime(9_000);
	hide(false);
	vi.advanceTimersByTime(4_000);
	expect(stop).not.toHaveBeenCalled();
	lifetime.busy();
	hide(true);
	lifetime.idle();
	vi.advanceTimersByTime(11_000);
	expect(stop).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1_000);
	expect(stop).toHaveBeenCalledOnce();
	expect(unsubscribe).toHaveBeenCalledOnce();
	lifetime.busy();
	lifetime.idle();
	lifetime.cancel();
	hide(false);
	hide(true);
	expect(vi.getTimerCount()).toBe(0);
	expect(unsubscribe).toHaveBeenCalledTimes(2);
});

it("cancels early release if a new document is loading when the tab becomes visible", () => {
	const stop = vi.fn();
	const lifetime = createWorkerLifetime(stop);
	hide(true);
	lifetime.busy();
	vi.advanceTimersByTime(14_000);
	hide(false);
	lifetime.idle();
	vi.advanceTimersByTime(20_000);
	expect(stop).not.toHaveBeenCalled();
	vi.advanceTimersByTime(10_000);
	expect(stop).toHaveBeenCalledOnce();
});
