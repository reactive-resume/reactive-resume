import { gunzipSync } from "node:zlib";
import { expect, it, vi } from "vite-plus/test";
import { encodeRpc } from "./node-encoding";

const gate = vi.hoisted(() => vi.fn(async () => "last"));
vi.mock("@reactive-resume/api/routers", async () => {
	const { os } = await import("@orpc/server");
	return {
		default: {
			applications: {
				listSummary: os.handler(() => ["first"]),
				agenda: os.handler(() => ({ active: 12, items: [] })),
				choices: os.handler(() => [{ company: "Fictional" }]),
			},
			career: {
				answers: {
					list: os.handler(() => ["answer"]),
					evidence: os.handler(() => ["evidence"]),
					save: os.handler(() => ["saved"]),
				},
				factReferences: os.handler(() => ["label"]),
				notifications: os.handler(() => ["reminder"]),
				pendingOpportunities: os.handler(() => ["pending"]),
				schedules: os.handler(() => ["search"]),
				stories: os.handler(() => ["story"]),
				storyReferences: os.handler(() => ["story"]),
				savedItems: os.handler(() => ["assessment"]),
				workspace: os.handler(() => ({ checklist: [] })),
				saveWorkspace: os.handler(() => ({ saved: true })),
				facts: os.handler(() => ["fact"]),
				factList: os.handler(() => ["fact"]),
				coachFacts: os.handler(() => ["fact"]),
				forgottenFacts: os.handler(() => []),
				profile: os.handler(() => ({ memoryMode: "ask" })),
			},
			agent: {
				threads: {
					get: os.handler(() => ({ messages: [{ id: "demo" }] })),
					coachHistory: os.handler(() => ({ interrupted: ["demo"] })),
					recipient: os.handler(() => ({ aiProviderId: "local" })),
				},
			},
			aiProviders: { list: os.handler(() => []) },
			auth: { providers: { list: os.handler(() => ({ passkey: "Passkey" })) } },
			documents: { navigationCounts: os.handler(() => gate()) },
			other: os.handler(() => "unrelated"),
		},
	};
});
const { handleRpc } = await import("./handler");
const base = "http://localhost:3000/api/rpc/";
const headers = {
	"Content-Type": "application/json",
	"Sec-Fetch-Site": "same-origin",
	"Sec-Fetch-Mode": "cors",
	"Accept-Encoding": "br, gzip, deflate",
};
const path = "applications/listSummary";
const request = (extra = {}) =>
	new Request(base + path, { method: "POST", headers: { ...headers, ...extra }, body: "{}" });
const batch = (second: string, first = path) =>
	handleRpc(
		new Request(base + first + "/__batch__", {
			method: "POST",
			headers: { ...headers, "x-orpc-batch": "streaming" },
			body: JSON.stringify([first, second].map((name) => ({ url: base + name, body: {} }))),
		}),
		"127.0.0.1",
		encodeRpc,
	);

it("flushes the first streamed batch result while the second procedure is blocked", async () => {
	const pending = Promise.withResolvers<string>();
	gate.mockReturnValueOnce(pending.promise);
	try {
		const response = await batch("documents/navigationCounts");
		expect(response.status).toBe(207);
		expect(response.headers.get("Content-Encoding")).toBe("gzip");
		expect(response.headers.get("Cache-Control")).toContain("private, no-store");
		expect(response.headers.get("Content-Length")).toBeNull();
		expect(response.headers.get("Vary")).toContain("Accept-Encoding");
		if (!response.body) throw new Error("Expected response stream");
		const reader = response.body
			.pipeThrough(new DecompressionStream("gzip"))
			.pipeThrough(new TextDecoderStream())
			.getReader();
		let messages = "";
		while (!messages.includes("first")) {
			const { value, done } = await reader.read();
			if (done) throw new Error("Missing first event");
			messages += value;
		}
		expect(messages).not.toContain("last");
		pending.resolve("last");
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			messages += value;
		}
		expect(messages).toContain("last");
	} finally {
		pending.resolve("last");
	}
});

it("excludes a mixed batch even when its envelope names a collection", async () => {
	const response = await batch("other");
	expect(response.headers.has("Content-Encoding")).toBe(false);
	expect(await response.text()).toContain("unrelated");
});

it("streams Today with notifications, but never compresses job choices alongside provider settings", async () => {
	const response = await batch("applications/agenda", "career/notifications");
	expect(response.headers.get("Content-Encoding")).toBe("gzip");
	const body = gunzipSync(await response.bytes()).toString();
	expect(body).toContain("reminder");
	expect(body).toContain('"active":12');
	const mixed = await batch("aiProviders/list", "applications/choices");
	expect(mixed.headers.has("Content-Encoding")).toBe(false);
	expect(await mixed.text()).toContain("Fictional");
});

it("compresses pending roles with schedules and keeps unrelated reads separate", async () => {
	const response = await batch("career/pendingOpportunities", "career/schedules");
	expect(response.headers.get("Content-Encoding")).toBe("gzip");
	const body = gunzipSync(await response.bytes()).toString();
	expect(body).toContain('"search"');
	expect(body).toContain('"pending"');
	expect((await batch("career/pendingOpportunities", "aiProviders/list")).headers.has("Content-Encoding")).toBe(false);
});

it("compresses saved answer reads and their evidence but skips a batch containing a write", async () => {
	const response = await batch("career/answers/evidence", "career/answers/list");
	expect(response.headers.get("Content-Encoding")).toBe("gzip");
	const body = gunzipSync(await response.bytes()).toString();
	expect(body).toContain('"answer"');
	expect(body).toContain('"evidence"');
	const mixed = await batch("career/answers/save", "career/factReferences");
	expect(mixed.headers.has("Content-Encoding")).toBe(false);
	expect(await mixed.text()).toContain('"saved"');
});

it("compresses finite workspace reads but skips providers and workspace writes", async () => {
	const response = await batch("career/workspace", "career/savedItems");
	expect(response.headers.get("Content-Encoding")).toBe("gzip");
	const body = gunzipSync(await response.bytes()).toString();
	expect(body).toContain('"assessment"');
	expect(body).toContain('"checklist"');
	for (const path of ["aiProviders/list", "career/saveWorkspace"]) {
		const other = await batch(path, "career/workspace");
		expect(other.headers.has("Content-Encoding")).toBe(false);
		expect(await other.text()).toContain('"checklist"');
	}
});

it("compresses Knowledge collections but leaves settings and provider batches alone", async () => {
	for (const [first, second] of [
		["career/facts", "career/profile"],
		["career/storyReferences", "career/factList"],
		["career/coachFacts", "career/stories"],
		["career/stories", "career/forgottenFacts"],
	] as const) {
		const response = await batch(second, first);
		expect(response.headers.get("Content-Encoding")).toBe("gzip");
		expect(gunzipSync(await response.bytes()).toString()).toContain(
			first === "career/facts" || first === "career/coachFacts" ? '"fact"' : '"story"',
		);
	}
	for (const first of ["career/profile", "aiProviders/list"]) {
		const mixed = await batch("career/profile", first);
		expect(mixed.headers.has("Content-Encoding")).toBe(false);
		await mixed.text();
	}
	const provider = await batch("aiProviders/list", "career/facts");
	expect(provider.headers.has("Content-Encoding")).toBe(false);
	await provider.text();
});

it("can stream a collection next to the public sign-in method labels", async () => {
	const response = await batch("auth/providers/list");
	expect(response.headers.get("Content-Encoding")).toBe("gzip");
	const body = gunzipSync(await response.bytes()).toString();
	expect(body).toContain("Passkey");
	expect(body).toContain("first");
});

it("propagates a cancelled compressed batch to its source stream", async () => {
	const cancel = vi.fn();
	const response = new Response(
		new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("data: first\n\n"));
			},
			cancel,
		}),
		{ headers: { "Content-Type": "text/event-stream" }, status: 207 },
	);
	const encoded = encodeRpc(request(), response, ["/api/rpc/" + path]);
	expect(encoded.headers.get("Content-Encoding")).toBe("gzip");
	if (!encoded.body) throw new Error("Expected response stream");
	const reader = encoded.body.getReader();
	expect((await reader.read()).done).toBe(false);
	await reader.cancel();
	await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
});

it.each(["agent/threads/get", "agent/threads/coachHistory"])(
	"compresses a standalone %s but keeps mixed responses untouched",
	async (name) => {
		const read = (site: string) =>
			handleRpc(
				new Request(base + name, {
					method: "POST",
					headers: { ...headers, "Sec-Fetch-Site": site },
					body: "{}",
				}),
				"127.0.0.1",
				encodeRpc,
			);
		const compressed = await read("same-origin");
		const identity = await read("cross-site");
		expect(identity.headers.has("Content-Encoding")).toBe(false);
		expect(compressed.headers.get("Content-Encoding")).toBe("gzip");
		expect(compressed.headers.get("Cache-Control")).toContain("private, no-store");
		expect(gunzipSync(await compressed.bytes()).toString()).toBe(await identity.text());
		for (const other of ["career/facts", "agent/threads/recipient", "aiProviders/list"]) {
			const mixed = await batch(name, other);
			expect(mixed.headers.has("Content-Encoding")).toBe(false);
			expect(await mixed.text()).toContain('"demo"');
		}
	},
);

it("keeps the original bytes and private cache policy for unbatched reads", async () => {
	const compressed = await handleRpc(request(), "127.0.0.1", encodeRpc);
	const control = await handleRpc(request(), "127.0.0.1");
	expect(compressed.headers.get("Content-Encoding")).toBe("gzip");
	expect(compressed.headers.get("Cache-Control")).toBe(control.headers.get("Cache-Control"));
	expect(gunzipSync(await compressed.bytes()).toString()).toBe(await control.text());
});

it.each([
	{ "Sec-Fetch-Site": "cross-site" },
	{ "Sec-Fetch-Site": "same-site" },
	{ "Sec-Fetch-Mode": "navigate" },
	{ "Accept-Encoding": "gzip;q=0, *;q=1" },
	{ "Accept-Encoding": "identity" },
])("respects request metadata %o", async (extra) => {
	const response = await handleRpc(request(extra), "127.0.0.1", encodeRpc);
	expect(response.headers.has("Content-Encoding")).toBe(false);
	expect(await response.json()).toEqual({ json: ["first"] });
});

it.each([
	{ "Content-Type": "text/event-stream" },
	{ "Content-Disposition": "attachment" },
	{ "Content-Encoding": "br" },
	{ "Cache-Control": "private, no-transform" },
])("leaves other streams, files and existing encodings alone %o", (extra) => {
	const response = new Response("data", { headers: { "Content-Type": "application/json", ...extra } });
	expect(encodeRpc(request(), response, ["/api/rpc/" + path])).toBe(response);
});
