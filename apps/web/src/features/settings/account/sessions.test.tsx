// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionsRow } from "./sessions";

const live = vi.hoisted(() => vi.fn());
vi.mock("@/libs/auth/client", () => ({
	authClient: {
		useSession: live,
		listSessions: async () => ({
			data: [
				{ id: "a", token: "this-device", userAgent: "Firefox/100", updatedAt: new Date() },
				{ id: "b", token: "another-device", userAgent: "Chrome/100", updatedAt: new Date() },
			],
		}),
	},
}));
vi.mock("@reactive-resume/ui/components/toast", () => ({ toast: { add: vi.fn() } }));

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

it("checks the live session on demand and never offers revocation for an uncertain identity", async () => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
	const client = new QueryClient();
	const current = { user: { id: "owner" }, session: { token: "this-device" } };
	const devices = () => (
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={client}>
				<SessionsRow accountId="owner" />
			</QueryClientProvider>
		</I18nProvider>
	);
	const view = render(devices());
	const manage = await screen.findByRole("button", { name: "Manage sessions" });
	expect(live).not.toHaveBeenCalled();
	live.mockReturnValue({ data: null, isPending: true });
	fireEvent.click(manage);
	const actions = () => screen.queryAllByRole("button", { name: /^Sign out of / });
	expect(actions()).toHaveLength(0);
	for (const state of [
		{ data: current, isRefetching: true },
		{ data: current, error: new Error("offline") },
		{ data: { ...current, user: { id: "other" } } },
		{ data: { ...current, session: { token: "replaced" } } },
	]) {
		live.mockReturnValue(state);
		view.rerender(devices());
		expect(actions()).toHaveLength(0);
	}
	live.mockReturnValue({ data: current });
	view.rerender(devices());
	expect(actions()).toHaveLength(1);
	expect(screen.getByRole("button", { name: "Sign out of Chrome" })).toBeVisible();
	client.clear();
});
