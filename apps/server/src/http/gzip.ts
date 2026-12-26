import { parseAccept } from "hono/utils/accept";

/** An explicit gzip preference wins over the wildcard, including gzip;q=0. */
export function acceptsGzip(request: Request) {
	const encodings = parseAccept(request.headers.get("Accept-Encoding") ?? "");
	const quality = (name: string) => encodings.find(({ type }) => type.toLowerCase() === name)?.q;
	const gzip = quality("gzip") ?? quality("*") ?? 0;
	return gzip > 0 && gzip >= (quality("identity") ?? 0);
}
