import type { TsdownPlugin } from "vite-plus/pack";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

const rootPackageJson = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf-8")) as {
	version?: string;
};

// Lambda disables require(ESM) and uses stricter CJS export detection than standalone Node. Vercel's service builder
// also loads external CommonJS packages through pnpm links it leaves out of the Function, so CommonJS dependencies
// (ioredis, react-reconciler) are bundled together with their own dependencies.
const bundledInteropPackages = new Set([
	"resumable-stream",
	"ioredis",
	"@ioredis/commands",
	"cluster-key-slot",
	"debug",
	"ms",
	"denque",
	"redis-errors",
	"standard-as-callback",
	"react-reconciler",
	"scheduler",
	"@uiw/color-convert",
	"@babel/runtime",
	"sanitize-html",
	"htmlparser2",
	"domhandler",
	"domutils",
	"domelementtype",
	"dom-serializer",
	"entities",
	"deepmerge",
	"escape-string-regexp",
	"is-plain-object",
	"parse-srcset",
	"postcss",
	"nanoid",
	"picocolors",
	"source-map-js",
	"launder",
	"dayjs",
	"wink-porter2-stemmer",
	"pdf-lib",
	"@pdf-lib/standard-fonts",
	"@pdf-lib/upng",
	"pako",
	"tslib",
]);

const packageNameOf = (id: string) =>
	id
		.split("/")
		.slice(0, id.startsWith("@") ? 2 : 1)
		.join("/");

// Matches subpath imports too, such as `react-reconciler/constants.js`.
const shouldBundle = (id: string) =>
	id.startsWith("@reactive-resume/") || bundledInteropPackages.has(packageNameOf(id));

const shouldExternalizeThirdParty = (id: string) => {
	if (shouldBundle(id)) return false;
	// Subpath imports (`#…`) are resolved by the workspace package that declares them, so they're bundled with it.
	if (id.startsWith("@/") || id.startsWith("#") || id.startsWith(".") || id.startsWith("/") || id.startsWith("\0"))
		return false;

	return true;
};

const aiPromptsDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../packages/ai/src/prompts");

const promptAssetsPlugin: TsdownPlugin = {
	name: "prompt-assets",
	buildStart() {
		for (const filename of readdirSync(aiPromptsDir)) {
			if (!filename.endsWith(".md")) continue;

			this.emitFile({
				type: "asset",
				fileName: `prompts/${filename}`,
				source: readFileSync(resolve(aiPromptsDir, filename), "utf-8"),
			});
		}
	},
};

const requireFromServer = createRequire(import.meta.url);

// Files the server reads at runtime but never imports. A Vercel Function only contains traced imports, so these are
// copied beside the bundle like the prompts, and vercel.json includes the folder.
const runtimeWasmFiles = {
	"harfbuzz-subset.wasm": "harfbuzzjs/dist/harfbuzz-subset.wasm",
	"resvg.wasm": "@resvg/resvg-wasm/index_bg.wasm",
};

const wasmAssetsPlugin: TsdownPlugin = {
	name: "wasm-assets",
	buildStart() {
		for (const [fileName, specifier] of Object.entries(runtimeWasmFiles)) {
			this.emitFile({
				type: "asset",
				fileName: `wasm/${fileName}`,
				source: readFileSync(requireFromServer.resolve(specifier)),
			});
		}
	},
};

export default defineConfig({
	run: {
		tasks: {
			bundle: {
				command: "vp pack",
				dependsOn: ["@reactive-resume/tooling#pdf:translations"],
				cache: {
					input: [
						{ auto: true },
						{
							base: "workspace",
							pattern: "!**/{dist,dist-prerender,dist-cloudflare,coverage,reports,.wrangler,.mf,.vite-temp}",
						},
						{
							base: "workspace",
							pattern: "!**/{dist,dist-prerender,dist-cloudflare,coverage,reports,.wrangler,.mf,.vite-temp}/**",
						},
					],
					env: ["NODE_ENV"],
					output: ["dist/**"],
				},
			},
		},
	},
	pack: {
		entry: {
			index: "src/index.ts",
			"pdf-worker": "src/pdf-worker.ts",
			vercel: "src/vercel.ts",
			"prepare-deployment": "src/prepare-deployment.ts",
			"migrate-legacy-styles": "src/migrate-legacy-styles.ts",
		},
		// Keep import.meta.url-based asset lookup adjacent to the entrypoints.
		outputOptions: { chunkFileNames: "[name]-[hash].mjs" },
		format: "esm",
		platform: "node",
		target: "node24",
		outDir: "dist",
		clean: true,
		shims: true,
		dts: false,
		// pnpm resolves different optional debug peers for the database and resumable-stream.
		// Resolve both to the server's client so the function only ships one copy of ioredis.
		alias: { ioredis: requireFromServer.resolve("ioredis") },
		define: { __APP_VERSION__: JSON.stringify(rootPackageJson.version ?? "0.0.0") },
		// The flagged dynamic imports are deliberate: they defer evaluation of env-dependent
		// modules so tests can run without env vars, not to split chunks.
		suppressWarnings: [/dynamic import will not move module into another chunk/],
		outExtensions: () => ({ js: ".mjs" }),
		deps: {
			alwaysBundle: shouldBundle,
			neverBundle: shouldExternalizeThirdParty,
		},
		plugins: [promptAssetsPlugin, wasmAssetsPlugin],
	},
});
