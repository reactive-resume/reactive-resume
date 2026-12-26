import type { MiddlewareHandler } from "hono";
import { createRenderCache } from "./render-cache";

type Asset = { body: Uint8Array<ArrayBuffer>; headers: Record<string, string> };
const chunk = /^\/assets\/[\w.-]{1,180}-[\w-]{8}\.(?:m?js|css|wasm)$/;
const fileHeaders = new Set([
	"cache-control",
	"content-type",
	"content-encoding",
	"content-length",
	"last-modified",
	"vary",
]);
export const IMMUTABLE = "public, max-age=31536000, immutable";

/** Group ordinary browser requests by the first prebuilt encoding Hono would try.
 * Leave quality weights and other variants to the file server. */
function preferredEncoding(accepted: string | undefined) {
	if (!accepted || accepted.length > 128 || accepted.includes(";")) return;
	const tokens = accepted.split(",").map((item) => item.trim());
	if (tokens.includes("br")) return "br";
	if (!tokens.includes("zstd") && tokens.includes("gzip")) return "gzip";
}

function cacheable({ headers, status }: Response, encoding: string) {
	if (status !== 200 || headers.get("cache-control") !== IMMUTABLE) return false;
	for (const name of headers.keys()) if (!fileHeaders.has(name)) return false;
	if (headers.has("vary") && headers.get("vary")?.toLowerCase() !== "accept-encoding") return false;
	const length = Number(headers.get("content-length"));
	if (!(length > 0 && length <= 4 * 1024 * 1024)) return false;
	// The Docker build leaves files smaller than 1 KiB uncompressed.
	const selected = headers.get("content-encoding");
	return selected === encoding || (selected === null && length < 1024);
}

/** Share wire bytes only for fingerprinted public Vite assets. Hono resolves the path and encoding.
 * Bound retained data across both encodings. Large files and uncompressed requests keep streaming. */
export function cacheAssets(serve: MiddlewareHandler): MiddlewareHandler {
	const read = createRenderCache<Asset | null>({
		entries: 512,
		bytes: 12 * 1024 * 1024,
		size: (asset) => asset?.body.byteLength,
	});
	return async (c, next) => {
		if (c.finalized || c.req.method !== "GET" || !chunk.test(c.req.path)) return serve(c, next);
		const encoding = preferredEncoding(c.req.header("accept-encoding"));
		if (
			!encoding ||
			c.req.header("range") !== undefined ||
			c.req.header("if-none-match") !== undefined ||
			c.req.header("if-modified-since") !== undefined
		)
			return serve(c, next);

		// Only the request that opened a stream may return it. Other callers sharing a miss
		// must run their own fallback, even if the first caller already ran next().
		let fallback: Response | void | null = null;
		const asset = await read(c.req.path + "\n" + encoding, async () => {
			const response = await serve(c, next);
			if (!response || !cacheable(response, encoding)) {
				fallback = response;
				return null;
			}
			const body = await response.bytes();
			if (body.byteLength !== Number(response.headers.get("content-length")))
				throw new Error("Incomplete static asset");
			return { body, headers: Object.fromEntries(response.headers) };
		});
		if (!asset) return fallback === null ? serve(c, next) : fallback;
		return new Response(asset.body, { headers: asset.headers });
	};
}
