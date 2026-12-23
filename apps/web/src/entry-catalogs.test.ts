import { resolve } from "node:path";
import { expect, it } from "vite-plus/test";
import { privateSources } from "../entry-catalogs";

it("keeps public imports, shortcuts, dialogs and shared modules inside private folders", () => {
	const root = resolve("apps/web");
	const path = (file: string) => resolve(root, "src", file);
	const graph: [string, string[]][] = [
		["main.tsx", ["routeTree.gen.ts", "shortcuts.ts"]],
		["routeTree.gen.ts", ["routes/dashboard/index.tsx", "routes/auth/login.tsx"]],
		["routes/auth/login.tsx", ["routes/auth/login.tsx?tsr-split=component"]],
		["routes/auth/login.tsx?tsr-split=component", ["editor/shared.tsx"]],
		["routes/dashboard/index.tsx", ["editor/shared.tsx", "editor/panel.tsx"]],
		["shortcuts.ts", ["dialog.ts"]],
		["dialog.ts", ["shortcuts.ts"]],
		["editor/shared.tsx", []],
		["editor/panel.tsx", []],
	];
	const modules = new Map(graph.map(([file, imports]) => [path(file), imports.map(path)]));
	const excluded = privateSources(root, [...modules.keys()], (id) => ({
		importedIds: id === path("main.tsx") ? (modules.get(id) ?? []) : [],
		dynamicallyImportedIds: id === path("main.tsx") ? [] : (modules.get(id) ?? []),
	}));
	expect(excluded).toEqual(new Set(["src/routes/dashboard/index.tsx", "src/editor/panel.tsx"]));
});
