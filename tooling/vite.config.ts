import { defineConfig } from "vite-plus";

export default defineConfig({
	run: {
		tasks: {
			"capture:build": {
				command: "node capture/build.mjs",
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
					output: [
						{ base: "workspace", pattern: "apps/web/public/capture-helper/**" },
						{ base: "workspace", pattern: "apps/web/public/capture-helper.zip" },
					],
				},
			},
			"pdf:translations": {
				command: "tsx locales/generate.ts",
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
					output: [
						{ base: "workspace", pattern: "packages/email/src/templates/auth-catalog.json" },
						{ base: "workspace", pattern: "packages/pdf/src/html/web-page-catalog.json" },
						{ base: "workspace", pattern: "packages/pdf/src/section-title-catalog.json" },
						{ base: "workspace", pattern: "packages/schema/src/resume/{expected,present}-labels.json" },
						{ base: "workspace", pattern: "packages/schema/src/resume/item-label-catalog.json" },
						{ base: "workspace", pattern: "packages/utils/src/file-name-words.json" },
					],
				},
			},
		},
	},
});
