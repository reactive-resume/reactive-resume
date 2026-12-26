import type { EncodeRpc } from "./handler";
import { Duplex } from "node:stream";
import { constants, createGzip } from "node:zlib";
import { acceptsGzip } from "../http/gzip";

// Only same-origin web reads of collections and their small companion reads. Never
// transform arbitrary mixed batches, sessions, credentials, live events or files.
const collections = new Set([
	"/api/rpc/applications/listSummary",
	"/api/rpc/applications/choices",
	"/api/rpc/applications/navigation",
	"/api/rpc/applications/agenda",
	"/api/rpc/career/answers/list",
	"/api/rpc/career/answers/evidence",
	"/api/rpc/career/citedFacts",
	"/api/rpc/career/coachFacts",
	"/api/rpc/career/factList",
	"/api/rpc/career/factReferences",
	"/api/rpc/career/facts",
	"/api/rpc/career/savedItems",
	"/api/rpc/career/stories",
	"/api/rpc/career/storyReferences",
	"/api/rpc/career/workspace",
	"/api/rpc/career/pendingOpportunities",
	"/api/rpc/documents/list",
	"/api/rpc/documents/choices",
	"/api/rpc/documents/page",
	"/api/rpc/resume/getById",
	"/api/rpc/coverLetters/getById",
]);
const companions = new Set([
	"/api/rpc/applications/lanes/get",
	"/api/rpc/applications/listTrash",
	"/api/rpc/auth/providers/list", // Public sign-in method labels on the account screen.
	"/api/rpc/career/notifications",
	"/api/rpc/career/schedules",
	"/api/rpc/career/forgottenFacts",
	"/api/rpc/career/profile",
	"/api/rpc/documents/navigationCounts",
]);

function compressibleRead(procedures: string[]) {
	// Keep a transcript or its history flags separate from every other procedure.
	if (
		procedures.length === 1 &&
		(procedures[0] === "/api/rpc/agent/threads/get" || procedures[0] === "/api/rpc/agent/threads/coachHistory")
	)
		return true;
	return (
		procedures.some((path) => collections.has(path)) &&
		procedures.every((path) => collections.has(path) || companions.has(path))
	);
}

export const encodeRpc: EncodeRpc = (request, response, procedures) => {
	if (
		request.headers.get("Sec-Fetch-Site") !== "same-origin" ||
		request.headers.get("Sec-Fetch-Mode") !== "cors" ||
		!compressibleRead(procedures) ||
		!response.body ||
		!response.ok ||
		response.headers.has("Content-Encoding") ||
		response.headers.has("Content-Disposition") ||
		/\bno-transform\b/i.test(response.headers.get("Cache-Control") ?? "") ||
		!acceptsGzip(request)
	)
		return response;
	const type = response.headers.get("Content-Type")?.split(";")[0];
	const batch = response.status === 207 && type === "text/event-stream";
	if (!batch && type !== "application/json") return response;
	const headers = new Headers(response.headers);
	headers.delete("Content-Length");
	headers.set("Content-Encoding", "gzip");
	headers.append("Vary", "Accept-Encoding");
	// oRPC writes one event per resolved operation. Flush each chunk so that the
	// first result can be consumed before the slowest query completes.
	const gzip = createGzip({
		level: constants.Z_BEST_SPEED,
		memLevel: 6,
		...(batch ? { flush: constants.Z_SYNC_FLUSH } : {}),
	});
	// Node's stream declarations have different BYOB overloads. Gzip consumes and emits bytes.
	const transform = Duplex.toWeb(gzip) as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>;
	const body = response.body.pipeThrough(transform);
	return new Response(body, { status: response.status, statusText: response.statusText, headers });
};
