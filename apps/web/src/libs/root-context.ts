import type { AuthSession } from "@reactive-resume/auth/types";
import type { QueryClient } from "@tanstack/react-query";
import { setAccountScope } from "./auth/account-scope";
import { getSession } from "./auth/session";
import { configureFontMirror } from "./font-source";
import { getLocale, hasLocalePreference, loadLocale, preloadLocale } from "./locale";
import { client, orpc } from "./orpc/client";
import { getTheme } from "./theme";

export const sessionQueryKey = ["auth", "session"] as const;

// Explicit interface choices update account emails; unconfigured browsers restore the account language instead.
// A different account, session or interface language needs its own check.
let accountLocaleCheck: { userId: string; sessionId: string; locale: string } | null = null;
const flagsQueryKey = ["flags"] as const;

// Only the first load may use the deployment's public HTML snapshot. Subsequent refreshes always use the API.
export function seedRootFlags(queryClient: QueryClient, content: string | undefined) {
	if (!content) return;
	try {
		const snapshot: unknown = JSON.parse(content);
		if (!snapshot || typeof snapshot !== "object") return;
		const { providers, ...flags } = snapshot as Record<string, unknown>;
		if (
			!["disableSignups", "disableEmailAuth", "allowGuestLogin", "smtpEnabled"].every(
				(key) => typeof Reflect.get(flags, key) === "boolean",
			)
		)
			return;
		queryClient.setQueryData(flagsQueryKey, flags);
		if (
			providers &&
			typeof providers === "object" &&
			Object.hasOwn(providers, "credential") &&
			Object.hasOwn(providers, "passkey") &&
			Object.values(providers).every((value) => typeof value === "string")
		)
			queryClient.setQueryData(orpc.auth.providers.list.queryKey(), providers);
	} catch {
		// Development, older deployments and malformed snapshots fall back to flags.get.
	}
}

// Each root load is numbered. A load that finishes after a newer one must not certify its older session: a hover
// preload started as the previous account cannot relabel the live page after the browser moved on.
let rootLoadSequence = 0;

// Redirecting to sign-in is part of the same visit. Reuse only a fresh negative
// result, only for the immediately following login load, and honor invalidation.
const loginRedirect = new WeakMap<QueryClient, number>();

type RootLoadOptions = {
	publicPage?: boolean;
	redirectsSignedOut?: boolean;
	loginPage?: boolean;
	/** Only a committed route (not a hover preload) may certify the account this tab renders for. */
	commit?: boolean;
	onAuthenticated?: (locale: string) => void;
};

// Root beforeLoad runs on every navigation and every hover preload, so the network reads come from the query cache.
// A signed-in session is reused for a minute; a signed-out one is re-checked on committed navigations, so signing in elsewhere shows up
// on the next navigation. Anything that signs in, signs out or edits the profile invalidates `sessionQueryKey` before
// calling `router.invalidate()`. Flags come from server env and only change on a restart.
export async function loadRootContext(queryClient: QueryClient, options: RootLoadOptions = {}) {
	const load = options.commit === false ? rootLoadSequence : ++rootLoadSequence;
	const followsRedirect = options.loginPage && loginRedirect.get(queryClient) === load;
	const theme = getTheme();
	const explicitLocale = hasLocalePreference() ? getLocale() : undefined;

	const sessionPromise = queryClient
		.query({
			queryKey: sessionQueryKey,
			queryFn: getSession,
			staleTime: (query) => (query.state.data || options.commit === false ? 60_000 : followsRedirect ? 5_000 : 0),
		})
		.catch((error: unknown) => {
			const cached = queryClient.getQueryData<AuthSession | null>(sessionQueryKey);
			if (cached) {
				console.warn("[session] Failed to refresh session, retaining cached session:", error);
				return cached;
			}
			throw error;
		});

	if (explicitLocale) preloadLocale(explicitLocale, options.publicPage ?? false);
	const [session, flags] = await Promise.all([
		sessionPromise,
		queryClient.query({ queryKey: flagsQueryKey, queryFn: () => client.flags.get(), staleTime: 5 * 60_000 }),
	]);
	const locale = explicitLocale ?? getLocale(session?.user.isAnonymous ? undefined : session?.user.locale);
	// Queue the language catalog before the route's module preloads. All data loaders wait for the
	// catalog, and on a constrained connection it could otherwise queue behind the entire editor.
	// Protected routes with no session go straight to login. An explicit locale
	// has already started loading, so use that same catalog in that case.
	const publicPage = !!options.publicPage || (!explicitLocale && !session && !!options.redirectsSignedOut);
	const localeReady = loadLocale(
		locale,
		() => {
			const current = queryClient.getQueryData<AuthSession | null>(sessionQueryKey);
			return (
				load === rootLoadSequence &&
				options.commit !== false &&
				current?.user.id === session?.user.id &&
				current?.session.id === session?.session.id
			);
		},
		publicPage,
	);
	if (session && load === rootLoadSequence && options.commit !== false) options.onAuthenticated?.(locale);
	await localeReady;
	// A preload only prepares a future navigation; a stale completion has already been overtaken. Neither may adopt
	// an account scope, because the page on screen still belongs to the session it was rendered for.
	const current = queryClient.getQueryData<AuthSession | null>(sessionQueryKey);
	const committed = load === rootLoadSequence && options.commit !== false;
	if (committed) configureFontMirror(flags.fontMirrorUrl);
	if (committed) setAccountScope(session?.user.id ?? null);
	if (committed && !session) {
		accountLocaleCheck = null;
		if (options.redirectsSignedOut) loginRedirect.set(queryClient, load + 1);
	}
	if (
		committed &&
		session &&
		hasLocalePreference() &&
		!session.user.isAnonymous &&
		current?.user.id === session.user.id &&
		current.session.id === session.session.id &&
		(accountLocaleCheck?.userId !== session.user.id ||
			accountLocaleCheck.sessionId !== session.session.id ||
			accountLocaleCheck.locale !== locale)
	) {
		const check = { userId: session.user.id, sessionId: session.session.id, locale };
		accountLocaleCheck = check;
		if (session.user.locale !== locale) {
			const retry = () => {
				if (accountLocaleCheck === check) accountLocaleCheck = null;
			};
			void client.auth.updateProfile({ locale }, { context: { accountId: session.user.id } }).then((result) => {
				if (!result.status) retry();
			}, retry);
		}
	}

	return { theme, locale, session, flags };
}
