// @vitest-environment happy-dom
import type { Application } from "../../types";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Activity } from "./activity";

const { addNote } = vi.hoisted(() => ({ addNote: vi.fn() }));

vi.mock("../../use-application-lanes", () => ({ useApplicationLanes: () => ({ lanes: [] }) }));
vi.mock("../../use-application-actions", () => ({ useInvalidateApplications: () => vi.fn() }));
vi.mock("@/features/career/shared", () => ({
	useCareerTime: () => ({
		format: (value: Date | string, options: Intl.DateTimeFormatOptions) =>
			new Intl.DateTimeFormat("en-US", { timeZone: "America/Halifax", ...options }).format(new Date(value)),
		day: () => "Date",
		timeZone: "America/Halifax",
	}),
	useNow: () => new Date(),
}));
vi.mock("@/hooks/use-confirm", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/libs/orpc/client", () => ({
	orpc: {
		applications: Object.fromEntries(
			["addNote", "updateTimelineEntry", "deleteTimelineEntry"].map((name) => [
				name,
				{ mutationOptions: () => ({ mutationFn: name === "addNote" ? addNote : vi.fn() }) },
			]),
		),
	},
}));
it("does not repeat a localized reply label and keeps a custom note's canonical qualifier", () => {
	i18n.loadAndActivate({ locale: "fr-FR", messages: { "7KxR8x": "Réponse donnée" } });
	const application = {
		id: "app",
		status: "applied",
		laneId: null,
		activity: [
			{
				id: "translated",
				type: "note",
				at: new Date(),
				text: "Réponse donnée",
				followedUp: { kind: "reply", stageEntryId: null },
			},
			{
				id: "custom",
				type: "note",
				at: new Date(),
				text: "Custom note",
				followedUp: { kind: "reply", stageEntryId: null },
			},
			{
				id: "legacy",
				type: "note",
				at: new Date(),
				text: "Legacy note",
				followedUp: { stageEntryId: null },
			},
		],
	} as Application;
	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={new QueryClient()}>
				<Activity application={application} onOpenInterview={() => {}} />
			</QueryClientProvider>
		</I18nProvider>,
	);
	expect(screen.getByText("Réponse donnée", { exact: true })).toBeVisible();
	expect(screen.getByText("Réponse donnée · Custom note", { exact: true })).toBeVisible();
	expect(screen.getByText("Followed up · Legacy note", { exact: true })).toBeVisible();
});

afterEach(() => vi.useRealTimers());

it("logs an update on the account's calendar day", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-11-30T01:30:00Z"));
	i18n.loadAndActivate({ locale: "en", messages: {} });
	const application = {
		id: "app",
		status: "applied",
		laneId: null,
		activity: [
			{ id: "older", type: "note", at: new Date("2026-11-28T12:00:00Z"), text: "Older note" },
			{ id: "legacy", type: "note", at: new Date("2026-11-30T01:15:00Z"), text: "Legacy note" },
			{ id: "dated", type: "note", at: new Date("2026-11-29T12:00:00Z"), text: "Dated note" },
			{ id: "later", type: "note", at: new Date("2026-11-29T12:00:00Z"), text: "Second dated note" },
		],
	} as Application;

	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={new QueryClient()}>
				<Activity application={application} onOpenInterview={() => {}} />
			</QueryClientProvider>
		</I18nProvider>,
	);

	fireEvent.change(screen.getByRole("textbox", { name: "Log an update" }), { target: { value: "New note" } });
	fireEvent.click(screen.getByRole("button", { name: "Log" }));
	await waitFor(() => expect(addNote.mock.calls[0]?.[0]).toEqual({ id: "app", text: "New note", date: "2026-11-29" }));

	const rows = screen.getAllByRole("listitem");
	expect(rows.map((row) => row.textContent)).toEqual([
		"Mon, Nov 30Legacy note",
		"Sun, Nov 29Second dated note",
		"Sun, Nov 29Dated note",
		"Sat, Nov 28Older note",
	]);
});
