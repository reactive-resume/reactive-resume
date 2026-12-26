import { readFile } from "node:fs/promises";
import { createSampleResumeFromDashboard, makeResumePublic, openSharePrivacy } from "../fixtures/resume";
import { expect, test } from "../fixtures/test";

test("highlights contact details without navigating away from the shared preview", async ({
	authPage: owner,
}, info) => {
	await createSampleResumeFromDashboard(owner, info);
	await makeResumePublic(owner);
	await openSharePrivacy(owner);
	const frame = owner.locator('iframe[title="Web page preview"]');
	await expect(frame).toHaveAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox");
	const contact = frame.contentFrame().locator("[data-contact-detail]").first();
	const toggle = owner.getByRole("switch", { name: "Hide contact details", exact: true });
	await expect(contact).toBeVisible();
	const initial = await contact.evaluate(() => performance.timeOrigin);
	const history = await owner.evaluate(() => window.history.length);

	await toggle.hover();
	await expect(contact).toHaveCSS("outline-style", "dashed");
	await owner.mouse.move(1, 1);
	await expect(contact).toHaveCSS("outline-style", "none");
	await toggle.focus();
	await expect(contact).toHaveCSS("outline-style", "dashed");
	expect(await contact.evaluate(() => performance.timeOrigin)).toBe(initial);
	expect(await owner.evaluate(() => window.history.length)).toBe(history);

	await toggle.click();
	await expect(toggle).toBeChecked();
	await expect(frame.contentFrame().locator(".rr")).toBeVisible();
	await expect(frame.contentFrame().locator("[data-contact-detail]")).toHaveCount(0);
});

test("counts a visitor's PDF download without counting the preview", async ({ browser, authPage: page }, testInfo) => {
	test.setTimeout(60_000);
	await createSampleResumeFromDashboard(page, testInfo);
	const resumeId = new URL(page.url()).pathname.split("/")[2];
	const statisticsUrl = `/api/openapi/resumes/${resumeId}/statistics`;
	const readStatistics = async () => {
		const response = await page.request.get(statisticsUrl);
		expect(response.ok()).toBe(true);
		return response.json();
	};
	const publicUrl = await makeResumePublic(page);

	const anonymous = await browser.newPage();
	try {
		await anonymous.goto(publicUrl);
		await expect(anonymous.getByRole("link", { name: "Download PDF" })).toBeVisible();
		await expect.poll(readStatistics).toMatchObject({ views: 1, downloads: 0, lastDownloadedAt: null });

		const downloaded = anonymous.waitForEvent("download");
		await anonymous.getByRole("link", { name: "Download PDF" }).click();
		const download = await downloaded;
		expect(await download.failure()).toBeNull();
		const downloadPath = await download.path();
		if (!downloadPath) throw new Error("The browser did not save the PDF");
		expect((await readFile(downloadPath)).subarray(0, 5).toString()).toBe("%PDF-");
		await expect.poll(readStatistics).toMatchObject({ views: 1, downloads: 1, lastDownloadedAt: expect.any(String) });
		// Two UTC days, summed: a visit that straddles midnight still adds up.
		const daily = await page.request.get(`${statisticsUrl}/daily?days=2`);
		expect(daily.ok()).toBe(true);
		const days = (await daily.json()) as { views: number; downloads: number }[];
		expect(days.reduce((sum, day) => sum + day.views, 0)).toBe(1);
		expect(days.reduce((sum, day) => sum + day.downloads, 0)).toBe(1);
	} finally {
		await anonymous.close();
	}
});
