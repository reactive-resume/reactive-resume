import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { expect, it, vi } from "vite-plus/test";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cacheAssets, IMMUTABLE } from "./asset-cache";

const path = "/assets/app-V4_o-2Nr.js";

it("caches Brotli and gzip separately with fresh headers and leaves ranges and HEAD to the file server", async () => {
	const root = await mkdtemp(join(tmpdir(), "web-assets-"));
	try {
		await mkdir(join(root, "assets"));
		const data = Buffer.from("console.log('asset');".repeat(100));
		const variants = [
			{ ext: "", accept: "identity", encoding: null, bytes: data },
			{ ext: ".br", accept: "gzip, deflate, br, zstd", encoding: "br", bytes: brotliCompressSync(data) },
			{ ext: ".gz", accept: "gzip", encoding: "gzip", bytes: gzipSync(data) },
		];
		for (const { ext, bytes } of variants) await writeFile(join(root, path + ext), bytes);

		const serve = vi.fn(
			serveStatic({
				root,
				precompressed: true,
				onFound: (_, c) => c.header("Cache-Control", IMMUTABLE),
			}),
		);
		const app = new Hono();
		app.use("*", cacheAssets(serve));

		for (const { accept, encoding, bytes } of variants) {
			for (let i = 0; i < 2; i++) {
				const response = await app.request(path, { headers: { "Accept-Encoding": accept } });
				expect(response.status).toBe(200);
				expect(response.headers.get("Content-Encoding")).toBe(encoding);
				expect(response.headers.get("Cache-Control")).toBe(IMMUTABLE);
				expect(response.headers.has("X-Other-Request")).toBe(false);
				response.headers.set("X-Other-Request", "changed");
				expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
			}
		}
		expect(serve).toHaveBeenCalledTimes(4);
		const range = await app.request(path, { headers: { Range: "bytes=0-3", "Accept-Encoding": "identity" } });
		expect(range.status).toBe(206);
		expect(await range.text()).toBe("cons");
		const head = await app.request(path, { method: "HEAD", headers: { "Accept-Encoding": "identity" } });
		expect(head.headers.get("Content-Length")).toBe(String(data.length));
		expect(await head.text()).toBe("");
		expect(serve).toHaveBeenCalledTimes(6);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

const compressed = { "Accept-Encoding": "gzip, deflate, br" };
const immutable = { "Cache-Control": IMMUTABLE, "Content-Length": "3" };

it.each([
	{ "Cache-Control": "private, no-store" },
	{ "Set-Cookie": "test=1" },
	{ "X-Request": "request-1" },
	{ Vary: "Origin" },
	{ "Content-Range": "bytes 0-2/5" },
	{ "Content-Encoding": "gzip" },
	{ "Content-Length": "1024" },
	{ "Content-Length": "8388609", "Content-Encoding": "br" },
])("keeps a private, partial, large or mismatched stream on its original request", async (headers) => {
	const serve = vi.fn(async () => new Response("abc", { headers: { ...immutable, ...headers } }));
	const app = new Hono();
	app.use("*", cacheAssets(serve));
	const replies = await Promise.all([1, 2, 3].map(() => app.request(path, { headers: compressed })));
	expect(await Promise.all(replies.map((r) => r.text()))).toEqual(["abc", "abc", "abc"]);
	expect(serve).toHaveBeenCalledTimes(3);
});

it("leaves every fallback, including concurrent misses, to the correct request", async () => {
	const app = new Hono();
	app.use(
		"*",
		cacheAssets(async (_c, next) => next()),
	);
	const fallback = vi.fn((query: string | undefined) => new Response(query, { status: 404 }));
	app.get("*", (c) => fallback(c.req.query("q")));
	const replies = await Promise.all(
		["one", "two", "three"].map((q) => app.request(path + "?q=" + q, { headers: compressed })),
	);
	expect(await Promise.all(replies.map((r) => r.text()))).toEqual(["one", "two", "three"]);
	expect(fallback).toHaveBeenCalledTimes(3);
});

it("shares a cold read, retries an incomplete one and respects conditional and weighted requests", async () => {
	const app = new Hono();
	app.onError((e) => new Response(e.message, { status: 500 }));
	const serve = vi
		.fn(async () => new Response("abc", { headers: immutable }))
		.mockResolvedValueOnce(new Response("a", { headers: immutable }));
	app.use("*", cacheAssets(serve));
	const request = (headers: Record<string, string> = {}) =>
		app.request(path, { headers: { ...compressed, ...headers } });
	expect((await request()).status).toBe(500);
	const replies = await Promise.all([request(), request({ "Accept-Encoding": "br" }), request()]);
	expect(await Promise.all(replies.map((r) => r.text()))).toEqual(["abc", "abc", "abc"]);
	expect(serve).toHaveBeenCalledTimes(2);
	await request({ "If-None-Match": '"tag"' });
	await request({ "If-Modified-Since": "Mon, 02 Jun 2025 19:43:31 GMT" });
	await request({ "Accept-Encoding": "br;q=0, gzip" });
	await request({ "Accept-Encoding": "zstd, gzip" });
	expect(serve).toHaveBeenCalledTimes(6);
});

it("only keeps fingerprinted Vite scripts, CSS and WebAssembly", async () => {
	const serve = vi.fn(async () => new Response("abc", { headers: immutable }));
	const app = new Hono();
	app.use("*", cacheAssets(serve));
	for (const address of [
		"/assets/plain.js",
		"/index.html",
		"/api/assets/app-abcdefgh.js",
		"/assets/module-abcdefgh.png",
	]) {
		await app.request(address, { headers: compressed });
		await app.request(address, { headers: compressed });
	}
	expect(serve).toHaveBeenCalledTimes(8);
	for (const extension of ["js", "mjs", "css", "wasm"]) {
		const address = "/assets/module-abcdefgh." + extension;
		await app.request(address, { headers: compressed });
		await app.request(address, { headers: compressed });
	}
	expect(serve).toHaveBeenCalledTimes(12);
});
