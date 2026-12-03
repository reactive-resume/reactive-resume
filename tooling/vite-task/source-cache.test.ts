import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

const root = new URL("../../", import.meta.url);
const cli = new URL("node_modules/vite-plus/bin/vp", root);
let directory: string;

function run(cwd: string | URL, ...args: string[]) {
	return execFileSync(process.execPath, [fileURLToPath(cli), "run", ...args], { cwd, encoding: "utf8" });
}

beforeAll(async () => {
	directory = await mkdtemp(join(tmpdir(), "reactive-resume-vite-task-"));
	const { packageManager } = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
	await writeFile(join(directory, "package.json"), JSON.stringify({ private: true, packageManager, type: "module" }));
	await writeFile(join(directory, "pnpm-workspace.yaml"), 'packages: ["packages/*"]\n');
	await writeFile(join(directory, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\nimporters:\n  .: {}\n");
	await mkdir(join(directory, "node_modules"));
	await symlink(new URL("node_modules/vite-plus", root), join(directory, "node_modules/vite-plus"), "junction");
	await mkdir(join(directory, "packages/source"), { recursive: true });
	await writeFile(join(directory, "packages/source/package.json"), '{"name":"source","version":"0.0.0"}');
	await writeFile(join(directory, "packages/source/content.txt"), "first");
	await writeFile(
		join(directory, "build.mjs"),
		`import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
mkdirSync("dist", { recursive: true });
writeFileSync("dist/bundle.txt", readFileSync("packages/source/content.txt"));`,
	);
	await writeFile(
		join(directory, "vite.config.ts"),
		`export default { run: { tasks: { bundle: { command: "node build.mjs", cache: { output: ["dist/**"] } } } } };`,
	);
});

afterAll(async () => {
	if (directory) await rm(directory, { recursive: true, force: true });
});

it("restores a missing build artifact and invalidates when source in another workspace changes", async () => {
	const output = join(directory, "dist/bundle.txt");
	run(directory, "bundle");
	expect(await readFile(output, "utf8")).toBe("first");
	await rm(join(directory, "dist"), { recursive: true });
	expect(run(directory, "bundle")).toContain("cache hit");
	expect(await readFile(output, "utf8")).toBe("first");

	await writeFile(join(directory, "packages/source/content.txt"), "second");
	run(directory, "bundle");
	expect(await readFile(output, "utf8")).toBe("second");
});

it("builds prerequisites once when bundling the web app and server together", () => {
	const { plan } = JSON.parse(run(root, "--filter", "web", "--filter", "server", "--dry-run", "--json", "bundle"));
	expect(Object.keys(plan).sort()).toEqual([
		"apps/server#bundle",
		"apps/web#bundle",
		"tooling#capture:build",
		"tooling#pdf:translations",
	]);
	expect(plan["apps/server#bundle"].dependsOn).toContain("tooling#pdf:translations");
	expect(plan["apps/web#bundle"].dependsOn).toEqual(
		expect.arrayContaining(["tooling#capture:build", "tooling#pdf:translations"]),
	);
});
