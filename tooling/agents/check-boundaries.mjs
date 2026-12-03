import { existsSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { parseSync, Visitor } from "vite-plus";
import policy from "./workspace-boundaries.json" with { type: "json" };
import { gitPaths, manifest, root, workspaceGraph } from "./workspaces.mjs";

const packages = Object.entries(workspaceGraph()).filter(([directory]) => directory !== ".");
const directories = new Map(packages.map(([directory, pkg]) => [pkg.name, directory]));
const workspaceForFile = (file) => packages.find(([directory]) => file.startsWith(`${directory}/`))?.[0];
const manifests = new Map(packages.map(([directory]) => [directory, manifest(directory)]));
const dependencyNames = new Map(
	Array.from(manifests, ([directory, pkg]) => {
		return [
			directory,
			new Set(
				Object.keys({
					...pkg.dependencies,
					...pkg.devDependencies,
					...pkg.peerDependencies,
					...pkg.optionalDependencies,
				}),
			),
		];
	}),
);
const errors = [];

for (const [directory] of packages) {
	const tags = policy.tags[directory];
	if (!tags) errors.push(`${directory}: declare workspace tags in workspace-boundaries.json`);
	const denied = new Set(tags?.flatMap((tag) => policy.deny[tag] ?? []));
	for (const dependency of dependencyNames.get(directory)) {
		const targetTags = policy.tags[directories.get(dependency)] ?? [];
		// Mobile's API dependency supplies the router type. Oxlint restricts its imports to types.
		if (
			directory === "apps/mobile" &&
			dependency === "@reactive-resume/api" &&
			manifests.get(directory).peerDependencies?.[dependency]
		)
			continue;
		const forbidden = targetTags.find((tag) => denied.has(tag) || tag === "app:web" || tag === "app:server");
		if (forbidden) errors.push(`${directory}/package.json: ${dependency} has forbidden tag ${forbidden}`);
	}
}

function importReferences(file, source) {
	const imports = [];
	const record = (specifier, start) => {
		if (specifier?.type === "Literal" && typeof specifier.value === "string") imports.push([specifier.value, start]);
	};
	new Visitor({
		ImportDeclaration: (node) => record(node.source, node.start),
		ExportAllDeclaration: (node) => record(node.source, node.start),
		ExportNamedDeclaration: (node) => record(node.source, node.start),
		ImportExpression: (node) => record(node.source, node.start),
		TSExternalModuleReference: (node) => record(node.expression, node.start),
		TSImportType: (node) => record(node.source, node.start),
		CallExpression: (node) => {
			if (node.callee.type === "Identifier" && node.callee.name === "require") record(node.arguments[0], node.start);
		},
	}).visit(parseSync(file, source).program);
	return imports;
}

for (const file of new Set(gitPaths("ls-files", "--cached", "--others", "--exclude-standard"))) {
	const directory = workspaceForFile(file);
	const path = resolve(root, file);
	if (!directory || !/\.[cm]?[jt]sx?$/.test(file) || !existsSync(path)) continue;
	const source = readFileSync(path, "utf8");
	const lines = source.split("\n");
	for (const [specifier, start] of importReferences(file, source)) {
		const line = source.slice(0, start).split("\n").length;
		if (lines[line - 2]?.trimStart().startsWith("// @boundaries-ignore ")) continue;
		if (specifier.startsWith(".")) {
			const target = relative(root, resolve(dirname(path), specifier));
			if (workspaceForFile(target) !== directory) errors.push(`${file}:${line}: use a package export for ${specifier}`);
			continue;
		}
		if (isBuiltin(specifier) || /^(?:@\/|~\/|#|\/|\w+:)/.test(specifier)) continue;
		const dependency = specifier
			.split("/")
			.slice(0, specifier.startsWith("@") ? 2 : 1)
			.join("/");
		if (directories.get(dependency) === directory || policy.implicitDependencies.includes(dependency)) continue;
		if (!dependencyNames.get(directory).has(dependency))
			errors.push(`${file}:${line}: undeclared dependency ${dependency}`);
	}
}

if (errors.length > 0) {
	console.error(errors.join("\n"));
	process.exitCode = 1;
} else {
	console.log(`Package boundaries OK (${packages.length} workspaces).`);
}
