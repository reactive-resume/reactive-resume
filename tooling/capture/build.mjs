import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { zipSync } from "fflate";
import { FORM_FILL_SCRIPT } from "@reactive-resume/utils/form-fill";
const here = fileURLToPath(new URL(".", import.meta.url));
const outdir = fileURLToPath(new URL("../../apps/web/public/capture-helper/", import.meta.url));
await mkdir(outdir + "icons", { recursive: true });
const options = {
	absWorkingDir: resolve(here, ".."),
	bundle: true,
	tsconfigRaw: { compilerOptions: { alwaysStrict: true } },
	target: ["chrome120", "firefox142"],
};
await build({
	entryPoints: [here + "popup.mjs"],
	...options,
	format: "esm",
	outfile: outdir + "popup.js",
});
await build({
	entryPoints: [here + "content.ts"],
	...options,
	format: "iife",
	globalName: "RRPosting",
	outfile: outdir + "content.js",
});
await writeFile(
	outdir + "content.js",
	(await readFile(outdir + "content.js", "utf8")) + "\nRRPosting.captureDocument(document, location.href);\n",
);
// Firefox tries to clone the last expression. The assignment returns a function, which cannot be cloned.
await writeFile(outdir + "form-fill.js", FORM_FILL_SCRIPT + "\nvoid 0;\n");
const assets = [
	"manifest.json",
	"popup.html",
	"popup.css",
	...[16, 32, 48, 128].map((size) => "icons/" + size + ".png"),
];
for (const file of assets) await copyFile(here + file, outdir + file);
await copyFile(here + "../../apps/web/public/doodles/magnifier-tiny.webp", outdir + "magnifier.webp");

const license = await readFile(here + "../../LICENSE", "utf8");
const zodLicense = await readFile(here + "../../packages/schema/node_modules/zod/LICENSE", "utf8");
await writeFile(outdir + "LICENSE.txt", license + "\nZod\n\n" + zodLicense);
const files = [...assets, "LICENSE.txt", "magnifier.webp", "popup.js", "content.js", "form-fill.js"];
const contents = Object.fromEntries(
	await Promise.all(files.map(async (name) => [name, new Uint8Array(await readFile(outdir + name))])),
);
// Keep timestamps stable across builds and time zones.
const archive = (entries) => zipSync(entries, { mtime: new Date(1980, 0, 1) });
const chromium = archive(contents);
await writeFile(outdir + "../capture-helper.zip", chromium);

// Unsigned Firefox builds belong in the submission directory, never in the website's download link.
if (process.argv[2] === "--packages") {
	const destination = resolve(process.argv[3]);
	await mkdir(destination, { recursive: true });
	const manifest = JSON.parse(await readFile(here + "manifest.json", "utf8"));
	manifest.browser_specific_settings = JSON.parse(await readFile(here + "firefox.json", "utf8"));
	const firefox = archive({
		...contents,
		"manifest.json": new TextEncoder().encode(JSON.stringify(manifest, null, 2) + "\n"),
	});
	await writeFile(resolve(destination, "reactive-resume-chromium.zip"), chromium);
	await writeFile(resolve(destination, "reactive-resume-firefox.zip"), firefox);
	const { writeSources } = await import("./source.mjs");
	await writeSources(destination, assets);
}
