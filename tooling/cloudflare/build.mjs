import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import { resolve } from "node:path";
import { build } from "esbuild";
// @boundaries-ignore root release metadata
import release from "../../package.json" with { type: "json" };

const root = resolve(import.meta.dirname, "../..");
const output = resolve(root, "apps/server/dist-cloudflare");
const require = createRequire(resolve(root, "apps/server/package.json"));
const engines = new Map([
	["@formepdf/core/pkg-web/forme_bg.wasm", "forme.wasm"],
	["@resvg/resvg-wasm/index_bg.wasm", "resvg.wasm"],
	["harfbuzzjs/dist/harfbuzz-subset.wasm", "harfbuzz-subset.wasm"],
]);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await build({
	absWorkingDir: root,
	entryPoints: ["apps/server/src/cloudflare/index.ts"],
	outfile: `${output}/index.js`,
	bundle: true,
	format: "esm",
	platform: "neutral",
	mainFields: ["browser", "module", "main"],
	conditions: ["workerd", "worker", "browser"],
	target: "es2022",
	minify: true,
	external: ["node:*", "cloudflare:*", ...builtinModules],
	banner: {
		js: 'import { createRequire } from "node:module"; const require = createRequire("file:///bundle/index.js");',
	},
	alias: {
		sharp: "./apps/server/src/cloudflare/sharp.ts",
	},
	define: {
		__APP_VERSION__: JSON.stringify(release.version),
		"import.meta.url": JSON.stringify("file:///bundle/index.js"),
	},
	plugins: [
		{
			name: "worker-assets",
			setup(builder) {
				builder.onResolve({ filter: /^css-tree$/ }, () => ({ path: require.resolve("css-tree/dist/csstree.esm") }));
				builder.onResolve({ filter: /\.wasm$/ }, ({ path }) => {
					const file = engines.get(path);
					if (!file) throw new Error(`Unknown Worker Wasm module: ${path}`);
					return { path: `./${file}`, external: true };
				});
			},
		},
	],
});
for (const [source, file] of engines) await cp(require.resolve(source), resolve(output, file));
await mkdir(`${output}/prompts`);
for (const name of await readdir(resolve(root, "packages/ai/src/prompts"))) {
	if (name.endsWith(".md")) await cp(resolve(root, "packages/ai/src/prompts", name), `${output}/prompts/${name}`);
}
await cp(resolve(root, "apps/web/dist"), `${output}/assets`, { recursive: true });
await cp(resolve(root, "apps/web/dist-prerender"), `${output}/assets/_prerender`, { recursive: true });
