import type { CustomField, ResumeData } from "@reactive-resume/schema/resume/data";
// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { useState } from "react";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { BasicsView, CustomFields } from "./basics-card";

let data: ResumeData;
vi.mock("@/features/resume/builder/draft", () => ({
	useCurrentBuilderResumeSelector: (select: (resume: { id: string; data: ResumeData }) => unknown) =>
		select({ id: "resume", data }),
	useUpdateResumeData: () => (mutate: (draft: ResumeData) => void) => mutate(data),
}));

vi.mock("./picture-settings", () => ({ PictureSettings: () => null }));
vi.mock("./section-view", () => ({ SectionsCrumb: () => null }));
vi.mock("@/components/input/icon-picker", () => ({ IconPicker: () => null }));

it("edits a custom field link inline and returns focus on Escape without losing the address", () => {
	i18n.load("en", {});
	i18n.activate("en");
	function Fixture() {
		const [fields, setFields] = useState<CustomField[]>([
			{ id: "contact", icon: "link", text: "Portfolio", link: "https://example.test" },
		]);
		return (
			<CustomFields
				fields={fields}
				locked={false}
				edit={(_key, mutate) =>
					setFields((current) => {
						const next = structuredClone(current);
						mutate(next);
						return next;
					})
				}
			/>
		);
	}
	render(
		<I18nProvider i18n={i18n}>
			<Fixture />
		</I18nProvider>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Hide from page: Portfolio" }));
	expect(screen.getByRole("textbox", { name: "Field 1" })).toHaveValue("Portfolio");
	fireEvent.click(screen.getByRole("button", { name: "Show on page: Portfolio" }));
	const trigger = screen.getByRole("button", { name: "Edit link" });
	fireEvent.click(trigger);
	const address = screen.getByRole("textbox", { name: "Link address" });
	expect(address).toHaveFocus();
	expect(trigger).toHaveAttribute("aria-expanded", "true");
	fireEvent.change(address, { target: { value: "https://example.test/work" } });
	fireEvent.keyDown(address, { key: "Escape" });
	expect(screen.queryByRole("textbox", { name: "Link address" })).toBeNull();
	expect(trigger).toHaveFocus();
	fireEvent.click(trigger);
	expect(screen.getByRole("textbox", { name: "Link address" })).toHaveValue("https://example.test/work");
});

it("can hide, edit and restore an email, and respects the document lock", () => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
	data = structuredClone(defaultResumeData);
	data.basics.email = "old@example.test";
	const view = (locked: boolean) => (
		<I18nProvider i18n={i18n}>
			<BasicsView locked={locked} />
		</I18nProvider>
	);
	const { rerender } = render(view(false));
	fireEvent.click(screen.getByRole("button", { name: "Hide from page: Email" }));
	rerender(view(false));
	expect(data.basics.hiddenFields).toEqual(["email"]);
	const email = screen.getByRole("textbox", { name: "Email" });
	expect(email).toHaveValue("old@example.test");
	fireEvent.change(email, { target: { value: "new@example.test" } });
	fireEvent.click(screen.getByRole("button", { name: "Show on page: Email" }));
	expect(data.basics.hiddenFields).toEqual([]);
	expect(data.basics.email).toBe("new@example.test");
	rerender(view(true));
	expect(screen.getByRole("button", { name: "Hide from page: Email" })).toBeDisabled();
});
