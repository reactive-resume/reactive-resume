import type { Locale } from "@reactive-resume/utils/locale";
import { i18n } from "@lingui/core";
import { getLocales, useLocales } from "expo-localization";
import Storage from "expo-sqlite/kv-store";
import { useEffect } from "react";
import { I18nManager, Platform, Settings } from "react-native";
import {
	defaultLocale,
	getPreferredLocale,
	isLocale,
	isRTL,
	localeSchema,
	supportedLocales,
} from "@reactive-resume/utils/locale";
// Local language choices win; unconfigured devices restore the account language or follow expo-localization.
// Catalogs are apps/mobile/locales/*.po, seeded from the web catalogs by scripts/seed-locales.mjs.
import { loadCatalog } from "./catalog";
import { loadInterfaceFormats } from "./intl";

const storageKey = "locale";
let activation = 0;
export const selectableLocales = __DEV__ ? localeSchema.options : supportedLocales;

/** The supported locale closest to the device's preferred languages. */
export function getDeviceLocale(locales: readonly { languageTag: string }[] = getLocales()): Locale {
	// Both operating systems can expand zh-TW to a script tag. A generic zh fallback is Simplified.
	return getPreferredLocale(
		locales.map(({ languageTag }) => (/^zh-(Hant|HK|MO)(-|$)/i.test(languageTag) ? "zh-TW" : languageTag)),
	);
}

/** Android can switch the per-app language in Settings without restarting the React runtime. */
export function useDeviceLanguage() {
	const locale = getDeviceLocale(useLocales());
	useEffect(() => {
		if (locale === i18n.locale || getLocalePreference()) return;
		let current = true;
		void activateLocale(locale, () => current);
		return () => {
			current = false;
		};
	}, [locale]);
}

/** The user's override, or null to follow the device. */
export function getLocalePreference(): Locale | null {
	const stored = Storage.getItemSync(storageKey);
	return isLocale(stored) && selectableLocales.includes(stored) ? stored : null;
}

/** An explicit System choice must survive account language restoration. */
export function hasLocalePreference(): boolean {
	return Storage.getItemSync(storageKey) === "system" || getLocalePreference() !== null;
}

/**
 * Saves the override (null follows the device) and activates it. Changing between a left-to-right and a
 * right-to-left language only flips the layout after the app restarts: React Native reads the direction at launch.
 * Returns true when a restart is needed.
 */
export function setLocalePreference(value: Locale | null): Promise<boolean> {
	const locale = value && selectableLocales.includes(value) ? value : null;
	Storage.setItemSync(storageKey, locale ?? "system");
	return activateLocale(locale ?? getDeviceLocale());
}

/** Loads and activates a catalog. Returns true when the layout direction changes on the next launch. */
export async function activateLocale(value: Locale, current = () => true) {
	const request = ++activation;
	const locale = selectableLocales.includes(value) ? value : defaultLocale;
	const { messages } = await loadCatalog(locale).catch(() => loadCatalog(defaultLocale));
	if (request !== activation || !current()) return false;
	loadInterfaceFormats(locale);
	i18n.loadAndActivate({ locale, messages });

	const rtl = isRTL(locale);
	if (Platform.OS === "ios") {
		// expo-localization resets forceRTL at launch; UIKit's persisted direction survives that reset.
		Settings.set({ AppleTextDirection: rtl, NSForceRightToLeftWritingDirection: rtl });
	}
	if (I18nManager.isRTL === rtl) return false;
	I18nManager.allowRTL(rtl);
	I18nManager.forceRTL(rtl);
	return true;
}

/** Activates the preferred locale at startup. */
export function initI18n() {
	return activateLocale(getLocalePreference() ?? getDeviceLocale());
}

export { i18n };
