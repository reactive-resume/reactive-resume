import { afterEach, expect, it } from "vite-plus/test";
import { useEditorStore } from "./store";

afterEach(() => useEditorStore.getState().reset());

it("publishes each new PDF while keeping unchanged fit measurements stable", () => {
	const { setRendered } = useEditorStore.getState();
	const pageMap = { pages: [{ width: 620, height: 810 }], nodes: [] };
	setRendered({ pageCount: 1, pageMap, file: new Blob(["before"]) });
	const first = useEditorStore.getState();
	const file = new Blob(["after"]);
	setRendered({ pageCount: 1, pageMap: structuredClone(pageMap), file });
	const second = useEditorStore.getState();
	expect(second.rendered.file).toBe(file);
	expect(second.rendered.version).toBe(first.rendered.version + 1);
	expect(second.fitRendered).toBe(first.fitRendered);

	const changed = { pageCount: 1, file, pageMap: { pages: [{ width: 620, height: 900 }], nodes: [] } };
	setRendered(changed, true);
	expect(useEditorStore.getState().fitRendered).toBe(first.fitRendered);
	setRendered(changed);
	expect(useEditorStore.getState().fitRendered.pageMap).toEqual(changed.pageMap);
});
