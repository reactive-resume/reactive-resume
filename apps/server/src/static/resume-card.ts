import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { getPublicResumeCardData } from "@reactive-resume/api/features/resume/social-meta";
import { env } from "@reactive-resume/env/server";
import { CARD_WIDTH, resumeCardSvg } from "@reactive-resume/pdf/web-page-card";
import { publicResumePath } from "@reactive-resume/resume/sharing";
import { matchesIfNoneMatch } from "@reactive-resume/utils/http";
import { createRenderCache } from "./render-cache";

let ready = false;
let initializing: Promise<void> | undefined;

// Workers receive a precompiled module. Node reads the file beside the bundle or, in development, the package.
// Instantiate only for a visible card. Drop the initiating request's context on success and retry transient failures.
function initialize(module?: WebAssembly.Module) {
	if (ready) return;
	return (initializing ??= Promise.resolve(
		module ??
			readFile(new URL("./wasm/resvg.wasm", import.meta.url)).catch(() =>
				readFile(fileURLToPath(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm"))),
			),
	)
		.then((source) => initWasm(source))
		.then(() => {
			ready = true;
		})
		.finally(() => {
			initializing = undefined;
		}));
}

// Recent cards by what they draw; crawlers fetch a card once per share, so a small cache covers bursts.
// ponytail: keyed on the picture's address; a new picture at the same address shows after eviction.
const cache = createRenderCache<{ png: Uint8Array; complete: boolean }>({
	entries: 200,
	bytes: (env.CLOUDFLARE ? 2 : 8) * 1024 * 1024,
	sharePending: !env.CLOUDFLARE,
	size: ({ png, complete }) => (complete ? png.byteLength : undefined),
});

/** Where people can open the page, as it's shared: its custom domain, or its path on the alias domain when there is one. */
function readableAddress(username: string, slug: string, card: { isPrimary: boolean; customDomain: string | null }) {
	if (card.customDomain) return card.customDomain;
	return `${new URL(env.APP_ALIAS_URL ?? env.APP_URL).host}${publicResumePath({ username, slug, isPrimary: card.isPrimary })}`;
}

const banner = () => Response.redirect(new URL("/opengraph/banner.jpg", env.APP_URL), 302);

/**
 * `GET /cards/<username>/<slug>.png`: the web page's link preview, drawn in the resume's fonts and colour.
 * Resumes that aren't public or need a password get the generic banner, so a card never shows what a visitor can't.
 */
export async function handleResumeCard(
	request: Request,
	username: string,
	slug: string,
	module?: WebAssembly.Module,
): Promise<Response> {
	const card = await getPublicResumeCardData({ username, slug }).catch(() => null);
	if (!card) return banner();
	const { data } = card;

	const text = {
		name: data.basics.name || username,
		headline: data.basics.headline,
		address: readableAddress(username, slug, card),
		color: data.metadata.design.colors.primary,
	};
	// Everything the drawing depends on, so a repeat skips the fonts and the picture's fetch.
	const picture = data.picture.hidden ? "" : data.picture.url;
	const inputs = [text, data.metadata.typography, data.metadata.page.locale, picture];
	const key = createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
	const headers = {
		"Cache-Control": card.isReleasedUsername ? "no-store" : "public, max-age=3600",
		ETag: `"${key.slice(0, 32)}"`,
	};
	if (matchesIfNoneMatch(request.headers.get("if-none-match"), headers.ETag))
		return new Response(null, { status: 304, headers });

	try {
		const { png, complete } = await cache(key, async () => {
			// Loaded with the first card: other requests need neither its fonts nor its picture reader.
			const { loadResumeCardAssets } = await import("@reactive-resume/pdf/web-page-card-assets");
			const assets = await loadResumeCardAssets(data, env.APP_URL, text);
			const svg = resumeCardSvg({
				...text,
				headingFamily: assets.headingFamily,
				bodyFamily: assets.bodyFamily,
				picture: assets.picture,
			});
			await initialize(module);
			const resvg = new Resvg(svg, {
				fitTo: { mode: "width", value: CARD_WIDTH },
				font: { fontBuffers: assets.fonts, defaultFontFamily: assets.bodyFamily, loadSystemFonts: false },
			});
			// Both objects own WebAssembly allocations. Waiting for JS finalizers lets the
			// engine's linear memory grow by a full RGBA image per card in a burst.
			try {
				const image = resvg.render();
				try {
					// Retry a missing picture next time, even if this fallback card was sent.
					return { png: image.asPng(), complete: !picture || !!assets.picture };
				} finally {
					image.free();
				}
			} finally {
				resvg.free();
			}
		});
		// A transient image failure must not give the incomplete PNG the final card's validator.
		const policy = complete ? headers : { "Cache-Control": "no-store" };
		return new Response(png as Uint8Array<ArrayBuffer>, { headers: { ...policy, "Content-Type": "image/png" } });
	} catch (error) {
		console.error("Resume card rendering failed", error);
		return banner();
	}
}
