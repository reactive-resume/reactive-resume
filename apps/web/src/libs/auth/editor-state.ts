// Each editor registers when its chunk first runs. Account changes must reset loaded stores
// synchronously, without starting either editor on a public page.
const resets = new Map<"resume" | "letter", () => void>();

export function registerEditorReset(editor: "resume" | "letter", reset: () => void) {
	resets.set(editor, reset);
}

export function resetEditors() {
	for (const reset of resets.values()) reset();
}
