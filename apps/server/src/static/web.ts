import type { Locale } from "@reactive-resume/utils/locale";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import { getFeatureFlags } from "@reactive-resume/api/features/flags";
import { getHomepageStatistics } from "@reactive-resume/api/features/statistics/cache";
import { getPublicAuthProviders } from "@reactive-resume/auth/providers";
import { env } from "@reactive-resume/env/server";
import { jsonLdScript, socialMetaTags } from "@reactive-resume/pdf/web-page-document";
import { templateSchema } from "@reactive-resume/schema/templates";
import { isAppSectionPath, isFeedbackPath, RESERVED_SEGMENTS } from "@reactive-resume/utils/app-paths";
import { defaultLocale, getLocaleAlternates, languageTag, localizedUrl } from "@reactive-resume/utils/locale";
import { escapeHtml } from "@reactive-resume/utils/string";
import { cacheAssets, IMMUTABLE } from "./asset-cache";
import { cachedBody } from "./cached-body";
import { getPageLocale } from "./locale";
import { CONTEXT7_ASK_URL } from "./seo";

function resolveWebDistPath() {
	const candidates = [
		// Source layout: apps/server/src/static/web.ts -> apps/web/dist
		fileURLToPath(new URL("../../../web/dist", import.meta.url)),
		// Bundled layout: apps/server/dist/index.mjs -> apps/web/dist
		fileURLToPath(new URL("../../web/dist", import.meta.url)),
	];
	const [fallback] = candidates;
	if (!fallback) throw new Error("Could not resolve web dist path");

	return candidates.find((candidate) => existsSync(candidate)) ?? fallback;
}

const staticRoot = resolveWebDistPath();
const indexHtmlPath = `${staticRoot}/index.html`;
// The marketing pages prerendered per locale by the web build (apps/web/vite.config.ts), as <page>/<locale>.html, kept
// beside dist/ so they're never served at an address of their own.
const prerenderRoot = `${staticRoot}-prerender`;
/**
 * Marketing pages the SPA owns that search engines should index.
 *
 * Without an entry here the fallback below returns 404 for the path in production — the dev Vite
 * server serves the shell for anything, so this failure only ever shows up once deployed.
 */
const indexableAppPaths = new Set(["/ats-checker", "/resume-templates"]);
const reservedPublicResumeSegments = new Set<string>(RESERVED_SEGMENTS);

function isAssetPath(pathname: string): boolean {
	return pathname.split("/").pop()?.includes(".") ?? false;
}

function getPathSegments(pathname: string) {
	return pathname.split("/").filter(Boolean);
}

export function isPublicResumePath(pathname: string): boolean {
	const segments = getPathSegments(pathname);
	const [firstSegment] = segments;

	return (
		segments.length === 2 &&
		firstSegment !== undefined &&
		!reservedPublicResumeSegments.has(firstSegment) &&
		!isFeedbackPath(pathname)
	);
}

// Single-segment addresses the app or the server answer themselves, so they can never be a username's page.
const reservedProfileSegments = new Set([...reservedPublicResumeSegments, "cards", "sitemaps", "index.html"]);

/** `/<username>`: an account's primary resume. */
export function isProfilePath(pathname: string): boolean {
	const segments = getPathSegments(pathname);
	const [segment] = segments;
	return segments.length === 1 && segment !== undefined && !reservedProfileSegments.has(segment);
}

/**
 * Scripts run only from the app's own files and the inline scripts of the page served, allowed by hash; `wasm-unsafe-eval`
 * lets the PDF engine (Forme, WebAssembly) start. Images and connections allow HTTPS resources. Configured mirrors
 * restrict CSS fonts to the app, data URLs and the mirror origin. Recordings, previews and workers use blob: URLs.
 * Cloudflare Web Analytics, when turned on for the zone, injects
 * its real-user metrics beacon from static.cloudflareinsights.com.
 */
export function contentSecurityPolicy(html = "") {
	const inlineScripts = html.matchAll(
		/<script(?![^>]*\bsrc=)(?![^>]*application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/g,
	);
	const hashes = [...inlineScripts].map(
		([, body]) =>
			`'sha256-${createHash("sha256")
				.update(body ?? "")
				.digest("base64")}'`,
	);
	return [
		"default-src 'self'",
		["script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com", ...hashes].join(" "),
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob: https:",
		`font-src 'self' data: ${env.FONT_MIRROR_URL ? new URL(env.FONT_MIRROR_URL).origin : "https:"}`,
		`connect-src 'self' data: blob: https:${env.FONT_MIRROR_URL ? ` ${new URL(env.FONT_MIRROR_URL).origin}` : ""}`,
		"media-src 'self' data: blob:",
		"worker-src 'self' blob:",
		"frame-src 'self' blob:",
		"frame-ancestors 'none'",
		"base-uri 'self'",
		// Print and template previews show a PDF from a blob: URL, which Chromium's viewer loads as a plugin.
		"object-src blob:",
	].join("; ");
}

export const BASE_SECURITY_HEADERS = {
	Link: `<${CONTEXT7_ASK_URL}>; rel="search"; type="text/plain"; title="Search rxresu.me"`,
	"X-Frame-Options": "DENY",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "strict-origin-when-cross-origin",
	"Content-Security-Policy": contentSecurityPolicy(),
};

/**
 * Preload links for the stylesheet and fonts a page's <head> loads. Cloudflare sends them ahead of the page as 103 Early
 * Hints, so they download while the origin is still answering.
 */
function preloadLinks(html: string) {
	const end = html.indexOf("</head>");
	const head = end === -1 ? html : html.slice(0, end);
	return [...head.matchAll(/<link\b[^>]*>/g)].flatMap(([tag]) => {
		const href = tag.match(/\bhref="(\/assets\/[^"]+)"/)?.[1];
		// The preload must share the tag's CORS mode, or the browser downloads the file twice.
		const cors = /\scrossorigin\b/.test(tag) ? "; crossorigin" : "";
		if (href && /\brel="stylesheet"/.test(tag)) return [`<${href}>; rel=preload; as=style${cors}`];
		if (href && /\brel="preload"/.test(tag) && /\bas="font"/.test(tag))
			return [`<${href}>; rel=preload; as=font${cors}`];
		return [];
	});
}

/**
 * An HTML page whose policy allows exactly the inline scripts of its template. Hashes come from the template before
 * any resume-derived markup goes in, so text that slipped past escaping could never allow itself.
 */
function prepareHtml(html: string, headers: Record<string, string>, template = html) {
	const verification = new URL(CONTEXT7_ASK_URL).searchParams.get("siteKey") ?? "";
	const flags = escapeHtml(JSON.stringify({ ...getFeatureFlags(), providers: getPublicAuthProviders() }));
	const body = html.replace(
		"</head>",
		() =>
			`<meta name="rr-flags" content="${flags}"><meta name="context7-site-verification" content="${verification}"></head>`,
	);
	return {
		body,
		headers: {
			...headers,
			Link: [headers.Link, ...preloadLinks(template)].filter(Boolean).join(", "),
			// Pages name the current build's assets, so a release purges this tag from Cloudflare's cache
			// (.github/workflows/docker-publish.yml).
			"Cache-Tag": "html",
			"Content-Security-Policy": contentSecurityPolicy(template),
		},
	};
}

const githubUrl = "https://github.com/reactive-resume/reactive-resume";
// The English copy, for a build without prerendered pages; a prerendered page carries its own locale's title and
// description, and the social cards reuse them.
const ROOT_TITLE = "Free resume builder with PDF &amp; Word downloads | Reactive Resume";
const ROOT_DESCRIPTION =
	"Free, open-source resume builder. Create, update, and share your resume, with PDF and Word downloads, no ads and no paywall.";
const ATS_CHECKER_TITLE = "Free ATS resume checker | Reactive Resume";
const ATS_CHECKER_DESCRIPTION =
	"Check whether software can read your resume PDF. Runs entirely in your browser, so your file is never uploaded.";
const TEMPLATES_TITLE = "Free resume templates with PDF examples | Reactive Resume";
const TEMPLATES_DESCRIPTION =
	"Browse free resume templates, compare one-column and two-column layouts, and download sample PDFs. Customize your resume and export to PDF or Word.";

type StructuredData = Record<string, unknown>;

/** Who makes Reactive Resume, referenced by id from every page's structured data. */
function organization(origin: string): StructuredData {
	return {
		"@type": "Organization",
		"@id": `${origin}/#organization`,
		name: "Reactive Resume",
		url: `${origin}/`,
		contactPoint: { "@type": "ContactPoint", contactType: "support", email: "amruth@rxresu.me" },
		logo: { "@type": "ImageObject", url: `${origin}/pwa-512x512.png`, width: 512, height: 512 },
		sameAs: [
			githubUrl,
			"https://www.linkedin.com/company/reactive-resume",
			"https://opencollective.com/reactive-resume",
			"https://www.reddit.com/r/reactiveresume",
			"https://discord.gg/aSyA5ZSxpb",
			"https://crowdin.com/project/reactive-resume",
		],
	};
}

const FEATURE_LIST = [
	"Resume editor with a live page preview",
	`${templateSchema.options.length} templates`,
	"PDF, Word (DOCX), Markdown and JSON export",
	"Import from PDF, LinkedIn and JSON Resume, or Word with an AI provider",
	"ATS readability checker",
	"Public or password-protected sharing links",
	"Cover letters and a job application tracker",
	"Optional AI assistant with your own API key",
	"Self-hosting with Docker",
];

/** The page's own words, as its prerendered HTML has them in the visitor's language, for the structured data. */
type PageText = { locale: Locale; title: string; description: string };

const decodeHtml = (value: string) =>
	value
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&#x27;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");

// "ATS Checker | Reactive Resume" → "ATS Checker": the page's name without the site's.
const pageName = (title: string) => decodeHtml(title).split(" | ")[0]?.trim() || decodeHtml(title);

function homepageStructuredData(origin: string, text: PageText): StructuredData {
	const rootUrl = `${origin}/`;
	return {
		"@context": "https://schema.org",
		"@graph": [
			organization(origin),
			{
				"@type": "WebSite",
				"@id": `${origin}/#website`,
				name: "Reactive Resume",
				url: rootUrl,
				publisher: { "@id": `${origin}/#organization` },
			},
			{
				"@type": ["SoftwareApplication", "WebApplication"],
				name: "Reactive Resume",
				url: rootUrl,
				description: decodeHtml(text.description),
				inLanguage: languageTag(text.locale),
				applicationCategory: "BusinessApplication",
				operatingSystem: "Web",
				isAccessibleForFree: true,
				offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
				license: `${githubUrl}/blob/main/LICENSE`,
				publisher: { "@id": `${origin}/#organization` },
				// The feature list is written in English; other languages leave it out rather than mix languages.
				...(text.locale === defaultLocale ? { featureList: FEATURE_LIST } : {}),
			},
		],
	};
}

function atsCheckerStructuredData(origin: string, text: PageText): StructuredData {
	return {
		"@context": "https://schema.org",
		"@graph": [
			organization(origin),
			{
				"@type": "WebApplication",
				name: pageName(text.title),
				url: `${origin}/ats-checker`,
				description: decodeHtml(text.description),
				inLanguage: languageTag(text.locale),
				applicationCategory: "BusinessApplication",
				operatingSystem: "Web",
				isAccessibleForFree: true,
				offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
				isPartOf: { "@type": "WebSite", "@id": `${origin}/#website`, name: "Reactive Resume", url: `${origin}/` },
				provider: { "@id": `${origin}/#organization` },
			},
		],
	};
}

type PageSeoOptions = {
	/** The page's plain address: the canonical for the default locale, and the base of its hreflang alternates. */
	canonicalUrl: string;
	locale: Locale;
	/** A `?locale=` request is canonical for its own language. */
	requested: boolean;
	/** Already HTML-escaped, as the page's own <title> and description are. */
	title: string;
	description: string;
	imageUrl: string;
	structuredData: StructuredData;
};

function createPageSeoMarkup(options: PageSeoOptions) {
	const pageUrl = options.requested ? localizedUrl(options.canonicalUrl, options.locale) : options.canonicalUrl;
	const alternates = getLocaleAlternates(options.canonicalUrl)
		.map(({ hreflang, href }) => `<link rel="alternate" hreflang="${hreflang}" href="${escapeHtml(href)}">`)
		.join("");

	const url = escapeHtml(pageUrl);

	return `
		<link rel="canonical" href="${url}">
		${alternates}
		<meta property="og:locale" content="${options.locale.replace("-", "_")}">
		${socialMetaTags({ type: "website", title: options.title, description: options.description, url, image: options.imageUrl })}
		${jsonLdScript(options.structuredData)}
	`;
}

/** The title and description a page was built with, still HTML-escaped. */
function readPageMeta(html: string, fallback: { title: string; description: string }) {
	return {
		title: html.match(/<title>([^<]*)<\/title>/)?.[1] ?? fallback.title,
		description: html.match(/<meta\s+name="description"\s+content="([^"]*)"/)?.[1] ?? fallback.description,
	};
}

const mediaFile = /\.(?:avif|gif|ico|jpe?g|mp3|png|svg|ttf|webp|woff2?)$/i;

const serveDist = env.CLOUDFLARE
	? undefined
	: serveStatic({
			root: staticRoot,
			// The Docker build writes Brotli and gzip copies beside the text files and WASM (tooling/docker/precompress.mjs).
			precompressed: true,
			onFound: (_path, context) => {
				// Vite fingerprints everything under /assets, so a file there never changes.
				if (context.req.path.startsWith("/assets/")) {
					context.header("Cache-Control", IMMUTABLE);
				} else {
					// Other files keep their names when their content changes, so a release purges them from Cloudflare's
					// cache by this tag. Browsers keep pictures, fonts and sounds for 30 days, the shortest lifetime Lighthouse
					// doesn't count as waste; one replaced under the same name reaches every visitor within that month.
					context.header("Cache-Tag", "public");
					if (mediaFile.test(context.req.path)) context.header("Cache-Control", "public, max-age=2592000");
				}
				// `/index.html` is the app shell too; it must not be frameable either.
				if (context.req.path.endsWith(".html"))
					for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) context.header(name, value);
			},
		});

export const serveWebDistStatic = serveDist && cacheAssets(serveDist);

function getFallbackResponseHeaders(pathname: string) {
	if (pathname === "/" || indexableAppPaths.has(pathname)) {
		return { "Content-Type": "text/html; charset=UTF-8", ...BASE_SECURITY_HEADERS };
	}
	// A feedback link's page is private to whoever holds the link: never indexed, never sent on as a referrer.
	if (isFeedbackPath(pathname)) {
		return {
			"Content-Type": "text/html; charset=UTF-8",
			"X-Robots-Tag": "noindex, nofollow",
			...BASE_SECURITY_HEADERS,
			"Referrer-Policy": "no-referrer",
		};
	}
	if (isAppSectionPath(pathname)) {
		return {
			"Content-Type": "text/html; charset=UTF-8",
			"X-Robots-Tag": "noindex, follow",
			...BASE_SECURITY_HEADERS,
		};
	}

	return null;
}

/** Swaps the page's <title> and description. Function replacers keep `$&`, `$'` etc. in user text literal. */
const withMeta = (html: string, meta: { title: string; description: string }) =>
	html
		.replace(/<title>[^<]*<\/title>/, () => `<title>${meta.title}</title>`)
		.replace(/<meta\s+name="description"[^>]*>/, () => `<meta name="description" content="${meta.description}">`);

/** The indexable pages the web build prerenders, by path. */
const prerenderedPages: Record<
	string,
	{
		name: string;
		meta: { title: string; description: string };
		image: string;
		structuredData: (origin: string, text: PageText) => StructuredData;
	}
> = {
	"/": {
		name: "home",
		meta: { title: ROOT_TITLE, description: ROOT_DESCRIPTION },
		image: "/opengraph/banner.jpg",
		structuredData: homepageStructuredData,
	},
	"/ats-checker": {
		name: "ats-checker",
		meta: { title: ATS_CHECKER_TITLE, description: ATS_CHECKER_DESCRIPTION },
		image: "/opengraph/ats-checker.png",
		structuredData: atsCheckerStructuredData,
	},
	"/resume-templates": {
		name: "resume-templates",
		meta: { title: TEMPLATES_TITLE, description: TEMPLATES_DESCRIPTION },
		image: "/opengraph/banner.jpg",
		structuredData: (origin, text) => ({
			"@context": "https://schema.org",
			"@type": "CollectionPage",
			name: pageName(text.title),
			url: `${origin}/resume-templates`,
			description: decodeHtml(text.description),
			inLanguage: languageTag(text.locale),
			mainEntity: {
				"@type": "ItemList",
				itemListElement: templateSchema.options.map((template, index) => ({
					"@type": "ListItem",
					position: index + 1,
					name: template.charAt(0).toUpperCase() + template.slice(1),
					url: `${origin}/resume-templates#${template}`,
				})),
			},
		}),
	},
};

export type ReadWebFile = (path: string) => Promise<string>;

// Only immutable build output goes here. Keep a small working set of locale variants and the
// two shell policies. Never store request URLs, account state or public resume pages.
type CachedPage = { respond: ReturnType<typeof cachedBody>; headers: HeadersInit };
export type WebPageCache = Map<string, CachedPage | Promise<CachedPage>>;
const MAX_PAGES = 8;

function getPage(
	cache: WebPageCache,
	key: string,
	prepare: () => Promise<ReturnType<typeof prepareHtml> & { cacheable: boolean }>,
) {
	const hit = cache.get(key);
	if (hit) {
		cache.delete(key);
		cache.set(key, hit);
		return hit;
	}

	// A cold burst shares one file read and one pass over the HTML. Keep the response factory,
	// never a failed read, the fallback language, or the promise and its originating request.
	const pending: Promise<CachedPage> = prepare()
		.then(({ body, headers, cacheable }) => {
			const page = { headers, respond: cachedBody(body) };
			if (cacheable && cache.get(key) === pending) cache.set(key, page);
			return page;
		})
		.finally(() => {
			if (cache.get(key) === pending) cache.delete(key);
		});
	cache.set(key, pending);
	if (cache.size > MAX_PAGES) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	return pending;
}

export async function handleWebApp(
	request: Request,
	readFile: ReadWebFile = (path) => fs.readFile(path, "utf-8"),
	cache?: WebPageCache,
) {
	const requestUrl = new URL(request.url);
	const requestedPath = requestUrl.pathname;
	const pathname = requestedPath === "/index.html" ? "/" : requestedPath;

	if (!isAppSectionPath(pathname) && isAssetPath(pathname)) {
		return new Response("Not Found", { status: 404 });
	}

	// The footer's "Templates" and old links: the gallery lives at /resume-templates. Old per-template previews stay gone.
	if (pathname === "/templates" || pathname === "/templates/")
		return new Response(null, { status: 301, headers: { Location: `/resume-templates${requestUrl.search}` } });

	const headers = getFallbackResponseHeaders(pathname);
	if (!headers)
		return new Response("Not Found", {
			status: 404,
			headers: { "Content-Type": "text/plain; charset=UTF-8", "X-Robots-Tag": "noindex, nofollow" },
		});

	// Hono drops HEAD bodies itself; returning early skips reading the shell and a public resume's DB lookup.
	if (request.method === "HEAD") return new Response(null, { status: 200, headers });

	const prerendered = prerenderedPages[pathname];
	const { locale, requested } = (prerendered && getPageLocale(request)) ?? { locale: defaultLocale, requested: false };
	// Only the home page copies additional search parameters into its language links. Those copies
	// belong to that request alone. A locale-only search already matches the links in the file.
	const rewriteLinks = pathname === "/" && [...requestUrl.searchParams.keys()].some((key) => key !== "locale");
	const statistics = pathname === "/" ? getHomepageStatistics() : undefined;
	const key = prerendered
		? `${prerendered.name}:${locale}:${requested}:${statistics?.cachedAt ?? ""}`
		: isFeedbackPath(pathname)
			? "feedback"
			: "app";
	const prepare = async () => {
		let prepared: ReturnType<typeof prepareHtml>;
		let cacheable = !rewriteLinks;
		if (prerendered) {
			const origin = new URL(env.APP_URL).origin;
			// Without a prerendered page (a build that skipped it), the app shell titled for the page renders it in the browser.
			let textLocale: Locale = locale;
			const page = await readFile(`${prerenderRoot}/${prerendered.name}/${locale}.html`).catch(async () => {
				// The shell's title and description are English: the structured data says so too.
				textLocale = defaultLocale;
				cacheable = false;
				return withMeta(await readFile(indexHtmlPath), prerendered.meta);
			});
			const meta = readPageMeta(page, prerendered.meta);
			const markup = createPageSeoMarkup({
				canonicalUrl: new URL(pathname, env.APP_URL).toString(),
				locale,
				requested,
				...meta,
				imageUrl: `${origin}${prerendered.image}`,
				structuredData: prerendered.structuredData(origin, { locale: textLocale, ...meta }),
			});
			const numbers = statistics
				? `<meta name="rr-statistics" content="${escapeHtml(JSON.stringify(statistics))}">`
				: "";
			const body = rewriteLinks
				? page.replace(/href="\/\?locale=([^"#&]+)#languages"/g, (_match, language: string) => {
						const search = new URLSearchParams(requestUrl.search);
						search.set("locale", language);
						return `href="/?${escapeHtml(search.toString())}#languages"`;
					})
				: page;

			// The saved locale changes what this address shows, so caches have to key on the cookie.
			prepared = prepareHtml(
				body.replace("</head>", () => `${markup}${numbers}</head>`),
				{ ...headers, Vary: "Cookie" },
				page,
			);
		} else {
			prepared = prepareHtml(await readFile(indexHtmlPath), headers);
		}
		return { ...prepared, cacheable };
	};

	if (!cache || rewriteLinks) {
		const prepared = await prepare();
		return new Response(prepared.body, { headers: prepared.headers });
	}
	const page = await getPage(cache, key, prepare);
	return page.respond(request, new Headers(page.headers));
}
