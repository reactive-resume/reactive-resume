// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { TagChips } from "./tag-chips";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function observeChips() {
	const observed = new Set<HTMLElement>();
	let resize = (_entries: ResizeObserverEntry[]) => {};
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(callback: typeof resize) {
				resize = callback;
			}
			observe(element: HTMLElement) {
				observed.add(element);
			}
			unobserve(element: HTMLElement) {
				observed.delete(element);
			}
			disconnect() {
				observed.clear();
			}
		},
	);
	return {
		observed,
		notify(available: number, targets = [...observed]) {
			const entries = targets.map((target) => {
				const inlineSize = target.hasAttribute("data-tag")
					? target.textContent === "Design systems"
						? 110
						: 48
					: available;
				return { target, borderBoxSize: [{ inlineSize }] } as unknown as ResizeObserverEntry;
			});
			act(() => resize(entries));
		},
	};
}

it("leaves out whole tags that do not fit and restores their keyboard access when space grows", () => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
	const { notify } = observeChips();
	render(<TagChips fit tags={["Design systems", "Hybrid"]} onSelect={vi.fn()} />);
	notify(100);
	expect(screen.queryByRole("button")).not.toBeInTheDocument();
	const tags = screen.getAllByRole("button", { hidden: true });
	expect(tags.map((tag) => tag.textContent)).toEqual(["Design systems", "Hybrid"]);
	expect(tags.every((tag) => tag.tabIndex === -1)).toBe(true);
	const row = tags[0]?.parentElement;
	if (!row) throw new Error("Missing chip row");
	notify(130, [row]);
	expect(screen.getAllByRole("button")).toHaveLength(1);
	notify(200, [row]);
	expect(screen.getByRole("button", { name: "Filter by Design systems" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Filter by Hybrid" })).toHaveProperty("tabIndex", 0);
});

it("releases filtered rows without stopping observations on the remaining row", () => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
	const { observed, notify } = observeChips();
	const a = render(<TagChips fit tags={["Hybrid"]} onSelect={vi.fn()} />);
	const b = render(<TagChips fit tags={["Design systems"]} onSelect={vi.fn()} />);
	notify(80);
	expect(screen.getByRole("button")).toHaveTextContent("Hybrid");
	a.unmount();
	expect(observed.size).toBe(2);
	notify(140);
	expect(screen.getByRole("button")).toHaveTextContent("Design systems");
	b.unmount();
	expect(observed.size).toBe(0);
});
