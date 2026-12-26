import { createSampleResumeFromDashboard } from "../fixtures/resume";
import { expect, test } from "../fixtures/test";

test("keeps colors independent across design panels, undo and reload", async ({ authPage: page }, testInfo) => {
	await createSampleResumeFromDashboard(page, testInfo);
	await page.getByRole("tab", { name: "Design", exact: true }).click();
	await page
		.getByRole("button", { name: /^Layout/ })
		.first()
		.click();
	const categories = page.getByRole("navigation", { name: "Design categories" });
	await categories.getByRole("button", { name: "Color", exact: true }).click();
	const text = page.getByRole("textbox", { name: "Text", exact: true });
	const background = page.getByRole("textbox", { name: "Background", exact: true });
	const original = await background.inputValue();
	const saved = () =>
		page.waitForResponse((response) => new URL(response.url()).pathname === "/api/rpc/resume/update" && response.ok());
	const first = saved();
	await text.fill("#234");
	await text.blur();
	await expect(text).toHaveValue("#223344");
	await first;

	const transparent = "rgba(240, 242, 244, 0.5)";
	const second = saved();
	await background.fill(transparent);
	await background.blur();
	await expect(background).toHaveValue(transparent);
	await second;
	const undo = saved();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(background).toHaveValue(original);
	await expect(text).toHaveValue("#223344");
	await undo;

	await categories.getByRole("button", { name: "Typography", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Typography", exact: true })).toBeVisible();
	await categories.getByRole("button", { name: "Color", exact: true }).click();
	await expect(text).toHaveValue("#223344");
	await page.reload();
	await expect(text).toHaveValue("#223344");
	await expect(background).toHaveValue(original);
});
