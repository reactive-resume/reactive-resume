import type { Plugin, ProxyOptions } from "vite-plus";
import { readFileSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lingui } from "@lingui/vite-plugin";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";
import { filledIconNames } from "@reactive-resume/ui/icon-weights";
import { RESERVED_SEGMENTS } from "@reactive-resume/utils/app-paths";
import { entryCatalogs } from "./entry-catalogs";

const rootPackageJsonPath = new URL("../../package.json", import.meta.url);
const rootPackageJson = JSON.parse(readFileSync(rootPackageJsonPath, "utf-8")) as { version: string | undefined };
const appVersion = JSON.stringify(rootPackageJson.version ?? "0.0.0");
const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));

const webRoot = fileURLToPath(new URL(".", import.meta.url));
const catalogs = entryCatalogs(webRoot);
const prerenderBundleDir = `${webRoot}node_modules/.prerender`;
// Outside dist/, so the static server and the CDN never serve these pages at their own addresses.
const prerenderOutDir = `${webRoot}dist-prerender`;

const escapeHtml = (value: string) =>
	value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/**
 * Writes dist-prerender/<page>/<locale>.html: the built index.html with the page rendered into #app, in that locale's
 * language, direction, title and description. The server sends them for "/" and "/ats-checker"
 * (apps/server/src/static/web.ts).
 */
async function prerenderPages() {
	type PrerenderModule = typeof import("./src/features/homepage/prerender");
	const { locales, prerenderedPages, renderPage, getLocaleMessages }: PrerenderModule = await import(
		pathToFileURL(`${prerenderBundleDir}/prerender.js`).href
	);
	const version = await catalogs.write(locales, getLocaleMessages);
	const index = `${webRoot}dist/index.html`;
	const shell = (await readFile(index, "utf8")).replace(
		"<head>",
		`<head><meta name="entry-catalog" content="${version}">`,
	);
	await writeFile(index, shell);
	const assets = await readdir(`${webRoot}dist/assets`);
	// These fonts paint the first screen. Discover the build's hashed URLs before CSS would request them.
	const fontPreloads = ["figtree-latin-wght-normal-", "instrument-serif-latin-400-normal-"]
		.map((prefix) => {
			const asset = assets.find((name) => name.startsWith(prefix) && name.endsWith(".woff2"));
			if (!asset) throw new Error(`Missing marketing font: ${prefix}`);
			return `<link rel="preload" as="font" type="font/woff2" href="/assets/${asset}" crossorigin>`;
		})
		.join("");

	// The page is readable before any script runs, so the app's JavaScript starts after the first contentful paint: the
	// stylesheet, fonts and images get the bandwidth first, and lab tools stop counting the scripts toward that paint.
	// The module preloads move into the same moment, so the entry's imports still download in parallel.
	const entry = /<script type="module"[^>]*\ssrc="([^"]+)"[^>]*><\/script>\s*/.exec(shell);
	if (!entry?.[1]) throw new Error("Missing the app's entry script in index.html");
	const modulePreloads = [...shell.matchAll(/<link rel="modulepreload"[^>]*\shref="([^"]+)"[^>]*>\s*/g)];
	const loadApp = `<script data-cfasync="false">(() => {
	let started = false;
	const start = () => {
		if (started) return;
		started = true;
		for (const href of ${JSON.stringify(modulePreloads.map(([, href]) => href))})
			document.head.append(Object.assign(document.createElement("link"), { rel: "modulepreload", href, crossOrigin: "" }));
		import(${JSON.stringify(entry[1])});
	};
	try {
		new PerformanceObserver((list) => {
			if (list.getEntriesByName("first-contentful-paint").length) setTimeout(start);
		}).observe({ type: "paint", buffered: true });
	} catch {
		start();
	}
	// A browser that reports no paint, or a tab opened in the background, starts anyway.
	setTimeout(start, 3000);
})();</script>`;
	const pageShell = modulePreloads
		.reduce((html, [tag]) => html.replace(tag, ""), shell.replace(entry[0], ""))
		.replace("</body>", () => `${loadApp}</body>`);

	await rm(prerenderOutDir, { recursive: true, force: true });

	for (const name of prerenderedPages) {
		await mkdir(`${prerenderOutDir}/${name}`, { recursive: true });

		for (const locale of locales) {
			const page = await renderPage(name, locale);
			const html = pageShell
				.replace("</head>", `${fontPreloads}</head>`)
				.replace(/<html lang="[^"]*">/, () => `<html lang="${locale}" dir="${page.dir}">`)
				.replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(page.title)}</title>`)
				.replace(
					/<meta\s+name="description"[^>]*>/,
					() => `<meta name="description" content="${escapeHtml(page.description)}">`,
				)
				.replace('<div id="app"></div>', () => `<div id="app">${page.html}</div>`);
			await writeFile(`${prerenderOutDir}/${name}/${locale}.html`, html);
		}
	}
}

// Phosphor ships six weights per icon. Keep regular for the whole registry and fill for the typed
// subset used by <Icon filled> plus the homepage's two direct store logo imports.
const filledGlyphs = new Set(
	[...filledIconNames, "apple-logo", "google-play-logo"].map((name) => name.replaceAll("-", "")),
);
const phosphorWeightsPlugin = (): Plugin => ({
	name: "phosphor-weights",
	transform: {
		filter: { id: /@phosphor-icons[\\/]react[\\/]dist[\\/]defs[\\/]/ },
		handler(code, id) {
			const glyph = id.split(/[\\/]/).at(-1)?.split(".")[0]?.toLowerCase();
			const fill = glyph && filledGlyphs.has(glyph);
			// Entries look like `\n  [\n    "bold",\n    …\n  ]`; their content is indented deeper.
			const kept = new Set<string>();
			const result = code.replaceAll(/\n {2}\[\n {4}"(\w+)",[\s\S]*?\n {2}\],?/g, (entry, weight: string) => {
				if (weight !== "regular" && !(fill && weight === "fill")) return "";
				kept.add(weight);
				return entry;
			});
			if (kept.size !== (fill ? 2 : 1) || result.length === code.length)
				throw new Error(`Unexpected Phosphor icon format in ${id}; update phosphorWeightsPlugin`);
			return { code: result, map: null };
		},
	},
});

// TanStack Router loads `route.tsx?tsr-split=…`. The native parser infers syntax from the filename,
// and the query hides `.tsx`, so JSX is parsed as JS.
const linguiPlugin = () =>
	lingui({ macroTransform: { parser: { syntax: "typescript", tsx: true, decorators: true } } });

// First path segments that are never a username: the app's own, plus Vite's in development. `.well-known` needs its dot
// escaped; the lookahead takes regex fragments.
const ownSegments = [
	...RESERVED_SEGMENTS.map((segment) => segment.replaceAll(".", "\\.")),
	"assets",
	"src",
	"node_modules",
	"@[a-z-]+",
	"__[^/]*",
	// A feedback link's page (`/feedback/<id>~<signature>`) is the app's.
	"feedback/[^/]*~[^/]*",
].join("|");

const serverPaths = [
	"/api",
	"/mcp",
	"/uploads",
	"/.well-known",
	"/schema.json",
	"/openapi.json",
	"/cards",
	// A resume's web page, `/<username>` (the primary resume) or `/<username>/<slug>`, is rendered by the server: any
	// one- or two-segment address outside the app's own sections, without a file extension.
	`^/(?!(?:${ownSegments})(?:/|\\?|$))[^/.]+(?:/[^/.]+)?/?(?:\\?.*)?$`,
] as const;

const serverProxy = serverPaths.reduce(
	(acc, path) => {
		acc[path] = {
			target: `http://localhost:${process.env.SERVER_PORT ?? "3001"}`,
			changeOrigin: true,
		};
		return acc;
	},
	{} as Record<string, ProxyOptions>,
);

// Keep the shared modules of a screen together without pulling its lazy panels into the shell.
// Normalize ids once per test so the same patterns work with Windows build paths.
const matches =
	(...patterns: RegExp[]) =>
	(id: string) => {
		const path = id.replaceAll("\\", "/");
		return patterns.some((pattern) => pattern.test(path));
	};
const sharedModules = (name: string, ...patterns: RegExp[]) => ({ name, minShareCount: 2, test: matches(...patterns) });

export default defineConfig({
	run: {
		tasks: {
			bundle: {
				command: "vp build",
				dependsOn: ["@reactive-resume/tooling#pdf:translations", "@reactive-resume/tooling#capture:build"],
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
					output: ["dist/**", "dist-prerender/**"],
				},
			},
		},
	},
	envDir: workspaceRoot,

	resolve: {
		tsconfigPaths: true,
	},

	define: {
		__APP_VERSION__: appVersion,
	},

	// `vp build` builds the app, then the marketing pages' server entry, then prerenders the pages with it.
	builder: {
		buildApp: async (builder) => {
			const { client, ssr } = builder.environments;
			if (!client || !ssr) throw new Error("Missing client or SSR build environment");
			await builder.build(client);
			await builder.build(ssr);
			await prerenderPages();
		},
	},

	environments: {
		ssr: {
			build: {
				outDir: prerenderBundleDir,
				emptyOutDir: true,
				rolldownOptions: { input: "src/features/homepage/prerender.tsx" },
			},
		},
	},

	build: {
		chunkSizeWarningLimit: 10 * 1024, // 10 MB
		modulePreload: {
			// Large routes can have over 100 transitive imports. Give the route's direct imports and data
			// requests a head start. The browser discovers the rest as it walks the module graph.
			resolveDependencies: (_filename, dependencies, { hostType }) => {
				if (hostType !== "js" || dependencies.length <= 16) return dependencies;
				return dependencies.filter((dependency, index) => index < 16 || !dependency.endsWith(".js"));
			},
		},
		rolldownOptions: {
			external: ["bcryptjs", "sharp", "@aws-sdk/client-s3", "ioredis", "linkedom"],
			// Keep the entry separate. Group its static dependencies without pulling any lazy route's
			// private modules into startup. Recursion would also capture dependencies outside each group.
			output: {
				codeSplitting: {
					includeDependenciesRecursively: false,
					groups: [
						{
							name: "framework",
							test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler|use-sync-external-store|@tanstack[\\/](?:history|store|react-store|router-core|react-router|query-core|react-query)|@lingui[\\/](?:core|react))[\\/]/,
							tags: ["$initial"],
							priority: 3,
						},
						{ name: "vendor", test: /[\\/]node_modules[\\/]/, tags: ["$initial"], priority: 2 },
						{
							name: "shared",
							test: /[\\/](?:packages|apps[\\/]web[\\/]src[\\/](?:libs|routes|features|components|dialogs|hooks))[\\/]/,
							tags: ["$initial"],
							priority: 1,
						},
						{
							name: "primitives",
							test: matches(
								/\/node_modules\/@base-ui\/(?:utils|react\/(?:utils|internals|floating-ui-react|composite))\//,
								/\/node_modules\/@base-ui\/react\/field\/item\/FieldItemContext\./,
								/\/node_modules\/@base-ui\/react\/collapsible\/[^/]+\/(?:use|[^/]*(?:Context|DataAttributes))/,
							),
							minShareCount: 3,
						},
						sharedModules(
							"menus",
							/\/node_modules\/@base-ui\/react\/(?:menu|menubar|toolbar|separator)\//,
							/\/node_modules\/@base-ui\/react\/context-menu\/root\/ContextMenuRootContext\./,
							/\/packages\/ui\/src\/components\/dropdown-menu\./,
						),
						sharedModules(
							"dashboard-nav",
							/\/features\/applications\/(?:interviews|navigation|next-step)\./,
							/\/features\/(?:documents\/library-session|career\/needs-you)\./,
							/\/components\/layout\/phone-header-actions\./,
							/\/packages\/schema\/src\/applications\/(?:outcomes|navigation)\./,
						),
						sharedModules(
							"filenames",
							/\/node_modules\/(?:escape-string-regexp|@sindresorhus\/(?:transliterate|slugify)|unique-names-generator)\//,
							/\/packages\/utils\/src\/(?:slug|file|file-name-words)\./,
						),
						sharedModules(
							"ai-status",
							/\/features\/(?:settings\/integrations\/ai-provider-load-state|ai\/set-up-ai)\./,
						),
						sharedModules(
							"ai-connection",
							/\/features\/settings\/integrations\/hooks\/(?:use-has-usable-ai-provider|use-ai-providers)\./,
						),
						// Tag suggestions are the only multi-query observer in the web app.
						sharedModules(
							"tags",
							/\/features\/documents\/tag-suggestions\./,
							/\/components\/input\/chip-input\./,
							/\/node_modules\/@dnd-kit\/sortable\//,
							/\/node_modules\/@tanstack\/(?:react-query|query-core)\/build\/modern\/(?:useQueries|queriesObserver)\./,
						),
						// The resume and letter share their frame. Keep the frame and the helpers it calls
						// separate so the assistant and the export code don't import their own UI.
						sharedModules(
							"editor-shell",
							/\/features\/assistant\/(?:dock|document|use-assistant-url|shortcut)\./,
							/\/features\/(?:resume\/(?:editor\/zoom-wheel|share\/file-name)|letters\/(?:store|export))\./,
							/\/packages\/ui\/src\/(?:components\/button-group|hooks\/use-floating-toolbar-space)\./,
							/\/packages\/schema\/src\/cover-letter\/data\./,
							/\/features\/resume\/editor\/chrome[./]/,
							/\/features\/resume\/share\/(?:download-|history-tab\.)/,
						),
						sharedModules(
							"editor-common",
							/\/features\/resume\/editor\/(?:check\/use-check|proposals\/proposals|write\/(?:reveal|rich-text-editor))\./,
							/\/features\/(?:assistant\/open|resume\/(?:export\/use-resume-export|share\/format))\./,
						),
						sharedModules(
							"resume-editor",
							/\/libs\/announce\./,
							/\/routes\/builder\/\$resumeId\/-sidebar\/right\/shared\/section-base\./,
							/\/features\/resume\/editor\/(?:check\/(?:page-layer|actions|term-highlights)|use-editor-mode)\./,
							/\/features\/resume\/editor\/write\/(?:actions|outline|write-panel|add-section)\./,
						),
						sharedModules(
							"resume-actions",
							/\/features\/resume\/builder\/(?:undo-toast|use-unlock-resume|lock)\./,
							/\/features\/assistant\/(?:handoff|translate-resume)\./,
						),
						sharedModules("export-text", /\/packages\/resume\/src\/(?:markdown|export-sections)\./),

						// Small presentation helpers used together across routes. Keep the animation engine separate.
						sharedModules(
							"ui-helpers",
							/\/node_modules\/@base-ui\/react\/use-render\/useRender\./,
							/\/packages\/ui\/src\/components\/(?:alert|label|skeleton)\./,
							/\/apps\/web\/src\/libs\/motion\./,
						),
						sharedModules("document-list", /\/features\/documents\/(?:document-status|filter)\./),
						sharedModules("document-create", /\/features\/documents\/(?:drop-to-import|use-start-document)\./),
						sharedModules(
							"dashboard-frame",
							/\/components\/calm\/page\./,
							/\/packages\/ui\/src\/components\/avatar\./,
							/\/node_modules\/@base-ui\/react\/avatar\//,
						),
						sharedModules("stages", /\/features\/applications\/(?:lanes|stages)\./),
						sharedModules("ats-client", /\/features\/ats-checker\/(?:extract-client|run-ats-check)\./),
						sharedModules("template-data", /\/packages\/pdf\/src\/templates\/shared\/(?:cover-letter|filtering)\./),
						sharedModules("preview", /\/features\/resume\/preview\/preview(?:\.shared(?:\.utils)?)?\.tsx?$/),
						sharedModules(
							"share-links",
							/\/packages\/(?:resume\/src\/sharing|schema\/src\/resume\/slug)\./,
							/\/features\/resume\/share\/use-share-origin\./,
						),

						{
							name: "editor-pending",
							test: matches(
								/\/routes\/builder\/\$resumeId\/(?:-components\/editor-pending\.|[^/]*\?tsr-split=pendingComponent$)/,
							),
						},
						{
							name: "animation",
							test: matches(
								/\/node_modules\/(?:framer-motion|motion-dom|motion-utils|motion)\//,
								/\/components\/layout\/mobile-tab-indicator\./,
							),
							minShareCount: 3,
						},
					],
				},
			},
		},
	},

	// The PDF worker renders templates with translated section titles, so it needs the catalogs and macros too.
	worker: {
		format: "es",
		plugins: () => [linguiPlugin()],
	},

	server: {
		host: true,
		strictPort: true,
		port: Number.parseInt(process.env.PORT ?? "3000", 10),
		proxy: serverProxy,
	},

	plugins: [
		catalogs.plugin,
		phosphorWeightsPlugin(),
		{
			name: "cloudflare-rocket-loader-bootstrap",
			transformIndexHtml: {
				order: "post",
				handler: (html) =>
					html.replace(
						/<script\b(?=[^>]*\btype="module")(?=[^>]*\bsrc="\/assets\/[^"]+")(?![^>]*\bdata-cfasync=)[^>]*>/,
						(script) => script.replace('src="', 'data-cfasync="false" src="'),
					),
			},
		},
		devtools(),
		tailwindcss(),
		tanstackRouter({
			target: "react",
			semicolons: true,
			quoteStyle: "double",
			autoCodeSplitting: true,
			// The builder's skeleton shares its frame with the editor. Keep both off unrelated routes.
			codeSplittingOptions: {
				defaultBehavior: [["component"], ["pendingComponent"], ["errorComponent"], ["notFoundComponent"]],
			},
		}),
		// The PDF worker imports TSX templates. React Refresh needs a browser window.
		viteReact({ refreshExclude: [/\/node_modules\//, /\/packages\/pdf\/src\//] }),
		linguiPlugin(),
		// Keep @babel/core on 7: under Babel 8, React Compiler 1.0 skips every function with a destructuring default
		// (guarded by src/react-compiler.test.ts).
		babel({ presets: [reactCompilerPreset()] }),
	],
});
