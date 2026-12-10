import type { StorageService } from "../storage";
import type { PublicResumeDownloadInput } from "./public-download";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as schema from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { getDefaultFileName } from "@reactive-resume/utils/file";
import { matchesIfNoneMatch } from "@reactive-resume/utils/http";
import { isLive } from "../documents/live";
import { lockUser } from "../documents/ownership";
import { publicResumeData } from "./access-policy";
import { authorizePublicResumeDownload } from "./public-download";
import { publicRenderRateLimiter } from "./public-render-rate-limit";

export type CreatePublicResumePdfInput = PublicResumeDownloadInput;

// A cached file is re-rendered after a day, so template, font and engine fixes reach it without an edit.
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
// Version the rendered bytes and ETag together when a PDF fix must replace cached exports.
const PDF_CACHE_VERSION = "2";
type PendingRender = {
	trustedClient: string;
	admitted: boolean;
	result: Promise<Uint8Array>;
};
// Renders in progress, so a burst of visitors to one resume waits for one render instead of starting many.
const rendering = new Map<string, PendingRender>();

/** `body` is null when the request's `If-None-Match` already names this version (answer 304). */
export type PublicResumePdf = { body: File | null; filename: string; etag: string };

/**
 * Renders a PDF for a public resume identified by username and slug (current or unexpired redirect).
 * Enforces visibility, password access, and rate limiting before generating the file, or before confirming a
 * cached copy is current.
 */
export async function createPublicResumePdf(input: CreatePublicResumePdfInput): Promise<PublicResumePdf> {
	const resume = await authorizePublicResumeDownload(input, "pdf");

	// Every visitor gets the anonymous view, so one cached file serves them all (hidden content never prints anyway).
	const data = publicResumeData(resume);
	// The author's saved download name is private (see redactResumeForViewer), so visitors get the generated one.
	const filename = `${getDefaultFileName({ name: "", slug: "", data })}.pdf`;
	const hash = createHash("sha256").update(PDF_CACHE_VERSION).update(JSON.stringify(data)).digest("hex").slice(0, 32);
	// Each version cleans only its own folder. Avoid the legacy public- filename so old replicas leave it alone.
	// All versions are still under the resume's pdfs/ folder and are deleted with the resume or account.
	const folder = `uploads/${resume.userId}/pdfs/${resume.id}/v${PDF_CACHE_VERSION}`;
	const key = `${folder}/pdf-${hash}.pdf`;
	const etag = `"${hash}"`;
	if (matchesIfNoneMatch(input.requestHeaders.get("if-none-match"), etag)) return { body: null, filename, etag };
	// The cache is best effort: without storage, or when it fails, every request renders as before.
	const storage = await import("../storage")
		.then(({ getStorageService }) => getStorageService())
		.catch(() => undefined);

	const cached = await storage?.read(key).catch(() => null);
	const fresh = cached && (!cached.lastModified || Date.now() - cached.lastModified.getTime() < CACHE_TTL_MS);
	if (cached && fresh)
		return { body: new File([cached.data as Uint8Array<ArrayBuffer>], filename, PDF), filename, etag };

	const { trustedClient } = input;
	for (;;) {
		let pending = rendering.get(key);
		if (!pending) {
			const started: PendingRender = {
				trustedClient,
				admitted: false,
				result: publicRenderRateLimiter.consume({ trustedClient, resumeId: resume.id }).then(() => {
					started.admitted = true;
					return renderAndStore(storage, {
						data,
						filename,
						folder,
						key,
						resumeId: resume.id,
						userId: resume.userId,
					});
				}),
			};
			// Publish the pending render while admission is in progress so concurrent requests share the charge.
			rendering.set(key, started);
			void started.result.finally(() => rendering.delete(key)).catch(() => undefined);
			pending = started;
		}
		try {
			const bytes = await pending.result;
			return { body: new File([bytes as Uint8Array<ArrayBuffer>], filename, PDF), filename, etag };
		} catch (error) {
			if (pending.admitted || pending.trustedClient === trustedClient) throw error;
			// If another visitor's admission failed, try with this visitor's own budget.
		}
	}
}

const PDF = { type: "application/pdf" };

async function renderAndStore(
	storage: StorageService | undefined,
	{
		data,
		filename,
		folder,
		key,
		resumeId,
		userId,
	}: { data: ResumeData; filename: string; folder: string; key: string; resumeId: string; userId: string },
): Promise<Uint8Array> {
	const { createResumePdfFile } = await import("@reactive-resume/pdf/server");
	const file = await createResumePdfFile({ data, filename, uploadOrigin: env.APP_URL });
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (!storage) return bytes;

	try {
		// Publication is serialized with deletion under the same owner lock. Deletion waits for the write; if it
		// already committed, revalidation stops this late render from recreating a cleaned prefix.
		await db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [live] = await tx
				.select({ id: schema.resume.id })
				.from(schema.resume)
				.where(and(eq(schema.resume.id, resumeId), eq(schema.resume.userId, userId), isLive(schema.resume)))
				.limit(1);
			if (!live) return;
			await storage.write({ key, data: bytes, contentType: "application/pdf" });
			const stale = (await storage.list(folder)).filter((name) => name !== key && name.startsWith(`${folder}/pdf-`));
			await Promise.all(stale.map((name) => storage.delete(name)));
		});
	} catch (error) {
		if ((error as { code?: string } | null)?.code === "NOT_FOUND") return bytes;
		console.warn("Failed to cache public resume PDF", error);
	}
	return bytes;
}
