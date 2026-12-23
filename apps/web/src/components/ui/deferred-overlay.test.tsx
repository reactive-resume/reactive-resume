// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { lazy } from "react";
import { DeferredOverlay } from "./deferred-overlay";

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-GB", messages: {} });
});
afterEach(() => cleanup());

function makeSheet() {
	const renderSheet = vi.fn(({ open }: { open: boolean }) => <div hidden={!open}>Sheet</div>);
	let finish!: () => void;
	const load = vi.fn(
		() =>
			new Promise<{ default: typeof renderSheet }>((resolve) => {
				finish = () => resolve({ default: renderSheet });
			}),
	);
	const Sheet = lazy(load);
	const tree = (open: boolean) => (
		<DeferredOverlay open={open}>
			<Sheet open={open} />
		</DeferredOverlay>
	);
	return { tree, load, renderSheet, finish: () => act(async () => finish()) };
}

it("loads only on first open, then preserves the child through close and reopen", async () => {
	const sheet = makeSheet();
	const view = render(sheet.tree(false));
	expect(sheet.load).not.toHaveBeenCalled();
	expect(view.queryByRole("status")).toBeNull();

	view.rerender(sheet.tree(true));
	expect(view.getByRole("status")).toBeDefined();
	await sheet.finish();
	const content = view.getByText("Sheet");
	expect(content.hidden).toBe(false);
	expect(view.queryByRole("status")).toBeNull();

	view.rerender(sheet.tree(false));
	expect(content.isConnected && content.hidden).toBe(true);
	view.rerender(sheet.tree(true));
	expect(view.getByText("Sheet")).toBe(content);
	expect(content.hidden).toBe(false);
	expect(sheet.load).toHaveBeenCalledTimes(1);
});

it("does not open a cancelled dialog when its import settles", async () => {
	const sheet = makeSheet();
	const view = render(sheet.tree(false));
	view.rerender(sheet.tree(true));
	expect(sheet.load).toHaveBeenCalledTimes(1);
	view.rerender(sheet.tree(false));
	await sheet.finish();
	expect(view.queryByRole("status")).toBeNull();
	expect(sheet.renderSheet).not.toHaveBeenCalled();
});

it("opens a sheet requested on the initial render", async () => {
	const sheet = makeSheet();
	const view = render(sheet.tree(true));
	await sheet.finish();
	expect(view.getByText("Sheet").hidden).toBe(false);
});
