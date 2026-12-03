import { spawnSync } from "node:child_process";
import { gitPaths, root } from "./workspaces.mjs";

const files = gitPaths("diff", "--cached", "--name-only", "--diff-filter=ACMR").filter((file) => !/\.mdx?$/.test(file));
if (files.length > 0) {
	const result = spawnSync(
		"git",
		["--literal-pathspecs", "grep", "--cached", "-nIE", "<{7} |>{7} |^={7}$", "--", ...files],
		{ cwd: root, stdio: "inherit" },
	);
	if (result.error) throw result.error;
	if (result.status === 0) console.error("Merge conflict markers found in staged files.");
	process.exitCode = result.status === 1 ? 0 : result.status || 1;
}
