import { t } from "@lingui/core/macro";
import { useMemo, useSyncExternalStore } from "react";
import { useDataBackend } from "./provider";
import { assertDataScope } from "./scope";
import Storage from "./storage";

const listeners = new Map<string, Set<(value: string) => void>>();

// Cache only while mounted. A composer keystroke should neither reread SQLite nor wake unrelated panes.
function observeLocal(key: string | null) {
	let raw: string | null | undefined;
	return {
		snapshot() {
			if (raw === undefined) raw = key ? Storage.getItemSync(key) : null;
			return raw;
		},
		subscribe(changed: () => void) {
			if (!key) return () => {};
			const notify = (value: string) => {
				raw = value;
				changed();
			};
			const group = listeners.get(key) ?? new Set<(value: string) => void>();
			group.add(notify);
			listeners.set(key, group);
			// Catch a write between render and subscription, including a resubscription after being hidden.
			raw = undefined;
			return () => {
				group.delete(notify);
				if (!group.size) listeners.delete(key);
			};
		},
	};
}
export function readLocal<T>(scope: string, name: string, fallback: T): T {
	const raw = Storage.getItemSync(`local:${scope}:${name}`);
	return raw === null ? fallback : (JSON.parse(raw) as T);
}
export function writeLocal<T>(scope: string, name: string, value: T) {
	assertDataScope(scope);
	const key = `local:${scope}:${name}`;
	const raw = JSON.stringify(value);
	Storage.setItemSync(key, raw);
	for (const listener of listeners.get(key) ?? []) listener(raw);
}
/** Read current storage on actions so sibling panes cannot overwrite a newer edit. */
export function useLocalValue<T>(name: string, fallback: T) {
	const context = useDataBackend();
	const scope = context.scope;
	const store = useMemo(() => observeLocal(context.scope ? `local:${context.scope}:${name}` : null), [context, name]);
	const raw = useSyncExternalStore(store.subscribe, store.snapshot);
	const stored = useMemo(() => (raw === null ? undefined : (JSON.parse(raw) as T)), [raw]);
	return {
		value: stored === undefined ? fallback : stored,
		set(value: T) {
			if (!scope) throw new Error(t`Sign in again.`);
			writeLocal(scope, name, value);
		},
	};
}
export function useCoachDraft(threadId?: string) {
	const draft = useLocalValue(`coach-draft:${threadId ?? "new"}`, "");
	return { text: draft.value, setText: draft.set, clear: () => draft.set("") };
}
export function useAssistantDraft(threadId?: string) {
	const draft = useLocalValue(`assistant-draft:${threadId ?? "new"}`, "");
	return { text: draft.value, setText: draft.set, clear: () => draft.set("") };
}
export function useAvoidList() {
	const local = useLocalValue<string[]>("avoid", []);
	return { avoid: local.value, save: local.set, serverChangeNeeded: "career.updateProfile: add avoid" as const };
}
