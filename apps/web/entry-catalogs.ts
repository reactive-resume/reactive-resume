import type { Messages } from "@lingui/core";
import type { Plugin } from "vite-plus";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { formatter } from "@lingui/format-po";

type Module = { importedIds: readonly string[]; dynamicallyImportedIds: readonly string[] };

/** Follow both static and lazy imports, including dialogs and shortcuts. Only skip the
 * router's edges into other sections. A shared module stays even inside an editor folder. */
export function privateSources(root: string, ids: string[], info: (id: string) => Module | null) {
	const source = (id: string) => relative(root, id.split("?")[0] ?? id).replaceAll("\\", "/");
	const files = new Set(ids.map(source).filter((file) => file.startsWith("src/")));
	const reachable = new Set(ids.filter((id) => source(id) === "src/main.tsx"));
	for (const id of reachable) {
		const file = source(id);
		files.delete(file);
		const module = info(id);
		if (!module) continue;
		for (const imported of [...module.importedIds, ...module.dynamicallyImportedIds]) {
			if (
				file === "src/routeTree.gen.ts" &&
				/^src\/routes\/(?:dashboard|builder|agent|feedback)\//.test(source(imported))
			)
				continue;
			reachable.add(imported);
		}
	}
	if (![...reachable].some((id) => source(id) === "src/routeTree.gen.ts"))
		throw new Error("Missing web entry or route tree");
	return files;
}

export function entryCatalogs(root: string) {
	let excluded = new Set<string>();
	const plugin: Plugin = {
		name: "entry-catalogs",
		apply: "build",
		// The client graph and builder.buildApp use separate Vite environments.
		sharedDuringBuild: true,
		generateBundle() {
			if (this.environment.name !== "client") return;
			excluded = privateSources(root, [...this.getModuleIds()], (id) => this.getModuleInfo(id));
		},
	};
	// Reuse Lingui's compiled catalogs, including its fallback translations. Keep
	// messages that have no source location or a location outside the client graph.
	async function write(locales: readonly string[], load: (locale: string) => Promise<{ messages: Messages }>) {
		const filename = root + "locales/en-US.po";
		const catalog = await formatter().parse(await readFile(filename, "utf8"), {
			filename,
			locale: "en-US",
			sourceLocale: "en-US",
		});
		const omit = new Set(
			Object.entries(catalog)
				.filter(([, message]) => message.origin?.length && message.origin.every(([file]) => excluded.has(file)))
				.map(([id]) => id),
		);
		if (!omit.size) throw new Error("No app-only messages found in the client build");
		const hash = createHash("sha256");
		const outputs = new Map<string, string>();
		for (const locale of locales) {
			const { messages } = await load(locale);
			const json = JSON.stringify(Object.fromEntries(Object.entries(messages).filter(([id]) => !omit.has(id))));
			outputs.set(locale, json);
			hash.update(locale).update(json);
		}
		const version = hash.digest("hex").slice(0, 16);
		await Promise.all(
			[...outputs].map(([locale, json]) =>
				writeFile(root + "dist/assets/entry-" + version + "-" + locale + ".json", json),
			),
		);
		return version;
	}
	return { plugin, write };
}
