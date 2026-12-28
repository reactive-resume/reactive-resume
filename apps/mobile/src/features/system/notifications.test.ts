import * as Notifications from "expo-notifications";
import Storage from "expo-sqlite/kv-store";
import { Platform } from "react-native";
import { notificationActions, notificationCommand, notificationTarget, type Notice } from "./content";
import { syncTodayNotifications } from "./notifications";

jest.mock("@lingui/core", () => ({
	i18n: { _: (value: { message?: string; id: string }) => value.message ?? value.id },
}));
jest.mock("expo-router", () => ({}));
jest.mock("@/data", () => ({}));
jest.mock("@/ui", () => ({ showToast: jest.fn() }));
jest.mock("expo-crypto", () => ({
	CryptoDigestAlgorithm: { SHA256: "sha256" },
	digestStringAsync: async (_algorithm: string, value: string) => `hash-${value}`,
}));
jest.mock("expo-sqlite/kv-store", () => {
	const values = new Map<string, string>();
	return {
		getItemSync: (key: string) => values.get(key) ?? null,
		setItemSync: (key: string, value: string) => values.set(key, value),
		clear: () => values.clear(),
	};
});
jest.mock("expo-notifications", () => ({
	AndroidImportance: { DEFAULT: 5 },
	setNotificationChannelAsync: jest.fn(async () => {}),
	getPermissionsAsync: jest.fn(async () => ({ granted: true })),
	getAllScheduledNotificationsAsync: jest.fn(async () => []),
	scheduleNotificationAsync: jest.fn(async () => "scheduled"),
	cancelScheduledNotificationAsync: jest.fn(async () => {}),
	dismissNotificationAsync: jest.fn(async () => {}),
	setNotificationCategoryAsync: jest.fn(async () => {}),
}));
const notice: Notice = {
	id: "notice",
	userId: "fixture",
	applicationId: "lumen",
	key: "briefing",
	notice: { type: "briefing", company: "Lumen", role: "Designer" },
	title: "Briefing ready",
	body: "Open briefing",
	url: null,
	readAt: null,
	emailedAt: null,
	emailAttemptedAt: null,
	createdAt: new Date(0),
	updatedAt: new Date(0),
};
beforeEach(() => {
	jest.clearAllMocks();
	Storage.clear();
	jest
		.mocked(Notifications.getPermissionsAsync)
		.mockResolvedValue({ granted: true } as Notifications.NotificationPermissionsStatus);
});
it("skips native work on empty history and only cancels pending reminders for this account", async () => {
	await syncTodayNotifications("a", [], {}, () => true);
	expect(Notifications.getPermissionsAsync).not.toHaveBeenCalled();
	const rows = Array.from({ length: 160 }, (_, index) => ({ ...notice, id: String(index), readAt: new Date(0) }));
	jest
		.mocked(Notifications.getAllScheduledNotificationsAsync)
		.mockResolvedValueOnce(
			["rr-today:hash-a:8", "rr-today:hash-b:8", "rr-today:hash-a:999", "another-channel"].map(
				(identifier) => ({ identifier }) as Notifications.NotificationRequest,
			),
		);
	await syncTodayNotifications("a", rows, { interviews: true }, () => true);
	expect(Notifications.getAllScheduledNotificationsAsync).toHaveBeenCalledTimes(1);
	expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledTimes(1);
	expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith("rr-today:hash-a:8");
	expect(Notifications.setNotificationCategoryAsync).not.toHaveBeenCalled();
	expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
});
it("stops processing the schedule if the account changes during the native lookup", async () => {
	let current = true;
	jest.mocked(Notifications.getAllScheduledNotificationsAsync).mockImplementationOnce(async () => {
		current = false;
		return [{ identifier: "rr-today:hash-a:notice" } as Notifications.NotificationRequest];
	});
	await syncTodayNotifications("a", [notice, { ...notice, id: "next" }], {}, () => current);
	expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
});
it("does not send when permission or category is off", async () => {
	await syncTodayNotifications("scope", [notice], {}, () => true);
	expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
	jest
		.mocked(Notifications.getPermissionsAsync)
		.mockResolvedValue({ granted: false } as Notifications.NotificationPermissionsStatus);
	await syncTodayNotifications("scope", [notice], { interviews: true }, () => true);
	expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
});
it("serializes refreshes and persists deduplication per account", async () => {
	await Promise.all([
		syncTodayNotifications("a", [notice], { interviews: true }, () => true),
		syncTodayNotifications("a", [notice], { interviews: true }, () => true),
	]);
	expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
	if (Platform.OS === "android") {
		expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith("interviews", {
			name: expect.any(String),
			importance: Notifications.AndroidImportance.DEFAULT,
		});
	} else expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
	expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
		expect.objectContaining({ trigger: Platform.OS === "android" ? { channelId: "interviews" } : null }),
	);
	await syncTodayNotifications("b", [notice], { interviews: true }, () => true);
	expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(2);
});
it("removes an in-flight notification if its account changes", async () => {
	let current = true;
	jest.mocked(Notifications.scheduleNotificationAsync).mockImplementationOnce(async () => {
		current = false;
		return "scheduled";
	});
	await syncTodayNotifications("a", [notice], { interviews: true }, () => current);
	expect(Notifications.dismissNotificationAsync).toHaveBeenCalledWith("rr-today:hash-a:notice");
});
it("routes notices from typed content, never the server URL", () => {
	expect(notificationTarget({ ...notice, applicationId: "a/b" })).toBe("/applications/a%2Fb/prepare");
	expect(notificationTarget({ ...notice, applicationId: null })).toBeNull();
});
it("turns action buttons into routes, and Log follow-up into a command that doesn't open the app", () => {
	const data = { href: "/applications/fieldnote/messages", applicationId: "fieldnote" };
	expect(notificationCommand("expo.modules.notifications.actions.DEFAULT", data)).toEqual({
		kind: "open",
		href: data.href,
	});
	expect(notificationCommand("draft-followup", data)).toEqual({
		kind: "open",
		href: "/applications/fieldnote/messages",
	});
	expect(notificationCommand("log-followup", data)).toEqual({ kind: "log-followup", applicationId: "fieldnote" });
	expect(notificationCommand("practise", { href: "/applications/lumen/prepare", applicationId: "lumen" })).toEqual({
		kind: "open",
		href: "/applications/lumen/practise",
	});
	expect(notificationCommand("log-followup", { href: "https://evil.example" })).toBeNull();
	expect(
		notificationActions().followUps.find((a) => a.identifier === "log-followup")?.options.opensAppToForeground,
	).toBe(false);
});
