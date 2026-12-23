// Produce a minimal source distribution for Mozilla reviewers. Avoid including unrelated app code or local files.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { strToU8, zipSync } from "fflate";

const root = resolve(import.meta.dirname, "../..");
const read = (name) => readFile(resolve(root, name));
const json = async (name) => JSON.parse(await read(name));
const encode = (value) => strToU8(JSON.stringify(value, null, 2) + "\n");

export async function writeSources(destination, assets) {
	const files = [
		"LICENSE",
		"apps/web/public/doodles/magnifier-tiny.webp",
		...["build.mjs", "source.mjs", "api.mjs", "packet.mjs", "popup.mjs", "content.ts", "firefox.json", ...assets].map(
			(file) => "tooling/capture/" + file,
		),
		"packages/import/src/job-posting.ts",
		"packages/schema/src/applications/autofill.ts",
		"packages/schema/src/applications/capture.ts",
		"packages/schema/src/applications/posting-url.ts",
		"packages/utils/src/form-fill.ts",
	];
	const source = Object.fromEntries(
		await Promise.all(files.map(async (file) => [file, new Uint8Array(await read(file))])),
	);
	const { packageManager } = await json("package.json");
	source["package.json"] = encode({ private: true, packageManager });
	source["pnpm-workspace.yaml"] = strToU8("packages:\n  - tooling\n  - packages/*\n");
	const zod = (await json("packages/schema/node_modules/zod/package.json")).version;
	const esbuild = (await json("tooling/node_modules/esbuild/package.json")).version;
	const fflate = (await json("tooling/node_modules/fflate/package.json")).version;
	for (const folder of ["packages/import", "packages/schema", "packages/utils", "tooling"]) {
		const { name, type, version, exports, dependencies } = await json(folder + "/package.json");
		source[folder + "/package.json"] = encode({
			name,
			type,
			version,
			private: true,
			exports,
			dependencies:
				folder === "tooling"
					? {
							"@reactive-resume/import": "workspace:*",
							"@reactive-resume/schema": "workspace:*",
							"@reactive-resume/utils": "workspace:*",
							esbuild,
							fflate,
						}
					: dependencies.zod
						? { zod }
						: {},
		});
	}
	source["README.md"] = strToU8(`# Reactive Resume extension reviewer build

Use Node.js ${process.versions.node} and ${packageManager} on macOS or Linux. Run from this directory.

    npx --yes ${packageManager} install --ignore-scripts --no-frozen-lockfile
    node tooling/capture/build.mjs --packages dist

Compare dist/reactive-resume-firefox.zip with the submitted extension.
The extracted files in apps/web/public/capture-helper are the Chromium build.
Both archives share the same files except for Firefox metadata in manifest.json.
The source archive includes the extension, the shared modules it imports, and only the workspace dependencies needed for this build.
No API keys, accounts, web app build or remote build service are needed.
`);
	await writeFile(resolve(destination, "reactive-resume-source.zip"), zipSync(source, { mtime: new Date(1980, 0, 1) }));
}
