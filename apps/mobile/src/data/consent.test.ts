const mockValues = new Map<string, string>();
let mockScope: string | null = "alex";
jest.mock("expo-sqlite/kv-store", () => ({
	__esModule: true,
	default: {
		getItemSync: (key: string) => mockValues.get(key) ?? null,
		setItemSync: (key: string, value: string) => mockValues.set(key, value),
		removeItemSync: (key: string) => mockValues.delete(key),
	},
}));
jest.mock("@/auth/session", () => ({ getAccountScope: () => mockScope }));
import { ensureApproved, setConsentPresenter, approveRecurring, recurringStatus } from "./consent";
import {
	approvalsForConnection,
	approveSend,
	chooseConsent,
	ensureStoryboardApproved,
	resetConnectionApproval,
	setSharingMode,
	sharingMode,
} from "./consent";

test("local alternative is explicit and never approves remote sharing", async () => {
	mockScope = "local-choice";
	const connection = { id: "local", provider: "ollama", host: "http://localhost:11434", keyFingerprint: "v1" };
	setConsentPresenter(async () => ({ outcome: "local" }));
	expect(await chooseConsent({ kind: "file", connection, scope: mockScope })).toEqual({ outcome: "local" });
	expect(await ensureApproved("file", connection)).toBe(false);
	expect(approvalsForConnection(connection)).toEqual([]);
});
test("reset one connection preserves others and invalidates open approval dialogs", async () => {
	mockScope = "reset-account";
	const a = { id: "a", provider: "openai", host: "https://api.openai.com", keyFingerprint: "v1" };
	const b = { ...a, id: "b" };
	setConsentPresenter(async () => true);
	await ensureApproved("file", a);
	await ensureApproved("audio", b);
	resetConnectionApproval("a");
	expect(approvalsForConnection(a)).toEqual([]);
	expect(approvalsForConnection(b)).toEqual(["audio"]);
	let finish!: (value: boolean) => void;
	setConsentPresenter(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	const pending = ensureApproved("file", a);
	resetConnectionApproval("a");
	setConsentPresenter(async () => false);
	await ensureApproved("file", a);
	finish(true);
	expect(await pending).toBe(false);
	expect(approvalsForConnection(a)).toEqual([]);
});
test("approval is per account, connection and kind; key changes reset it and pause recurring work", async () => {
	const presenter = jest.fn(async () => true);
	setConsentPresenter(presenter);
	const connection = { id: "work", provider: "openai", host: "https://api.openai.com", keyFingerprint: "v1" };
	await ensureApproved("file", connection);
	await ensureApproved("file", connection);
	expect(presenter).toHaveBeenCalledTimes(1);
	await ensureApproved("audio", connection);
	expect(presenter).toHaveBeenCalledTimes(2);
	const approval = approveRecurring(connection);
	const changed = { ...connection, keyFingerprint: "v2" };
	expect(recurringStatus(approval, changed)).toBe("paused");
	await ensureApproved("file", changed);
	expect(presenter).toHaveBeenCalledTimes(3);
	await ensureApproved("file", connection);
	expect(presenter).toHaveBeenCalledTimes(4);
	mockScope = "other";
	await ensureApproved("file", connection);
	expect(presenter).toHaveBeenCalledTimes(5);
});
test("account switch while presenter is open cannot approve another account", async () => {
	mockScope = "alex";
	setConsentPresenter(async () => {
		mockScope = "other";
		return true;
	});
	expect(
		await ensureApproved("chat", { id: "work", provider: "openai", host: "api.openai.com", keyFingerprint: "v3" }),
	).toBe(false);
});

describe("how often sending asks", () => {
	const connection = {
		id: "work",
		provider: "openai",
		host: "https://api.openai.com",
		keyFingerprint: "v1",
		recipientVersion: "model-a",
	};
	const presenter = jest.fn(async () => ({ approved: true, remember: true }));
	beforeEach(() => {
		mockValues.clear();
		mockScope = "modes";
		presenter.mockClear();
		setConsentPresenter(presenter);
	});
	test("defaults to the first time only, and is kept per account", () => {
		expect(sharingMode()).toBe("first");
		setSharingMode("allow");
		expect(sharingMode()).toBe("allow");
		mockScope = "someone-else";
		expect(sharingMode()).toBe("first");
	});
	test("always ask leaves the question to each request, whatever was approved before", async () => {
		await approveSend("chat", connection);
		setSharingMode("ask");
		expect(await ensureApproved("chat", connection)).toBe(true);
		expect(presenter).toHaveBeenCalledTimes(1);
		await approveSend("chat", connection);
		await approveSend("chat", connection);
		expect(presenter).toHaveBeenCalledTimes(3);
	});
	test("always allow asks once per connection, and again when its key or model changes", async () => {
		setSharingMode("allow");
		await approveSend("chat", connection);
		await approveSend("file", connection);
		expect(presenter).toHaveBeenCalledTimes(1);
		await approveSend("file", { ...connection, recipientVersion: "model-b" });
		await approveSend("file", { ...connection, recipientVersion: "model-b", keyFingerprint: "v2" });
		expect(presenter).toHaveBeenCalledTimes(3);
	});
	test("web research asks once for the service it uses", async () => {
		await approveSend("chat", connection);
		await approveSend("chat", connection, "Research", "exa");
		await approveSend("chat", connection, "Research", "exa");
		expect(presenter).toHaveBeenCalledTimes(2);
		await approveSend("chat", connection, "Research", "tavily");
		expect(presenter).toHaveBeenCalledTimes(3);
	});
	test("a send that isn't remembered asks once, by its request", async () => {
		const once = jest.fn(async () => ({ approved: true, remember: false }));
		setConsentPresenter(once);
		expect(await ensureStoryboardApproved("chat", connection)).toBe(true);
		expect(await approveSend("chat", connection)).toBe(true);
		expect(once).toHaveBeenCalledTimes(1);
	});
	test("a declined request is not remembered", async () => {
		setSharingMode("allow");
		setConsentPresenter(async () => ({ approved: false, remember: false }));
		expect(await approveSend("chat", connection)).toBe(false);
		expect(approvalsForConnection(connection)).toEqual([]);
	});
	test("approvals saved by an earlier app version still count", async () => {
		const { recipientVersion: _none, ...earlier } = connection;
		await approveSend("chat", earlier);
		await approveSend("chat", connection);
		expect(presenter).toHaveBeenCalledTimes(1);
	});
});
