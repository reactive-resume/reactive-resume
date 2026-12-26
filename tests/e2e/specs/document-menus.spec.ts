import { expect, test } from "../fixtures/test";

test("the shared menus use the active document and return focus to its trigger", async ({ authPage: page }) => {
	const names = ["Portfolio one", "Portfolio two"];
	for (const name of names) {
		const created = await page.request.post("/api/openapi/resumes", { data: { name, tags: [], withSampleData: true } });
		await expect(created).toBeOK();
	}

	const rename = page.getByRole("menuitem", { name: "Rename", exact: true });
	const input = page.getByRole("textbox", { name: "Name", exact: true });
	for (const view of ["grid", "list"]) {
		await page.goto(`/dashboard/documents?view=${view}`);
		for (const name of names) {
			const options = page.getByRole("button", { name: `Options for ${name}`, exact: true });
			await options.focus();
			await page.keyboard.press("Enter");
			await expect(rename).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(options).toBeFocused();
			await expect(rename).toBeHidden();

			await page
				.locator("[data-document-key]")
				.filter({ has: options })
				.getByRole("link")
				.first()
				.click({ button: "right" });
			await rename.click();
			await expect(input).toHaveValue(name);
			await input.press("Escape");
			await expect(input).toBeHidden();
			await expect(rename).toBeHidden();
		}
	}
});
