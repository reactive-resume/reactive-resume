import { gunzipSync } from "node:zlib";
import { expect, it, vi } from "vite-plus/test";
import { publicJson } from "./public-json";

vi.mock("@reactive-resume/env/server", () => ({ env: { CLOUDFLARE: false } }));

const url = "https://example.test/schema.json";
const request = (encoding = "identity") => new Request(url, { headers: { "Accept-Encoding": encoding } });

it("generates one public document for simultaneous readers with independent body streams", async () => {
	vi.stubEnv("VERCEL", "");
	try {
		const generate = vi.fn(async () => ({ fixtures: ["one", "two"] }));
		const serve = publicJson(generate, { Vary: "Accept" });
		const [plain, compressed, other] = await Promise.all([
			serve(request("gzip;q=0, *;q=1")),
			serve(request("br, gzip")),
			serve(request("gzip")),
		]);
		expect(generate).toHaveBeenCalledOnce();
		expect(plain.headers.has("Content-Encoding")).toBe(false);
		expect(plain.headers.get("Vary")).toBe("Accept, Accept-Encoding");
		const text = await plain.text();
		for (const response of [compressed, other]) {
			expect(response.headers.get("Content-Encoding")).toBe("gzip");
			const data = await response.arrayBuffer();
			expect(response.headers.get("Content-Length")).toBe(String(data.byteLength));
			expect(gunzipSync(new Uint8Array(data)).toString()).toBe(text);
			expect(response.headers.get("ETag")).toEqual(plain.headers.get("ETag"));
		}
	} finally {
		vi.unstubAllEnvs();
	}
});

it("retries a failed generation and honors conditional and HEAD requests", async () => {
	const generate = vi.fn().mockRejectedValueOnce(new Error("retry")).mockResolvedValue({ answer: 42 });
	const serve = publicJson(generate, { "Cache-Control": "public, max-age=60" });
	await expect(serve(request())).rejects.toThrow("retry");
	const head = await serve(new Request(url, { method: "HEAD" }));
	expect(head.body).toBeNull();
	const tag = head.headers.get("ETag") ?? "";
	const cached = await serve(new Request(url, { headers: { "If-None-Match": tag } }));
	expect(cached.status).toBe(304);
	expect(cached.body).toBeNull();
	expect(cached.headers.get("Cache-Control")).toBe("public, max-age=60");
	expect(await (await serve(request())).json()).toEqual({ answer: 42 });
	expect(generate).toHaveBeenCalledTimes(2);
});

it.each(["identity", "gzip"])(
	"keeps cached %s bytes intact across cancellations and edits to a reader's copy",
	async (encoding) => {
		vi.stubEnv("VERCEL", "");
		try {
			const content = { title: "Résumé 中", text: "a".repeat(4096) };
			const serve = publicJson(() => content, {});
			const read = () => serve(request(encoding));
			const [one, two, cancelled] = await Promise.all([read(), read(), read()]);
			await cancelled.body?.cancel();
			const bytes = await one.bytes();
			expect(one.headers.get("Content-Length")).toBe(String(bytes.byteLength));
			bytes.fill(0);
			for (const response of [two, await read()]) {
				const body = await response.bytes();
				const plain = encoding === "gzip" ? gunzipSync(body) : body;
				expect(new TextDecoder().decode(plain)).toBe(JSON.stringify(content));
				expect(response.headers.get("ETag")).toBe(one.headers.get("ETag"));
			}
			const head = await serve(new Request(url, { method: "HEAD", headers: { "Accept-Encoding": encoding } }));
			expect(head.body).toBeNull();
			expect(head.headers.get("Content-Length")).toBe(String(bytes.byteLength));
			expect(head.headers.get("Content-Encoding")).toBe(encoding === "gzip" ? "gzip" : null);
		} finally {
			vi.unstubAllEnvs();
		}
	},
);

it("leaves compression to the platform on Vercel", async () => {
	vi.stubEnv("VERCEL", "1");
	try {
		const value = { title: "Résumé" };
		const serve = publicJson(() => value, {});
		const response = await serve(request("br, gzip"));
		expect(response.headers.get("Content-Encoding")).toBeNull();
		expect(response.headers.get("Content-Length")).toBe(String(new TextEncoder().encode(JSON.stringify(value)).length));
		expect(await response.json()).toEqual(value);
	} finally {
		vi.unstubAllEnvs();
	}
});
