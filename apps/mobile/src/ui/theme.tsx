import { useLayoutEffect } from "react";
import { Appearance } from "react-native";
import { create } from "zustand";
import { colors, shadows, type ThemeName } from "./tokens";

export type ThemePreference = "system" | "light" | "dark";

type ThemeState = {
	system: ThemeName;
	preference: ThemePreference;
	/** Storyboard scenarios pin a theme regardless of the preference. */
	override: ThemeName | null;
	setPreference: (preference: ThemePreference) => void;
	setOverride: (override: ThemeName | null) => void;
};

export const useThemeStore = create<ThemeState>((set) => ({
	system: Appearance.getColorScheme() ?? "light",
	preference: "system",
	override: null,
	setPreference: (preference) => set({ preference }),
	setOverride: (override) => set({ override }),
}));

/** One native subscription for the app. Keep the keyboard, dialogs and system bars in the same mode. */
export function useNativeAppearance() {
	const mode = useThemeStore((state) => state.override ?? state.preference);
	useLayoutEffect(() => {
		if (mode !== "system") {
			Appearance.setColorScheme(mode);
			return () => Appearance.setColorScheme("auto");
		}
		const update = () => {
			const system = Appearance.getColorScheme() ?? "light";
			if (useThemeStore.getState().system !== system) useThemeStore.setState({ system });
		};
		const subscription = Appearance.addChangeListener(update);
		update();
		return () => subscription.remove();
	}, [mode]);
}

const resolvedTheme = ({ override, preference, system }: ThemeState) =>
	override ?? (preference === "system" ? system : preference);
export function useThemeName(): ThemeName {
	return useThemeStore(resolvedTheme);
}

const themes = {
	light: { name: "light", colors: colors.light, shadows: shadows.light },
	dark: { name: "dark", colors: colors.dark, shadows: shadows.dark },
} as const;

export function useTheme() {
	return themes[useThemeName()];
}
