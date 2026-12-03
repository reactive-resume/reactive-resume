import { defineConfig } from "vite-plus";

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
		entry: ["src/index.ts"],
		outDir: "dist",
		format: ["esm"],
		dts: true,
		clean: true,
		outExtensions: () => ({ js: ".js" }),
	},
});
