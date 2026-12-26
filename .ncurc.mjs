/** @type {import("npm-check-updates").RcOptions} */
export default {
	upgrade: true,
	workspaces: true,
	target: (name) => (name.startsWith("@babel/") ? "minor" : "latest"),
};
