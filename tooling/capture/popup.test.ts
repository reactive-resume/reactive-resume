// @vitest-environment happy-dom
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { build } from "esbuild";

async function popup(url = "https://jobs.example.test/role", description = "Posting", firefox = false) {
	const html = await readFile(resolve("capture/popup.html"), "utf8");
	document.body.innerHTML = html.replace(/<link[^>]*>|<script[^>]*>[\s\S]*?<\/script>/g, "");
	const stored: Record<string, unknown> = {};
	const chrome = {
		storage: {
			local: {
				setAccessLevel: vi.fn(),
				get: async () => stored,
				set: async (data: object) => Object.assign(stored, data),
				remove: async (key: string) => {
					delete stored[key];
				},
			},
		},
		tabs: {
			query: async () => [{ id: 74, url }],
			create: vi.fn(async (_input: { url: string }) => {}),
		},
		scripting: {
			executeScript: vi.fn(async () => [
				{
					result: {
						url: url.includes("?") ? url : url + "?token=SECRET",
						role: description ? "Role" : "",
						company: description ? "Co" : "",
						location: "Berlin",
						description,
						truncated: false,
						cookies: "PRIVATE",
					},
				},
			]),
		},
	};
	const bundled = await build({
		entryPoints: [resolve("capture/popup.mjs")],
		bundle: true,
		write: false,
		format: "esm",
	});
	const source = bundled.outputFiles[0]?.text;
	if (!source) throw new Error("Missing popup bundle");
	const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
	const permissions = { contains: vi.fn(async () => false), request: vi.fn(async () => false) };
	const browser = {
		...chrome,
		runtime: { getURL: () => "moz-extension://test/" },
		storage: { local: { ...chrome.storage.local, setAccessLevel: undefined } },
		permissions,
	};
	await new AsyncFunction("chrome", "document", "window", "globalThis", source)(
		firefox ? undefined : chrome,
		document,
		{ close: vi.fn() },
		firefox ? { browser } : globalThis,
	);
	const get = (id: string) => {
		const node = document.getElementById(id);
		if (!node) throw new Error("Missing fixture element");
		return node;
	};
	const connect = async (origin: string) => {
		(get("server") as HTMLInputElement).value = origin;
		get("connect").dispatchEvent(new Event("submit", { cancelable: true }));
		await vi.waitFor(() => expect(stored.installation).toBe(origin));
	};
	const edit = (value: string) => {
		const field = get("description") as HTMLTextAreaElement;
		field.value = value;
		field.dispatchEvent(new Event("input"));
	};
	const sent = async () => {
		await vi.waitFor(() => expect(chrome.tabs.create).toHaveBeenCalledOnce());
		const dest = new URL(chrome.tabs.create.mock.calls[0]?.[0].url ?? "");
		expect(dest.origin).toBe("https://rxresu.me");
		return JSON.parse(decodeURIComponent(dest.hash.slice(9)));
	};
	return { get, connect, stored, chrome, edit, sent, permissions };
}

it("connects, transfers only bounded posting fields to the selected installation, disconnects and reconnects", async () => {
	const { get, connect, stored, chrome } = await popup();
	get("settings").click();
	await connect("https://resume.example.test");
	get("capture").click();
	await vi.waitFor(() => expect(chrome.tabs.create).toHaveBeenCalledOnce());
	const destinationUrl = chrome.tabs.create.mock.calls[0]?.[0]?.url;
	if (!destinationUrl) throw new Error("Missing capture destination");
	const destination = new URL(destinationUrl);
	expect(destination.origin).toBe("https://resume.example.test");
	expect(decodeURIComponent(destination.hash)).not.toMatch(/SECRET|PRIVATE|cookies|token/);
	expect(chrome.scripting.executeScript).toHaveBeenCalledWith({
		target: { tabId: 74 },
		world: "ISOLATED",
		files: ["content.js"],
	});
	get("settings").click();
	get("disconnect").click();
	await vi.waitFor(() => expect(stored.installation).toBeUndefined());
	await connect("https://second.example.test");
	expect(chrome.storage.local.setAccessLevel).toHaveBeenCalledWith({ accessLevel: "TRUSTED_CONTEXTS" });
});

it("previews locally, can restore edits and sends only the reviewed text without the optional URL", async () => {
	const { get, stored, chrome, edit, sent } = await popup();
	expect(get("role").textContent).toBe("Role");
	expect(get("address").textContent).not.toContain("SECRET");
	expect(chrome.tabs.create).not.toHaveBeenCalled();
	expect(stored).toEqual({});
	edit("A change");
	get("restore").click();
	expect((get("description") as HTMLTextAreaElement).value).toBe("Posting");
	edit("Revised");
	get("include-link").click();
	get("capture").click();
	expect(await sent()).toMatchObject({ role: "Role", description: "Revised", url: "" });
});

it("offers a clean link when the posting is missing", async () => {
	const { get, sent } = await popup("https://jobs.example.test/role?jk=42&token=SECRET", "");
	expect(get("fallback").hidden).toBe(false);
	get("fallback").click();
	expect(await sent()).toEqual({
		role: "",
		company: "",
		location: "",
		description: "",
		url: "https://jobs.example.test/role?jk=42",
		truncated: false,
	});
});

it("omits an ambiguous URL and identifies a pasted header without AI", async () => {
	const { get, edit, sent } = await popup("https://jobs.example.test/role?unknown=PRIVATE", "");
	expect(get("fallback").hidden).toBe(true);
	expect(get("warning").textContent).toContain("Link omitted");
	edit("Engineer — Fictional Co (Berlin)\n" + "x".repeat(21000));
	expect(get("role").textContent).toBe("Engineer");
	expect(get("warning").textContent).toContain("20,000");
	get("capture").click();
	const result = await sent();
	expect(result).toMatchObject({
		role: "Engineer",
		company: "Fictional Co",
		location: "Berlin",
		truncated: true,
		url: "",
	});
	expect(result.description).toHaveLength(20000);
});

it("keeps paste available on restricted tabs and rejects an unsafe server", async () => {
	const { get, chrome, stored, edit, sent } = await popup("chrome://extensions");
	expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
	get("settings").click();
	(get("server") as HTMLInputElement).value = "http://resume.example.test";
	get("connect").dispatchEvent(new Event("submit", { cancelable: true }));
	expect(get("server-error").textContent).toContain("HTTPS");
	expect(stored).toEqual({});
	get("settings").click();
	edit("A job description");
	get("capture").click();
	expect(await sent()).toMatchObject({ description: "A job description", url: "" });
});

it("previews with only Firefox APIs and keeps capture available if form consent is declined", async () => {
	const { get, permissions, sent } = await popup(undefined, undefined, true);
	expect(get("role").textContent).toBe("Role");
	expect(permissions.request).not.toHaveBeenCalled();
	get("open-packet").click();
	await vi.waitFor(() => expect(permissions.contains).toHaveBeenCalledOnce());
	expect(get("packet-picker").hidden).toBe(true);
	get("grant").click();
	await vi.waitFor(() => expect(get("consent-error").textContent).toContain("off"));
	expect(permissions.request).toHaveBeenCalledWith({ data_collection: ["personallyIdentifyingInfo"] });
	expect(get("packet-picker").hidden).toBe(true);
	permissions.request.mockResolvedValueOnce(true);
	get("grant").click();
	await vi.waitFor(() => expect(get("packet-picker").hidden).toBe(false));
	get("back").click();
	get("capture").click();
	expect(await sent()).toMatchObject({ role: "Role", description: "Posting" });
});
