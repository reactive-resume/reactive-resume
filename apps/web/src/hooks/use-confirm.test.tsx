// @vitest-environment happy-dom

import { act, fireEvent, renderHook, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { confirmOperation, ConfirmDialogProvider, useConfirm, usePrompt } from "./use-confirm";

type HookWrapperProps = {
	children: React.ReactNode;
};

beforeAll(() => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
});

const wrapper = ({ children }: HookWrapperProps) => <ConfirmDialogProvider>{children}</ConfirmDialogProvider>;

describe("useConfirm", () => {
	it("resolves false when the dialog is dismissed", async () => {
		const { result } = renderHook(() => useConfirm(), { wrapper });

		let promise!: Promise<boolean>;
		await act(() => {
			promise = result.current("Heading");
		});

		// Click the cancel button to close.
		const cancelBtn = document.body.querySelector('button[type="button"][data-slot="alert-dialog-cancel"]');
		// Fallback: cancel buttons in shadcn/base-ui dialogs usually carry role="button" + text.
		const buttons = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"));
		const cancel = buttons.find((b) => /cancel/i.test(b.textContent ?? ""));

		await act(() => {
			((cancelBtn as HTMLButtonElement | null) ?? cancel)?.click();
		});

		await expect(promise).resolves.toBe(false);
	});
});

it("dismisses an operation confirmation when its request is aborted", async () => {
	const { unmount } = renderHook(() => useConfirm(), { wrapper });
	const controller = new AbortController();
	let promise!: Promise<boolean>;
	await act(() => {
		promise = confirmOperation("Share fictional data?", { signal: controller.signal });
	});
	await act(() => controller.abort());
	await expect(promise).resolves.toBe(false);
	unmount();
});

it("shows a prompt helper below its input and preserves empty submission", async () => {
	const { result } = renderHook(() => usePrompt(), { wrapper });
	let answer!: Promise<string | null>;
	await act(() => {
		answer = result.current("Link address", {
			description: "Leave empty to remove the link.",
			confirmText: "Add link",
		});
	});
	const field = screen.getByRole("textbox", { name: "Link address" });
	const helper = screen.getByText("Leave empty to remove the link.");
	expect(field.compareDocumentPosition(helper) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	expect(screen.getByRole("alertdialog")).toHaveAttribute("aria-describedby", helper.id);
	fireEvent.click(screen.getByRole("button", { name: "Add link" }));
	await expect(answer).resolves.toBe("");
});

it("discards a replaced prompt's draft and answers with the text currently in the field", async () => {
	const { result } = renderHook(() => usePrompt(), { wrapper });
	let first!: Promise<string | null>;
	let second!: Promise<string | null>;
	await act(() => {
		first = result.current("Name", { defaultValue: "Original" });
	});
	fireEvent.change(screen.getByRole("textbox"), { target: { value: "Unsaved" } });
	await act(() => {
		second = result.current("Name", { defaultValue: "Original" });
	});
	await expect(first).resolves.toBeNull();
	const field = screen.getByRole("textbox");
	expect(field).toHaveValue("Original");
	fireEvent.change(field, { target: { value: "Replacement" } });
	fireEvent.keyDown(field, { key: "Enter" });
	await expect(second).resolves.toBe("Replacement");
});

it("releases an unanswered confirmation when its provider unmounts", async () => {
	const { unmount } = renderHook(() => useConfirm(), { wrapper });
	let answer!: Promise<boolean>;
	await act(() => {
		answer = confirmOperation("Continue?", {});
	});
	unmount();
	await expect(answer).resolves.toBe(false);
	await expect(confirmOperation("Continue?", {})).resolves.toBe(false);
});
