import { startAiStub } from "../fixtures/ai-stub";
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

test("a follow-up chat message asks again only when the setting says so", async ({ authPage: page }) => {
	test.setTimeout(90_000);
	const created = await page.request.post("/api/openapi/ai-providers", {
		data: { label: "Stub", provider: "openai-compatible", model: "stub", baseURL: stub.baseURL, apiKey: "stub-key" },
	});
	expect(created.ok(), await created.text()).toBe(true);
	const { id } = (await created.json()) as { id: string };
	const tested = await page.request.post(`/api/openapi/ai-providers/${id}/test`);
	expect(tested.ok(), await tested.text()).toBe(true);

	const dialog = page.getByRole("alertdialog", { name: "Share data with Stub?" });
	// A reply that asks something has its own Send; the composer's comes last.
	const sendButton = page.getByRole("button", { name: "Send", exact: true }).last();
	const send = async (text: string) => {
		await page.getByLabel("Message the coach").fill(text);
		await sendButton.click();
	};
	const settled = () => expect(sendButton).toBeVisible({ timeout: 20_000 });
	const conversation = page.getByRole("region", { name: "Conversation", exact: true });

	await page.goto("/dashboard/career/coach");
	await send("First question");
	await expect(dialog.getByRole("checkbox", { name: /Don't ask again for chats/ })).toBeChecked();
	await dialog.getByRole("button", { name: "Allow this operation", exact: true }).click();
	await expect(conversation.getByText("First question")).toBeVisible({ timeout: 20_000 });
	await settled();

	await send("Second question");
	await expect(conversation.getByText("Second question")).toBeVisible({ timeout: 20_000 });
	await expect(dialog).toBeHidden();
	await settled();

	await page.goto("/dashboard/settings/ai");
	await page.getByRole("button", { name: "Ask before sending to AI: First time only" }).click();
	await page.getByRole("menuitemradio", { name: "Always ask" }).click();
	await expect(page.getByRole("button", { name: "Ask before sending to AI: Always ask" })).toBeVisible();

	await page.goto("/dashboard/career/coach");
	await send("Third question");
	await expect(dialog).toBeVisible({ timeout: 20_000 });
	await expect(dialog.getByRole("checkbox")).toHaveCount(0);
	await dialog.getByRole("button", { name: "Don't share", exact: true }).click();
	await expect(dialog).toBeHidden();
});
