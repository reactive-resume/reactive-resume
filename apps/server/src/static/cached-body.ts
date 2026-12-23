import { createHash } from "node:crypto";
import { env } from "@reactive-resume/env/server";
import { matchesIfNoneMatch } from "@reactive-resume/utils/http";
import { acceptsGzip } from "../http/gzip";

/** Coalesce concurrent first readers. Keep only the value, never the first request's async context or a failure. */
export function loadOnce<T extends object>(load: () => Promise<T>) {
	let value: T | undefined;
	let pending: Promise<T> | undefined;
	return () =>
		value ??
		(pending ??= load()
			.then((result) => {
				value = result;
				return result;
			})
			.finally(() => {
				pending = undefined;
			}));
}

/** Deployment-constant bodies only. A fresh stream for each reader, one optional compressed copy on Node. */
export function cachedBody(text: string) {
	// A weak validator covers both encodings of the same document.
	const etag = `W/"${createHash("sha256").update(text).digest("base64url")}"`;
	// The Node adapter sends a Uint8Array directly. Sending a Blob copies its bytes on every request.
	const node = !env.CLOUDFLARE && process.env.VERCEL !== "1";
	const identity = node ? new TextEncoder().encode(text) : new Blob([text]);
	const gzip = loadOnce(() =>
		new Response(new Blob([identity]).stream().pipeThrough(new CompressionStream("gzip"))).bytes(),
	);
	return async (request: Request, headers: Headers) => {
		headers.append("Vary", "Accept-Encoding");
		headers.set("ETag", etag);
		if (matchesIfNoneMatch(request.headers.get("If-None-Match"), etag))
			return new Response(null, { status: 304, headers });
		const compressed = node && acceptsGzip(request);
		const body = compressed ? await gzip() : identity;
		if (compressed) headers.set("Content-Encoding", "gzip");
		headers.set("Content-Length", String(body instanceof Blob ? body.size : body.byteLength));
		return new Response(request.method === "HEAD" ? null : body, { headers });
	};
}
