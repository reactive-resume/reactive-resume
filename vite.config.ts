import { defineConfig } from "vite-plus";

const workspaceImportPatterns = [
	{
		regex: "@reactive-resume/[^/]+/src(?:/|$)|(?:^|/)(?:apps|packages)/[^/]+/src(?:/|$)",
		message:
			"Use the workspace package export map instead of private src paths, including re-exports and dynamic imports.",
	},
	{
		group: ["apps/**", "packages/**"],
		message: "Do not import another workspace by repository path; use an explicit package export.",
	},
];

export default defineConfig({
	staged: {
		"*.{js,jsx,mjs,cjs,ts,tsx,mts,cts,json,jsonc,css,scss,less,md,mdx,yml,yaml,html,toml,graphql}": [
			"vp lint --fix --no-error-on-unmatched-pattern",
			"vp fmt --write --no-error-on-unmatched-pattern",
			"vp lint --deny-warnings --no-error-on-unmatched-pattern",
		],
	},
	lint: {
		plugins: ["typescript", "unicorn", "oxc", "react", "jsx-a11y"],
		jsPlugins: ["@shadcn/lint"],
		categories: {
			correctness: "error",
		},
		ignorePatterns: [
			"**/.output/**",
			"**/dist/**",
			"**/dist-cloudflare/**",
			"**/dist-prerender/**",
			"**/.vercel/**",
			"**/.wrangler/**",
			"**/coverage/**",
			"**/reports/**",
			"**/routeTree.gen.ts",
		],
		rules: {
			"typescript/no-explicit-any": "error",
			"require-await": "error",
			"typescript/consistent-type-imports": [
				"error",
				{
					prefer: "type-imports",
					fixStyle: "separate-type-imports",
					disallowTypeAnnotations: false,
				},
			],
			"typescript/no-non-null-assertion": "error",
			"no-restricted-imports": [
				"error",
				{
					patterns: workspaceImportPatterns,
				},
			],
			"no-param-reassign": "error",
			"typescript/prefer-as-const": "error",
			"default-param-last": "error",
			"typescript/prefer-enum-initializers": "error",
			"react/self-closing-comp": "error",
			"one-var": ["error", "never"],
			"unicorn/prefer-number-properties": "error",
			"typescript/no-inferrable-types": "error",
			"no-else-return": "error",
			"react/no-array-index-key": "off",
			"react/exhaustive-deps": "warn",
			"react/unsupported-syntax": "error",
			"no-unused-vars": [
				"error",
				{
					argsIgnorePattern: "^_",
					varsIgnorePattern: "^_",
					caughtErrorsIgnorePattern: "^_",
				},
			],
			"typescript/triple-slash-reference": [
				"error",
				{
					path: "always",
					types: "prefer-import",
					lib: "always",
				},
			],
			"jsx-a11y/prefer-tag-over-role": "off",
			"jsx-a11y/control-has-associated-label": "off",
			"jsx-a11y/no-noninteractive-element-interactions": "off",
			"jsx-a11y/no-autofocus": [
				"error",
				{
					ignoreNonDOM: true,
				},
			],
			"unicorn/no-new-array": "off",
			"no-irregular-whitespace": [
				"error",
				{
					skipComments: true,
				},
			],
			"react/no-danger": "error",
			"react/rules-of-hooks": "error",
		},
		overrides: [
			{
				files: ["apps/mobile/**"],
				rules: {
					"no-restricted-imports": [
						"error",
						{
							patterns: [
								...workspaceImportPatterns,
								{
									group: ["@reactive-resume/api", "@reactive-resume/api/*"],
									allowTypeImports: true,
									message:
										"The app may only import types from the server API (it is a type-only peer dependency); call it through src/api/client.ts.",
								},
							],
						},
					],
				},
			},
			{
				files: ["**/*.test.{ts,tsx,mts,mjs}", "**/*.spec.{ts,tsx,mts,mjs}"],
				rules: {
					"require-await": "off",
				},
			},
			{
				files: ["tests/e2e/fixtures/test.ts"],
				rules: {
					"react/rules-of-hooks": "off",
				},
			},
		],
	},
	fmt: {
		useTabs: true,
		printWidth: 120,
		sortPackageJson: false,
		sortImports: {
			newlinesBetween: false,
			customGroups: [
				{
					groupName: "types",
					selector: "type",
				},
				{
					groupName: "tests",
					elementNamePattern: ["vite-plus/test", "vite-plus/test/**", "@testing-library/**"],
				},
				{
					groupName: "workspace",
					elementNamePattern: ["@reactive-resume/**"],
				},
			],
			groups: [
				"types",
				"value-builtin",
				"tests",
				"value-external",
				"workspace",
				["value-internal", "value-parent", "value-sibling", "value-index"],
				"unknown",
			],
		},
		sortTailwindcss: {
			stylesheet: "./packages/ui/src/styles/globals.css",
			functions: ["clsx", "cva", "cn"],
		},
		ignorePatterns: [
			"**/.output/**",
			"**/dist/**",
			"**/dist-cloudflare/**",
			"**/dist-prerender/**",
			"**/.vercel/**",
			"**/.wrangler/**",
			"**/coverage/**",
			"**/reports/**",
			"**/routeTree.gen.ts",
			"packages/pdf/src/semantic/__fixtures__/**/*.css",
			"pnpm-lock.yaml",
			"migrations/**",
			"docs/spec.json",
			"docs/guides/json-resume-schema.mdx",
		],
		overrides: [
			{
				files: ["**/*.md", "**/*.mdx"],
				options: {
					proseWrap: "preserve",
					useTabs: false,
				},
			},
		],
	},
});
