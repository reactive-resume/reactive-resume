import type { PageImage, PageOutput } from "../../modules/pdf-pages";
import type { CoverLetterContent } from "@reactive-resume/schema/cover-letter/data";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { fetch as expoFetch } from "expo/fetch";
import { Image, Platform } from "react-native";
import { pdfPages } from "../../modules/pdf-pages";
import { rest } from "@/api/client";
import { getAccountScope, getServer } from "@/auth/session";
import { dataClient as client } from "@/data/client";
import { isFake } from "@/data/fixtures";
import { assetFile } from "@/dev/storyboard/asset-file";

export type RenderedPage = PageImage;
export type PageRenderRequest = {
	kind: "resume" | "letter";
	id: string;
	revision: string | number;
	/** Default "all" for continuous readers. Other consumers only pay for the images they show. */
	output?: PageOutput;
	/** Zero-based requested page for "page". A shorter replacement PDF clamps it to the last page. */
	page?: number;
	/** Resume data to render, an unsaved draft included; the saved resume when omitted. */
	data?: ResumeData;
	/** Letter content to render, an unsaved draft included; the saved letter when omitted. */
	letter?: CoverLetterContent;
	fixture?: keyof typeof fixtureImages;
	/** Public resume data is already redacted by getBySlug; renders without an account. */
	public?: boolean;
	/** A shared resume's address: signed out, the public PDF route renders it. */
	publicPath?: { username: string; slug: string };
	/** Historical previews cannot fall back to another version. */
	snapshot?: boolean;
};
export type PageRenderResult = {
	pdfFile: string;
	pages: RenderedPage[];
	pageCount: number;
	revision: string | number;
	stale: boolean;
};
export interface PageRenderer {
	render(request: PageRenderRequest): Promise<PageRenderResult>;
}
let androidPrints: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
	const run = androidPrints.then(task, task);
	androidPrints = run;
	return run;
}
/** A print or request that never answers fails after `ms` instead of holding the queue (and the page) forever. */
function within<T>(task: (signal: AbortSignal) => Promise<T>, ms: number): () => Promise<T> {
	return () => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const controller = new AbortController();
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				controller.abort();
				reject(failed());
			}, ms);
		});
		return Promise.race([task(controller.signal), timeout]).finally(() => clearTimeout(timer));
	};
}

const fixtureImages = {
	"page-resume-B1": require("../../assets/fixtures/page-resume-B1.png"),
	"page-resume-B6": require("../../assets/fixtures/page-resume-B6.png"),
	"page-resume-full": require("../../assets/fixtures/page-resume-full.png"),
	"page-public-full": require("../../assets/fixtures/page-public-full.png"),
	"thumb-letter-L2": require("../../assets/fixtures/thumb-letter-L2.png"),
	"thumb-resume-B11": require("../../assets/fixtures/thumb-resume-B11.png"),
	"thumb-template-onyx": require("../../assets/fixtures/thumb-template-onyx.png"),
};
const failed = () => new Error("Couldn't render the document. Try again.");
const hash = (value: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, value);
const rootFor = async (scope: string) => new Directory(Paths.cache, "page-render-v2", await hash(scope));
const flights = new Map<string, { output: string; task: Promise<PageRenderResult> }>();
let generation = 0;

export async function clearRenderCache(scope: string) {
	generation++;
	flights.clear();
	const directory = await rootFor(scope);
	if (directory.exists) directory.delete();
}

type Manifest = Omit<PageRenderResult, "stale"> & { started: number; thumbnail?: PageImage };
let lastStart = 0;

async function cached(file: File): Promise<Manifest | undefined> {
	if (!file.exists) return;
	try {
		const entry: Manifest = JSON.parse(await file.text());
		if (entry.pageCount > 0 && Array.isArray(entry.pages) && new File(entry.pdfFile).exists) return entry;
	} catch {
		// Missing or partial manifests can be rebuilt.
	}
}

// Only look for a fallback on failure. The timestamp belongs to the request, so an old render
// finishing late cannot take the place of a newer draft. Pruning a revision removes its index too.
async function lastPreview(root: Directory, documentKey: string, exclude: string) {
	if (!root.exists) return;
	const candidates = root
		.list()
		.filter(
			(item): item is Directory =>
				item instanceof Directory && item.name.startsWith(`${documentKey}-`) && item.name !== exclude,
		);
	const entries = await Promise.all(candidates.map((dir) => cached(new File(dir, "render.json"))));
	return entries.reduce<Manifest | undefined>(
		(latest, entry) => (entry && (!latest || entry.started > latest.started) ? entry : latest),
		undefined,
	);
}

function selectPages(entry: Manifest, output: PageOutput, index: number) {
	if (output === "pdf") return [];
	if (output === "all")
		return entry.pages.length === entry.pageCount && entry.pages.every((page) => new File(page.uri).exists)
			? entry.pages
			: undefined;
	// A viewport thumbnail stays small even when a full page has been opened in the meantime.
	if (output === "thumbnail" && entry.thumbnail && new File(entry.thumbnail.uri).exists) return [entry.thumbnail];
	const target = output === "thumbnail" ? 0 : Math.min(index, entry.pageCount - 1);
	const page = entry.pages.find((item) => item.index === target);
	if (page && new File(page.uri).exists) return [page];
}

// Let mounted pages, active exports and in-flight work finish. Sweep at idle, never on a cache hit or while typing.
const scheduled = new Set<string>();
const MAX_REVISIONS = 24;
const GRACE_MS = 5 * 60_000;
function scheduleTrim(root: Directory) {
	if (!globalThis.requestIdleCallback || scheduled.has(root.uri)) return;
	scheduled.add(root.uri);
	requestIdleCallback(() => {
		scheduled.delete(root.uri);
		try {
			const entries = root.list();
			const directories = entries.filter((entry): entry is Directory => entry instanceof Directory);
			if (directories.length <= MAX_REVISIONS) return;
			const cutoff = Date.now() - GRACE_MS;
			const oldest = directories
				.map((dir) => ({ dir, at: new File(dir, "render.json").modificationTime ?? 0 }))
				.sort((a, b) => b.at - a.at)
				.slice(MAX_REVISIONS);
			for (const { dir, at } of oldest) {
				if (at < cutoff && !flights.has(dir.name)) dir.delete();
			}
		} catch {
			// Cache files can be evicted by the OS or cleared at sign-out.
		}
	});
}

const savedRevision = (updatedAt: Date, revision: string | number) =>
	String(updatedAt.getTime()) === String(revision) || updatedAt.toISOString() === revision;
const bytesOf = async (response: Response) => {
	if (!response.ok) throw failed();
	return new Uint8Array(await response.arrayBuffer());
};
/** A server from before preview renders answers 404/405; a body over its limit (an embedded picture) 413. */
const unsupported = (response: Response) => [404, 405, 413].includes(response.status);

/** The server renders every PDF: the draft when the server can, otherwise the saved document. */
async function serverPdf(request: PageRenderRequest, scope: string, signal: AbortSignal): Promise<Uint8Array> {
	const post = (path: `/${string}`, body: unknown) =>
		rest(
			path,
			{ method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
			scope,
		);
	if (request.public && request.publicPath && !getAccountScope()) {
		const { username, slug } = request.publicPath;
		const path = `/api/resumes/${encodeURIComponent(username)}/${encodeURIComponent(slug)}/pdf`;
		return bytesOf((await expoFetch(`${getServer()}${path}`, { signal })) as unknown as Response);
	}
	if (request.kind === "resume") {
		let data = request.data;
		if (!data) {
			const document = await client.resume.getById({ id: request.id }, { signal, context: { scope } });
			if (!savedRevision(document.updatedAt, request.revision)) throw new Error("Document revision changed.");
			data = document.data;
		}
		const response = await post("/resumes/pdf-renders", { data });
		// Public and historical data has no saved stand-in.
		if (!unsupported(response) || request.public || request.snapshot) return bytesOf(response);
		return bytesOf(await rest(`/resumes/${encodeURIComponent(request.id)}/pdf`, { signal }, scope));
	}
	const saved = request.letter
		? undefined
		: await client.coverLetters.getById({ id: request.id }, { signal, context: { scope } });
	if (saved && saved.revision !== request.revision && !String(request.revision).startsWith(`${saved.revision}:`))
		throw new Error("Document revision changed.");
	const letter = request.letter ?? saved;
	if (!letter) throw new Error("Document not found.");
	const { letterExportWords, letterExportQuery } = await import("./letter-words");
	const words = await letterExportWords(letter.style.metadata.page.locale);
	const response = await post("/cover-letters/pdf-renders", { letter: letterContent(letter), words });
	if (!unsupported(response) || request.snapshot) return bytesOf(response);
	const query = letterExportQuery(words);
	return bytesOf(
		await rest(`/cover-letters/${encodeURIComponent(request.id)}/exports/pdf?${query}`, { signal }, scope),
	);
}
/** Only the fields the render endpoint takes; a saved letter also carries ids, links and dates. */
const letterContent = (letter: CoverLetterContent): CoverLetterContent => ({
	name: letter.name,
	recipient: letter.recipient,
	content: letter.content,
	greeting: letter.greeting,
	signOff: letter.signOff,
	style: letter.style,
	layout: letter.layout,
	recipientName: letter.recipientName,
	recipientCompany: letter.recipientCompany,
	letterDate: letter.letterDate,
});
async function fixturePages(request: PageRenderRequest, pdf: File): Promise<RenderedPage[]> {
	const source = fixtureImages[request.fixture ?? (request.kind === "letter" ? "thumb-letter-L2" : "page-resume-full")];
	const uri = await assetFile(source);
	const size = Image.resolveAssetSource(source);
	if (!size?.width || !size.height) throw new Error("Fixture image size unavailable.");
	const { printToFileAsync } = await import("expo-print");
	const src = `data:image/png;base64,${await new File(uri).base64()}`;
	const { width, height } = size;
	const print = () =>
		printToFileAsync({
			html: `<html><head><style>@page{margin:0}html,body{margin:0;padding:0}img{display:block;width:100%}</style></head><body><img src="${src}" /></body></html>`,
			width,
			height,
			margins: { left: 0, right: 0, top: 0, bottom: 0 },
		});
	// Android's print WebView sometimes never answers, most often when several prints start at once (a builder
	// screen renders four fixtures together), which left the storyboard waiting forever: print one at a time
	// there, and give up on a print that hangs.
	// ponytail: one retry; a second hang surfaces as the render's error state.
	const output = await (Platform.OS === "android"
		? oneAtATime(within(print, 15_000)).catch(() => oneAtATime(within(print, 15_000)))
		: print());
	await new File(output.uri).copy(pdf);
	return [{ index: 0, uri, width, height }];
}

/** Keep one PDF per revision. Thumbnail, page and export requests can reuse it in any order. */
async function materialize(entry: Manifest, output: PageOutput, index: number, check: () => void) {
	const hit = entry.pageCount > 0 ? selectPages(entry, output, index) : undefined;
	if (hit) return hit;
	const { pageCount, pages } = await pdfPages.render(entry.pdfFile, output, index);
	check();
	entry.pageCount = pageCount;
	if (output === "thumbnail" && pages[0]) entry.thumbnail = pages[0];
	else if (output === "page" && pages[0]) {
		const byIndex = new Map(entry.pages.map((page) => [page.index, page]));
		byIndex.set(pages[0].index, pages[0]);
		entry.pages = [...byIndex.values()].sort((a, b) => a.index - b.index);
	} else entry.pages = pages;
	return pages;
}

export const pageRenderer: PageRenderer = {
	async render(request) {
		const fake = isFake();
		const account = getAccountScope();
		const server = getServer();
		const epoch = generation;
		const started = (lastStart = Math.max(Date.now(), lastStart + 1));
		if (request.public && (!request.data || request.kind !== "resume"))
			throw new Error("Public rendering requires public resume data.");
		const scope = fake ? "storyboard" : (account ?? (request.public ? JSON.stringify([server, "public"]) : null));
		if (!scope) throw new Error("Sign in again.");
		const check = () => {
			if (epoch !== generation || fake !== isFake() || getAccountScope() !== account || getServer() !== server)
				throw new Error("The account changed. Try again.");
		};
		const output = request.output ?? "all";
		const index = output === "page" ? Math.max(0, Math.trunc(request.page ?? 0)) : 0;
		const identity = [
			request.kind,
			request.id,
			request.public ? (request.publicPath ?? true) : false,
			!!request.snapshot,
		];
		const [root, documentKey, digest] = await Promise.all([
			rootFor(scope),
			// Never reuse an earlier public view after redaction changes.
			hash(JSON.stringify(request.public ? [...identity, request.data] : identity)),
			hash(
				JSON.stringify([
					scope,
					"embedded-fonts-v2",
					...identity,
					request.revision,
					fake ? request.fixture : null,
					request.data,
					request.letter && letterContent(request.letter),
				]),
			),
		]);
		check();
		const key = `${documentKey}-${digest}`;
		const directory = new Directory(root, key);
		const manifest = new File(directory, "render.json");
		const render = async (): Promise<PageRenderResult> => {
			const hit = await cached(manifest);
			check();
			let entry = hit;
			try {
				if (!entry) {
					const pdf = new File(directory, "document.pdf");
					if (fake) {
						directory.create({ intermediates: true, idempotent: true });
						const pages = await fixturePages(request, pdf);
						entry = { started, pdfFile: pdf.uri, pages, pageCount: pages.length, revision: request.revision };
					} else {
						const bytes = await within((signal) => serverPdf(request, scope, signal), 60_000)();
						check();
						directory.create({ intermediates: true, idempotent: true });
						await pdf.write(bytes);
						entry = { started, pdfFile: pdf.uri, pages: [], pageCount: 0, revision: request.revision };
					}
				}
				check();
				const ready = hit && selectPages(hit, output, index);
				const pages = ready ?? (await materialize(entry, output, index, check));
				check();
				if (!ready) {
					await manifest.write(JSON.stringify(entry));
					check();
					if (!hit) scheduleTrim(root);
				}
				return { pdfFile: entry.pdfFile, pageCount: entry.pageCount, pages, revision: entry.revision, stale: false };
			} catch (error) {
				check();
				if (!hit && directory.exists) directory.delete();
				// Only visual previews can fall back. Never export, check, fit or restore an older revision.
				if (request.snapshot || output === "pdf") throw error;
				const previous = await lastPreview(root, documentKey, key);
				check();
				if (!previous || previous.pdfFile === entry?.pdfFile) throw error;
				const pages = await materialize(previous, output, index, check);
				check();
				return {
					pdfFile: previous.pdfFile,
					pageCount: previous.pageCount,
					pages,
					revision: previous.revision,
					stale: true,
				};
			}
		};

		const selection = `${output}:${index}`;
		const pending = flights.get(key);
		if (pending?.output === selection) return pending.task;
		// Serialize upgrades of one revision so a simultaneous download and preview share the PDF and manifest.
		const task = pending ? pending.task.then(render, render) : render();
		flights.set(key, { output: selection, task });
		try {
			return await task;
		} finally {
			if (flights.get(key)?.task === task) flights.delete(key);
		}
	},
};
