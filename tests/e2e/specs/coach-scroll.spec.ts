import { approveLocalStubOperations } from "../fixtures/ai-consent";
import { startAiStub } from "../fixtures/ai-stub";
import { COACH_ANSWER } from "../fixtures/ai-stub-career";
import { expect, test } from "../fixtures/test";

// The stub is a local provider, so the server must allow a loopback base URL.
test.skip(process.env.FLAG_ALLOW_UNSAFE_AI_BASE_URL !== "true", "Needs FLAG_ALLOW_UNSAFE_AI_BASE_URL=true");

let stub: Awaited<ReturnType<typeof startAiStub>>;
test.beforeAll(async () => {
	stub = await startAiStub();
});
test.afterAll(async () => {
	await stub?.close();
});

test("scrolls a long coach conversation under the pointer and keeps the composer in view", async ({
	authPage: page,
}) => {
	test.setTimeout(60_000);
	await approveLocalStubOperations(page);
	const created = await page.request.post("/api/openapi/ai-providers", {
		data: { label: "Stub", provider: "openai-compatible", model: "stub", baseURL: stub.baseURL, apiKey: "stub-key" },
	});
	expect(created.ok(), await created.text()).toBe(true);
	const { id } = (await created.json()) as { id: string };
	const tested = await page.request.post(`/api/openapi/ai-providers/${id}/test`);
	expect(tested.ok(), await tested.text()).toBe(true);

	await page.setViewportSize({ width: 2560, height: 1440 });
	await page.goto("/dashboard/career/coach");
	const composer = page.getByLabel("Message the coach");
	const lines = Array.from({ length: 120 }, (_, index) => `Role ${index + 1} on my list`);
	await composer.fill(lines.join("\n"));
	await page.getByRole("button", { name: "Send", exact: true }).click();
	const conversation = page.getByRole("region", { name: "Conversation", exact: true });
	await expect(conversation.getByText(COACH_ANSWER)).toBeAttached({ timeout: 20_000 });
	// Send is back once the reply has settled, so nothing follows it to the end while the test scrolls.
	await expect(page.getByRole("button", { name: "Send", exact: true })).toBeAttached();

	await conversation.evaluate((element) => element.scrollTo({ top: 0, behavior: "instant" }));
	await conversation.hover({ position: { x: 200, y: 200 } });
	await page.mouse.wheel(0, 400);
	await expect.poll(() => conversation.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
	await expect(composer).toBeInViewport({ ratio: 1 });
});
