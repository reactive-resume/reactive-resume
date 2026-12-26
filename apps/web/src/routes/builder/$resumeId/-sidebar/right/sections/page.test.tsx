// @vitest-environment happy-dom
import type { DesignSource } from "@/features/resume/editor/design/source";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { PageSectionBuilder } from "./page";
import { DesignSourceProvider } from "@/features/resume/editor/design/source";

// The provider below supplies the design; the open resume isn't read.
vi.mock("@/features/resume/builder/draft", () => ({
	useBuilderResumeSelector: () => undefined,
	useUpdateResumeData: () => vi.fn(),
}));

const metadata = structuredClone(defaultResumeData.metadata);
const write = vi.fn<DesignSource["write"]>((_key, mutate) => mutate(metadata));

const renderPage = () =>
	render(
		<I18nProvider i18n={i18n}>
			<DesignSourceProvider value={{ metadata, write }}>
				<PageSectionBuilder />
			</DesignSourceProvider>
		</I18nProvider>,
	);

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	metadata.page = structuredClone(defaultResumeData.metadata.page);
	write.mockClear();
});
afterEach(cleanup);

describe("page margins", () => {
	it("shows and hides the sides of even margins without an edit", () => {
		renderPage();
		fireEvent.click(screen.getByRole("button", { name: "Set each side" }));
		expect(screen.getByLabelText("Bottom", { selector: "input" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Same on opposite sides" }));
		expect(screen.queryByLabelText("Bottom", { selector: "input" })).toBeNull();
		expect(write).not.toHaveBeenCalled();
	});

	it("averages uneven margins in one edit", () => {
		Object.assign(metadata.page, { marginTop: 12, marginRight: 14, marginBottom: 12, marginLeft: 30 });
		renderPage();
		fireEvent.click(screen.getByRole("button", { name: "Same on opposite sides" }));
		expect(write).toHaveBeenCalledTimes(1);
		expect(metadata.page).toMatchObject({ marginX: 22, marginY: 12 });
		expect(metadata.page).not.toHaveProperty("marginLeft");
	});
});

it("switches to compact dates and back", () => {
	const before = structuredClone(metadata.page);
	const view = renderPage();
	fireEvent.click(screen.getByRole("radio", { name: "03/22" }));
	expect(metadata.page).toEqual({ ...before, dateFormat: "numeric", shortYear: true });

	view.unmount();
	renderPage();
	expect(screen.getByRole("radio", { name: "03/22" })).toBeChecked();
	fireEvent.click(screen.getByRole("radio", { name: "03/2022" }));
	expect(metadata.page).toStrictEqual({ ...before, dateFormat: "numeric" });
});
