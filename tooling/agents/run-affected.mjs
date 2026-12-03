import { spawnSync } from "node:child_process";
import { gitPaths, root, workspaceGraph } from "./workspaces.mjs";

const [task, ...args] = process.argv.slice(2);
const base = process.env.BASE_REF ?? "origin/main";
const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
const mergeBase = git("merge-base", base, "HEAD");
// A shallow CI checkout may have both commits without their connecting history.
const comparison = mergeBase.status === 0 ? mergeBase : git("rev-parse", "--verify", `${base}^{commit}`);
const packages = workspaceGraph();
const directories = Object.keys(packages).filter((directory) => directory !== ".");
const selected = new Set();

if (comparison.status !== 0) {
	console.warn(`Could not resolve ${base}; running ${task} in all workspaces.`);
	for (const directory of directories) selected.add(directory);
} else {
	const changed = [
		...gitPaths("diff", "--name-only", "--no-renames", comparison.stdout.trim()),
		...gitPaths("ls-files", "--others", "--exclude-standard"),
	];
	for (const file of changed) {
		const owner = directories.find((directory) => file.startsWith(`${directory}/`));
		if (owner) selected.add(owner);
		else {
			// Root configuration, removed workspaces, and shared files may affect any package.
			for (const directory of directories) selected.add(directory);
			break;
		}
	}
}

const filters = [...selected].flatMap((directory) => ["--filter", `...${packages[directory].name}`]);
if (filters.length === 0) {
	console.log(`No affected workspaces for ${task}.`);
	process.exit(0);
}

const options = task === "typecheck" ? ["--cache"] : ["--concurrency-limit", "1"];
const result = spawnSync("vp", ["run", ...options, ...filters, "--filter", `!${packages["."].name}`, task, ...args], {
	cwd: root,
	stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
