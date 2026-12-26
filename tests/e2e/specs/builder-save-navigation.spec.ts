import type { Page, TestInfo } from "@playwright/test";
import { createSampleResumeFromDashboard, openSidebarSection } from "../fixtures/resume";
import { expect, test } from "../fixtures/test";

const updateUrl = "**/api/rpc/resume/update";
function waitSave(page: Page) {
	return page.waitForResponse(
		(response) => new URL(response.url()).pathname === "/api/rpc/resume/update" && response.ok(),
	);
}
async function clickDashboardWithoutNavigationWait(page: Page) {
	const dashboardLink = page.getByRole("link", { name: "Back to documents", exact: true });
	const box = await dashboardLink.boundingBox();
	if (!box) throw new Error("Dashboard navigation button is not visible.");
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function prepareNavigationTest(page: Page, testInfo: TestInfo) {
	await createSampleResumeFromDashboard(page, testInfo);
	await page.reload();
	await openSidebarSection(page, "Basics");
	const warmup = waitSave(page);
	await page.getByLabel("Headline", { exact: true }).fill("Navigation fixture ready");
	await warmup;
	return page.url();
}

test("reuses the library page after reading and refreshes it after an autosave", async ({ authPage: page }) => {
	const name = "Library navigation";
	const created = await page.request.post("/api/openapi/resumes", { data: { name, tags: [], withSampleData: true } });
	await expect(created).toBeOK();
	let reads = 0;
	page.on("request", (request) => {
		const path = new URL(request.url()).pathname;
		const list = "/api/rpc/documents/page";
		if (path === list || (path.endsWith("/__batch__") && request.postData()?.includes(list))) reads++;
	});

	const options = page.getByRole("button", { name: `Options for ${name}`, exact: true });
	const editor = page.locator("[data-document-key]").filter({ has: options }).getByRole("link").first();
	const back = page.getByRole("link", { name: "Back to documents", exact: true });
	await page.goto("/dashboard/documents?view=list");
	await expect(editor).toBeVisible();
	expect(reads).toBe(1);
	await editor.click();
	await back.click();
	await expect(editor).toBeVisible();
	expect(reads).toBe(1);

	await editor.click();
	await openSidebarSection(page, "Basics");
	const saved = waitSave(page);
	await page.getByLabel("Headline", { exact: true }).fill("Changed while the library was closed");
	await saved;
	await back.click();
	await expect(editor).toBeVisible();
	expect(reads).toBe(2);
});

test("retains the current draft when saving during navigation fails", async ({ authPage: page }, testInfo) => {
	const url = await prepareNavigationTest(page, testInfo);
	let attempts = 0;
	await page.route(updateUrl, async (route) => {
		attempts++;
		await route.abort("failed");
	});
	await page.getByRole("textbox", { name: "Full name", exact: true }).fill("Keep unsaved draft");
	await expect(page.getByRole("alert").filter({ hasText: "Not saved" })).toBeVisible();
	await clickDashboardWithoutNavigationWait(page);
	await expect.poll(() => attempts).toBe(2);
	await expect(page.getByRole("alert").filter({ hasText: "Not saved" })).toBeVisible();
	expect(page.url()).toBe(url);
	await expect(page.getByRole("textbox", { name: "Full name", exact: true })).toHaveValue("Keep unsaved draft");
	await page.unroute(updateUrl);
	await clickDashboardWithoutNavigationWait(page);
	await page.waitForURL(/\/dashboard/);
	await page.goto(url);
	await expect(page.getByRole("textbox", { name: "Full name", exact: true })).toHaveValue("Keep unsaved draft");
});
