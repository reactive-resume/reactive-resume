import type { PublicResumeDownloadInput } from "./public-download";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as schema from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { getDefaultFileName } from "@reactive-resume/utils/file";
import { matchesIfNoneMatch } from "@reactive-resume/utils/http";
import { isLive } from "../documents/live";
import { lockUser } from "../documents/ownership";
import { renderPdf } from "../documents/pdf";
import { publicResumeData } from "./access-policy";
import { authorizePublicResumeDownload } from "./public-download";
import { publicRenderRateLimiter } from "./public-render-rate-limit";

export type CreatePublicResumePdfInput = PublicResumeDownloadInput;

// A cached file is re-rendered after a day, so template, font and engine fixes reach it without an edit.
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
// Version the rendered bytes and ETag together when a PDF fix must replace cached exports.
const PDF_CACHE_VERSION = "2";
// Files are immutable. Each response reads its own stream of the same verified public version.
const loading = new Map<string, { trustedClient: string; file: Promise<File> }>();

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
	// Reserve the lookup before awaiting storage or a rate limit. Otherwise every visitor in a
	// cold burst can pay for and start a separate render while the first check is still pending.
	const { trustedClient } = input;
	for (;;) {
		let pending = loading.get(key);
		if (!pending) {
			const file = readOrRender({
				data,
				filename,
				folder,
				key,
				resumeId: resume.id,
				userId: resume.userId,
				trustedClient,
			}).finally(() => loading.delete(key));
			pending = { trustedClient, file };
			loading.set(key, pending);
		}
		try {
			return { body: await pending.file, filename, etag };
		} catch (error) {
			// A different visitor's exhausted quota says nothing about this one's budget.
			if (
				pending.trustedClient === trustedClient ||
				!(error instanceof ORPCError && error.code === "RATE_LIMIT_EXCEEDED")
			)
				throw error;
		}
	}
}

type PublicFileInput = {
	data: ResumeData;
	filename: string;
	folder: string;
	key: string;
	resumeId: string;
	userId: string;
	trustedClient: string;
};

async function readOrRender({
	data,
	filename,
	folder,
	key,
	resumeId,
	userId,
	trustedClient,
}: PublicFileInput): Promise<File> {
	// The cache is best effort. Without storage a visitor can still request the file.
	const storage = await import("../storage")
		.then(({ getStorageService }) => getStorageService())
		.catch(() => undefined);
	const cached = await storage?.read(key).catch(() => null);
	if (cached && (!cached.lastModified || Date.now() - cached.lastModified.getTime() < CACHE_TTL_MS))
		return new File([cached.data as Uint8Array<ArrayBuffer>], filename, { type: "application/pdf" });

	await publicRenderRateLimiter.consume({ trustedClient, resumeId });
	const file = await renderPdf({ data, filename, uploadOrigin: env.APP_URL });
	if (!storage) return file;
	const bytes = new Uint8Array(await file.arrayBuffer());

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
		if ((error as { code?: string } | null)?.code === "NOT_FOUND") return file;
		console.warn("Failed to cache public resume PDF", error);
	}
	return file;
}
