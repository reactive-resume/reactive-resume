import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const root = resolve(import.meta.dirname, "../..");

export function workspaceGraph() {
	const graph = execFileSync("vp", ["run", "--json"], { cwd: root, encoding: "utf8" });
	return JSON.parse(graph).packages;
}

export function manifest(directory) {
	return JSON.parse(readFileSync(resolve(root, directory, "package.json"), "utf8"));
}

export function gitPaths(...args) {
	return execFileSync("git", [...args, "-z"], { cwd: root, encoding: "utf8" })
		.split("\0")
		.filter(Boolean);
}
