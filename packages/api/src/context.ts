import type { Locale } from "@reactive-resume/utils/locale";
import type { User } from "better-auth";
import { ORPCError, os } from "@orpc/server";
import { eq } from "drizzle-orm";
import { auth, verifyOAuthToken } from "@reactive-resume/auth/config";
import { getTrustedOrigins } from "@reactive-resume/auth/trusted-origins";
import { db } from "@reactive-resume/db/client";
import { user } from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { withAiDestination, withWebDestination } from "./features/ai/destination";

export type RequestPermission = "read" | "write" | "delete";
export type RequestAuthentication = {
	user: User;
	method: "apiKey" | "bearer" | "session";
	permissions: readonly RequestPermission[];
};

export interface ORPCContext {
	locale: Locale;
	reqHeaders: Headers;
	resHeaders?: Headers;
	trustedClient?: string;
	/** Set only by a server adapter after authenticating this request. */
	authentication?: RequestAuthentication | null;
	/** One cookie lookup for all items of this HTTP envelope. Never shared between requests. */
	sessionLookup?: { pending?: Promise<RequestAuthentication | null> };
	/** Shared only by calls within one incoming RPC batch. */
	documentBatch?: object;
	/** The account expectation of this batch item (or whole request), mapped by the RPC adapter. */
	rpcItemAccountId?: string;
}

const TRUSTED_ORIGINS = getTrustedOrigins(env.APP_URL);
// Public pages on the alias call the same API, including when incidental cookies are present.
if (env.APP_ALIAS_URL) TRUSTED_ORIGINS.push(new URL(env.APP_ALIAS_URL).origin);
const fullPermissions: readonly RequestPermission[] = ["read", "write", "delete"];

async function findActiveUser(id: string): Promise<User | null> {
	const [result] = await db.select().from(user).where(eq(user.id, id)).limit(1);
	if (!result || (result.banned && (!result.banExpires || result.banExpires > new Date()))) return null;
	return result;
}

async function getAuthenticationFromBearerToken(headers: Headers): Promise<RequestAuthentication | null> {
	try {
		const authHeader = headers.get("authorization");
		if (!authHeader?.startsWith("Bearer ")) return null;
		const payload = await verifyOAuthToken(authHeader.slice(7));
		if (!payload.sub) return null;
		const result = await findActiveUser(payload.sub);
		if (!result) return null;
		const scopes = typeof payload.scope === "string" ? payload.scope.split(/\s+/) : [];
		const explicitPermissions = scopes.filter((scope) => scope.startsWith("api:"));
		// Existing grants used identity scopes for account-wide access. Explicit
		// application scopes opt into least privilege without breaking those grants.
		const permissions = explicitPermissions.length
			? fullPermissions.filter((permission) => scopes.includes(`api:${permission}`))
			: fullPermissions;
		return { user: result, method: "bearer", permissions };
	} catch {
		return null;
	}
}

async function getAuthenticationFromApiKey(apiKey: string): Promise<RequestAuthentication | null> {
	try {
		const result = await auth.api.verifyApiKey({ body: { key: apiKey } });
		if (!result.key || !result.valid) return null;
		const activeUser = await findActiveUser(result.key.referenceId);
		if (!activeUser) return null;
		const statements: unknown = result.key.permissions;
		const apiPermissions = statements && typeof statements === "object" && "api" in statements ? statements.api : [];
		const permissions =
			statements == null
				? fullPermissions
				: fullPermissions.filter((permission) => Array.isArray(apiPermissions) && apiPermissions.includes(permission));
		return { user: activeUser, method: "apiKey", permissions };
	} catch {
		return null;
	}
}

/** API key, then OAuth bearer token, then same-origin session cookies. */
export async function resolveAuthenticationFromRequestHeaders(headers: Headers): Promise<RequestAuthentication | null> {
	const apiKey = headers.get("x-api-key");
	if (apiKey) {
		const authentication = await getAuthenticationFromApiKey(apiKey);
		if (authentication) return authentication;
	}
	const bearer = await getAuthenticationFromBearerToken(headers);
	if (bearer) return bearer;
	const origin = headers.get("origin");
	if (
		headers.has("cookie") &&
		((origin && !TRUSTED_ORIGINS.includes(origin)) || headers.get("sec-fetch-site") === "cross-site")
	) {
		throw new ORPCError("FORBIDDEN", {
			message: "This request came from another site. Open Reactive Resume directly and try again.",
		});
	}
	// Do not let Better Auth turn an API key into an unrestricted synthetic session.
	const sessionHeaders = new Headers(headers);
	sessionHeaders.delete("x-api-key");
	sessionHeaders.delete("authorization");
	try {
		const result = await auth.api.getSession({ headers: sessionHeaders, query: { disableCookieCache: true } });
		if (!result?.user) return null;
		// With cookie caching bypassed, Drizzle just joined the user to this session.
		// Only trust an explicit, current negative ban flag. Secondary storage can
		// hold an older user, and a ban needs an authoritative expiry check.
		const activeUser =
			result.user.banned === false && !(await auth.$context).secondaryStorage
				? result.user
				: await findActiveUser(result.user.id);
		return activeUser ? { user: activeUser, method: "session", permissions: fullPermissions } : null;
	} catch {
		return null;
	}
}

export async function resolveUserFromRequestHeaders(headers: Headers): Promise<User | null> {
	return (await resolveAuthenticationFromRequestHeaders(headers))?.user ?? null;
}

function authenticate(context: ORPCContext) {
	if (context.authentication !== undefined) return context.authentication;
	const { reqHeaders, sessionLookup } = context;
	// API keys are metered per operation. Keep credential validation and its rate limits independent.
	if (!sessionLookup || reqHeaders.has("x-api-key") || reqHeaders.has("authorization"))
		return resolveAuthenticationFromRequestHeaders(reqHeaders);
	return (sessionLookup.pending ??= resolveAuthenticationFromRequestHeaders(reqHeaders));
}

const base = os.$context<ORPCContext>();

export const publicProcedure = base
	.route({ spec: (operation) => ({ ...operation, security: [] }) })
	.use(async ({ context, next }) => {
		const authentication = await authenticate(context);

		return next({
			context: {
				...context,
				authentication,
				user: authentication?.user ?? null,
			},
		});
	});

/**
 * The scope a route needs. Moving a document to Trash removes it like a delete, so its RPC and REST aliases need
 * `delete` too. MCP tools check the same rule before calling a procedure.
 */
export function requiredPermission(route: { method?: string | undefined; operationId?: string | undefined }) {
	if (route.method === "GET") return "read";
	if (route.method === "DELETE" || /^(delete|bulkDelete|purge|trash)|^putDocumentTrash$/i.test(route.operationId ?? ""))
		return "delete";
	return "write";
}

/**
 * Why a credential can't do something, in the words the settings use. API keys are either read-only or full, so a key
 * missing a permission is a read-only key; OAuth connections keep the scope names their consent screen granted.
 */
export function missingPermissionMessage(method: string | undefined, permission: string) {
	if (method === "apiKey")
		return "This API key is read-only. Create a key with read, write and delete access in Settings → AI & developer.";
	return `This credential needs the api:${permission} permission. Use a credential that includes it.`;
}

export const protectedProcedure = publicProcedure
	.route({
		spec: (operation) => ({ ...operation, security: [{ apiKey: [] }, { bearerAuth: [] }, { cookieAuth: [] }] }),
	})
	.use(({ context, procedure, next }) => {
		if (!context.user) {
			context.resHeaders?.set(
				"WWW-Authenticate",
				`Bearer resource_metadata="${env.APP_URL}/.well-known/oauth-protected-resource"`,
			);
			throw new ORPCError("UNAUTHORIZED", {
				message: "Sign-in required. Send a valid API key in the x-api-key header or an OAuth bearer token.",
			});
		}
		const permission = requiredPermission(procedure["~orpc"].route);
		// A page sends the account it was rendered for. If a cookie changed after that page loaded (another tab signed
		// out or signed in), a queued autosave must fail instead of writing the old account's text into the new one.
		// Every known binding must agree with the authenticated user: the request envelope (cookie-level) and the
		// per-item binding a batch item may carry. A batch cannot relabel one item with another account's live scope.
		const bindings = [context.reqHeaders.get("x-account-id"), context.rpcItemAccountId].filter(
			(value): value is string => Boolean(value),
		);
		if (permission !== "read" && bindings.some((accountId) => accountId !== context.user?.id))
			throw new ORPCError("CONFLICT", {
				message: "This page belongs to a different account now. Reload and try again.",
			});
		if (!context.authentication?.permissions.includes(permission)) {
			context.resHeaders?.set("WWW-Authenticate", `Bearer error="insufficient_scope", scope="api:${permission}"`);
			throw new ORPCError("FORBIDDEN", {
				message: missingPermissionMessage(context.authentication?.method, permission),
			});
		}

		const authenticatedUser = context.user;
		return withAiDestination(context.reqHeaders.get("x-ai-destination"), () =>
			withWebDestination(context.reqHeaders.get("x-web-destination"), () =>
				next({
					context: {
						...context,
						user: authenticatedUser,
					},
				}),
			),
		);
	});
