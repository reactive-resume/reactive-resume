import { Client } from "pg";
import { expect, test } from "../fixtures/test";

test("acknowledged stage move persists through close during Undo", async ({ authPage: page }, info) => {
	const created = await page.request.post("/api/openapi/applications", {
		data: { company: "Fictional Cedar", role: "Platform engineer", status: "applied" },
	});
	await expect(created).toBeOK();
	const id: string = await created.json();
	await page.goto("/dashboard/applications");
	await page.locator(`tr[data-application-id="${id}"] [data-application-open]`).focus();
	await page.keyboard.press("5");
	await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
	await page.screenshot({ path: info.outputPath("stage-move-undo.png"), animations: "disabled" });
	const pending = await page.request.get(`/api/openapi/applications/${id}`);
	await expect(pending).toBeOK();
	expect((await pending.json()).status).toBe("applied");
	await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
	await Promise.all([page.waitForEvent("close"), page.close({ runBeforeUnload: true })]);
	const sql = new Client({ connectionString: process.env.DATABASE_URL });
	await sql.connect();
	try {
		// Read SQL before reopening: persistence must not rely on recovery in another page.
		await expect
			.poll(async () => (await sql.query("select status from application where id = $1", [id])).rows[0]?.status)
			.toBe("offer");
		const stored = (await sql.query("select activity from application where id = $1", [id])).rows[0];
		expect(
			stored.activity.filter(
				(entry: { type: string; stage?: string }) => entry.type === "stage" && entry.stage === "offer",
			),
		).toHaveLength(1);
	} finally {
		await sql.end();
	}
});

test("editing a job keeps keyboard focus through the sheet transition", async ({ authPage: page }) => {
	const created = await page.request.post("/api/openapi/applications", {
		data: { company: "Fictional Cedar", role: "Platform engineer", status: "applied" },
	});
	await expect(created).toBeOK();
	const id: string = await created.json();
	await page.goto(`/dashboard/applications/${id}`);

	const opener = page.locator("[data-details-trigger]");
	const details = page.getByRole("dialog", { name: "Details", exact: true });
	const edit = page.getByRole("dialog", { name: "Edit application", exact: true });
	const sheets = page.locator('[data-slot="sheet-content"]');
	await opener.press("Enter");
	for (let attempt = 0; attempt < 2; attempt++) {
		await details.getByRole("button", { name: "Application options" }).press("Enter");
		await page.getByRole("menuitem", { name: /^Edit details/ }).press("Enter");
		await expect(edit).toBeVisible();
		// Wait for the outgoing sheet to finish restoring focus.
		await expect(sheets).toHaveCount(1);
		await expect(edit.and(page.locator(":focus-within"))).toBeVisible();

		await page.keyboard.press("Escape");
		await expect(details).toBeVisible();
		await expect(sheets).toHaveCount(1);
		await expect(details.and(page.locator(":focus-within"))).toBeVisible();
	}
	await page.keyboard.press("Escape");
	await expect(opener).toBeFocused();
});
