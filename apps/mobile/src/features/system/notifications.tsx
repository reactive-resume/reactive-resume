import { t } from "@lingui/core/macro";
import { digestStringAsync, CryptoDigestAlgorithm } from "expo-crypto";
import * as Notifications from "expo-notifications";
import { useRouter, useRootNavigationState } from "expo-router";
import Storage from "expo-sqlite/kv-store";
import { useEffect } from "react";
import { Platform } from "react-native";
import {
	noticeCategory,
	notificationActions,
	notificationCategories,
	notificationCommand,
	notificationTarget,
	type Notice,
} from "./content";
import { usePlatformActions, useDataBackend, useSettings, useNotifications } from "@/data";
import { showToast } from "@/ui";

export async function requestLocalNotifications() {
	return (await Notifications.requestPermissionsAsync()).granted;
}
const prefix = "rr-today:";
let flight: Promise<void> = Promise.resolve();
/** Serialize refreshes so one unread notice cannot schedule twice during concurrent Today refetches. */
export function syncTodayNotifications(
	scope: string,
	notices: readonly Notice[],
	preferences: Record<string, boolean>,
	current: () => boolean,
) {
	const run = flight
		.catch(() => undefined)
		.then(async () => {
			if (!notices.length || !current()) return;
			const account = await digestStringAsync(CryptoDigestAlgorithm.SHA256, scope);
			if (!current()) return;
			const ledgerKey = `${prefix}${account}`;
			const seen = new Set<string>(JSON.parse(Storage.getItemSync(ledgerKey) ?? "[]"));
			const allowed = (await Notifications.getPermissionsAsync()).granted;
			if (!current()) return;
			const cancel = new Set<string>();
			const pending = notices.flatMap((notice) => {
				const category = noticeCategory(notice);
				const href = notificationTarget(notice);
				const identifier = `${prefix}${account}:${notice.id}`;
				if (!allowed || !category || preferences[category] !== true || notice.readAt || !href) {
					cancel.add(identifier);
					return [];
				}
				return seen.has(notice.id) ? [] : [{ notice, identifier, category, href }];
			});
			// Most read or disabled reminders were never scheduled. Query the OS once instead of
			// dispatching a native cancellation for every row in a potentially long history.
			if (cancel.size) {
				const scheduled = await Notifications.getAllScheduledNotificationsAsync();
				for (const { identifier } of scheduled) {
					if (!current()) return;
					if (cancel.has(identifier)) await Notifications.cancelScheduledNotificationAsync(identifier);
				}
			}
			if (!pending.length || !current()) return;
			const labels = notificationCategories();
			const buttons = notificationActions();
			for (const [id, name] of Object.entries(labels)) {
				if (!current()) return;
				if (Platform.OS === "android")
					await Notifications.setNotificationChannelAsync(id, {
						name,
						importance: Notifications.AndroidImportance.DEFAULT,
					});
				await Notifications.setNotificationCategoryAsync(id, buttons[id as keyof typeof buttons]);
			}
			for (const { notice, category, href, identifier } of pending) {
				if (!current()) return;
				if (seen.has(notice.id)) continue;
				await Notifications.scheduleNotificationAsync({
					identifier,
					content: {
						title: notice.title,
						body: notice.body,
						categoryIdentifier: category,
						data: { href, account, applicationId: notice.applicationId },
					},
					trigger: Platform.OS === "android" ? { channelId: category } : null,
				});
				if (!current()) {
					await Notifications.cancelScheduledNotificationAsync(identifier);
					await Notifications.dismissNotificationAsync(identifier);
					return;
				}
				seen.add(notice.id);
				Storage.setItemSync(ledgerKey, JSON.stringify([...seen]));
			}
		});
	flight = run;
	return run;
}

/** Lead mounts once under DataProvider, after session restoration. No push token or remote push registration. */
export function TodayNotifications() {
	const notifications = useNotifications();
	const settings = useSettings();
	const { scope, backend } = useDataBackend();
	const router = useRouter();
	const ready = !!useRootNavigationState()?.key;
	const response = Notifications.useLastNotificationResponse();
	const actions = usePlatformActions();
	const categories = settings.data?.notificationCategories;
	useEffect(() => {
		if (!scope || backend.kind !== "real" || !notifications.data || !categories) return;
		let current = true;
		void syncTodayNotifications(scope, notifications.data, categories, () => current).catch(() => {
			if (current) showToast({ message: t`Notifications couldn't sync. Today still shows everything.` });
		});
		return () => {
			current = false;
		};
	}, [scope, backend.kind, notifications.data, categories]);
	useEffect(() => {
		if (!scope || backend.kind !== "real" || !ready || !response) return;
		let current = true;
		void digestStringAsync(CryptoDigestAlgorithm.SHA256, scope)
			.then((account) => {
				if (!current) return;
				const data = response.notification.request.content.data;
				Notifications.clearLastNotificationResponse();
				if (data?.account !== account) return;
				const command = notificationCommand(response.actionIdentifier, data);
				if (!command) return;
				if (command.kind === "log-followup") {
					void actions
						.run("applications.logFollowUp", { id: command.applicationId })
						.then(() => Notifications.dismissNotificationAsync(response.notification.request.identifier))
						.catch(() => showToast({ message: t`Couldn't log the follow-up. Try again.` }));
					return;
				}
				router.replace(command.href.startsWith("/applications") ? "/applications" : "/");
				router.push(command.href);
			})
			.catch(() => {
				if (current) showToast({ message: t`Couldn't open this notification. Open Today to continue.` });
			});
		return () => {
			current = false;
		};
	}, [scope, backend.kind, ready, response, router, actions]);
	useEffect(() => {
		if (!scope || backend.kind !== "real") return;
		return () => {
			const cleanup = flight
				.catch(() => undefined)
				.then(async () => {
					const account = await digestStringAsync(CryptoDigestAlgorithm.SHA256, scope);
					const owned = `${prefix}${account}:`;
					const requests = await Notifications.getAllScheduledNotificationsAsync();
					for (const request of requests)
						if (request.identifier.startsWith(owned))
							await Notifications.cancelScheduledNotificationAsync(request.identifier);
					const delivered = await Notifications.getPresentedNotificationsAsync();
					for (const notification of delivered)
						if (notification.request.identifier.startsWith(owned))
							await Notifications.dismissNotificationAsync(notification.request.identifier);
				});
			flight = cleanup.catch(() => {
				showToast({ message: t`Couldn't clear local notifications. Clear them in your device settings.` });
			});
		};
	}, [scope, backend.kind]);
	return null;
}
