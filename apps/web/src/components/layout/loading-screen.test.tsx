// @vitest-environment happy-dom

import { render, screen } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { LoadingScreen } from "./loading-screen";
import { getLocaleMessages } from "@/libs/locale";

it("labels the initial loader before the first catalog arrives and translates later navigations", async () => {
	expect(i18n.locale).toBeFalsy();
	const initial = render(<LoadingScreen />);
	expect(screen.getByRole("status", { name: "Loading" })).toBeVisible();
	initial.unmount();

	i18n.loadAndActivate(await getLocaleMessages("de-DE"));
	render(<LoadingScreen />);
	expect(screen.getByRole("status", { name: "Laden" })).toBeVisible();
});
