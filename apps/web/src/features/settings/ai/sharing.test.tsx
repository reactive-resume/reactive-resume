// @vitest-environment happy-dom

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { SharingSettings } from "./page";
import { readSharing, rememberSharing, saveSharingMode } from "@/libs/orpc/ai-sharing";

vi.mock("@/libs/auth/account-scope", async (original) => ({
	...(await original<typeof import("@/libs/auth/account-scope")>()),
	getAccountId: () => "owner",
}));
vi.mock("../integrations/hooks/use-has-usable-ai-provider", () => ({
	useHasUsableAiProvider: () => ({
		providers: [{ id: "provider-a", recipientVersion: "recipient-a", label: "Fictional provider" }],
		hasUsableProvider: true,
	}),
}));

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	localStorage.clear();
});
const show = () =>
	render(
		<I18nProvider i18n={i18n}>
			<SharingSettings />
		</I18nProvider>,
	);

it("saves how often to ask for this account", async () => {
	show();
	fireEvent.click(screen.getByRole("button", { name: /First time only/ }));
	fireEvent.click(await screen.findByRole("menuitemradio", { name: "Always ask" }));
	expect(readSharing("owner").mode).toBe("ask");
	expect(screen.getByRole("button", { name: /Always ask/ })).toBeTruthy();
});
it("lists a remembered connection and forgets it on Reset", () => {
	saveSharingMode("owner", "allow");
	rememberSharing(
		"owner",
		"provider-a",
		{ connection: '["provider-a","recipient-a"]', kind: "chat" },
		readSharing("owner"),
	);
	show();
	expect(screen.getByText("Fictional provider")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "Reset: Fictional provider" }));
	expect(readSharing("owner")).toMatchObject({ mode: "allow", approvals: {} });
	expect(readSharing("owner").approvals).toEqual({});
	expect(screen.queryByText("Fictional provider")).toBeNull();
});
