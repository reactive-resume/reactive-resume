import { useLayoutEffect } from "react";
import { useSettings } from "@/data";
import { useDeviceLanguage } from "@/i18n";
import { setHapticsEnabled } from "@/ui/motion";
import { useNativeAppearance, useThemeStore } from "@/ui/theme";

/** Restore device settings at session start and reset them when the account is cleared. */
export function DevicePreferences() {
	const { data } = useSettings();
	const preference = data?.theme ?? "system";
	const haptics = data?.haptics ?? true;
	useDeviceLanguage();
	useNativeAppearance();
	useLayoutEffect(() => {
		const state = useThemeStore.getState();
		if (state.preference !== preference) state.setPreference(preference);
		setHapticsEnabled(haptics);
	}, [preference, haptics]);
	return null;
}
