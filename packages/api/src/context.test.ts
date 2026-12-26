import type { RequestAuthentication } from "./context";
import { describe, expect, it, vi } from "vite-plus/test";
import { createProcedureClient } from "@orpc/server";
import { env } from "@reactive-resume/env/server";

const authMock = vi.hoisted(() => ({
	$context: Promise.resolve<{ secondaryStorage?: object }>({}),
	api: {
		getSession: vi.fn(),
		verifyApiKey: vi.fn(),
	},
}));
const verifyOAuthTokenMock = vi.hoisted(() => vi.fn());

const dbMock = vi.hoisted(() => ({
	select: vi.fn(),
}));

vi.mock("@reactive-resume/auth/config", () => ({
	auth: authMock,
	verifyOAuthToken: verifyOAuthTokenMock,
}));
vi.mock("@reactive-resume/db/client", () => ({ db: dbMock }));
vi.mock("@reactive-resume/db/schema", () => ({ user: { __table: "user" } }));
vi.mock("drizzle-orm", () => ({ eq: () => "EQ" }));
vi.mock("@reactive-resume/env/server", async (importOriginal) => {
	const { env } = await importOriginal<typeof import("@reactive-resume/env/server")>();
	return { env: { ...env, APP_ALIAS_URL: "https://rx.cv" } };
});

const { resolveUserFromRequestHeaders, resolveAuthenticationFromRequestHeaders, publicProcedure, protectedProcedure } =
	await import("./context");

const setupDbResolves = (userResult: unknown) => {
	dbMock.select.mockReturnValueOnce({
		from: () => ({
			where: () => ({
				limit: () => Promise.resolve(userResult ? [userResult] : []),
			}),
		}),
	});
};

const reset = () => {
	authMock.$context = Promise.resolve({});
	authMock.api.getSession.mockReset();
	authMock.api.verifyApiKey.mockReset();
	verifyOAuthTokenMock.mockReset();
	dbMock.select.mockReset();
};

describe("resolveUserFromRequestHeaders", () => {
	it("falls back to a valid bearer token when an API key is invalid", async () => {
		reset();
		authMock.api.verifyApiKey.mockResolvedValueOnce({ valid: false });
		verifyOAuthTokenMock.mockResolvedValueOnce({ sub: "bearer-user" });
		setupDbResolves({ id: "bearer-user" });
		const user = await resolveUserFromRequestHeaders(
			new Headers({ "x-api-key": "expired-key", authorization: "Bearer valid-token" }),
		);
		expect(user).toMatchObject({ id: "bearer-user" });
		expect(verifyOAuthTokenMock).toHaveBeenCalledWith("valid-token");
	});
	it("returns the user resolved from a valid x-api-key", async () => {
		reset();
		authMock.api.verifyApiKey.mockResolvedValueOnce({ valid: true, key: { referenceId: "user-1" } });
		setupDbResolves({ id: "user-1", name: "Alice" });

		const headers = new Headers({ "x-api-key": "abc123" });
		const user = await resolveUserFromRequestHeaders(headers);

		expect(authMock.api.verifyApiKey).toHaveBeenCalledWith({ body: { key: "abc123" } });
		expect(user).toMatchObject({ id: "user-1", name: "Alice" });
	});

	it("uses Bearer token when present and no api key", async () => {
		reset();
		verifyOAuthTokenMock.mockResolvedValueOnce({ sub: "user-bearer" });
		setupDbResolves({ id: "user-bearer", name: "Bob" });

		const headers = new Headers({ authorization: "Bearer xxx.yyy.zzz" });
		const user = await resolveUserFromRequestHeaders(headers);

		expect(verifyOAuthTokenMock).toHaveBeenCalledWith("xxx.yyy.zzz");
		expect(user).toMatchObject({ id: "user-bearer", name: "Bob" });
	});
});

describe("cookie request origins", () => {
	it.each([
		{ origin: "https://attacker.example" },
		{ origin: "null" },
		{ "sec-fetch-site": "cross-site" },
		{ origin: "https://rx.cv", "sec-fetch-site": "cross-site" },
		{ origin: "https://rx.cv.attacker.example", "sec-fetch-site": "same-origin" },
		{ origin: "http://rx.cv", "sec-fetch-site": "same-origin" },
		{ origin: "https://rx.cv:8443", "sec-fetch-site": "same-origin" },
	])("rejects ambient credentials from another origin: %j", async (originHeaders) => {
		reset();
		authMock.api.getSession.mockResolvedValue({ user: { id: "owner" } });
		const headers = new Headers({ cookie: "session=valid", ...originHeaders });
		await expect(resolveUserFromRequestHeaders(headers)).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(authMock.api.getSession).not.toHaveBeenCalled();
	});

	it("serves anonymous public procedures on the alias when incidental cookies are present", async () => {
		reset();
		authMock.api.getSession.mockResolvedValue(null);
		const context = {
			locale: "en-US" as const,
			reqHeaders: new Headers({ cookie: "theme=dark", origin: "https://rx.cv", "sec-fetch-site": "same-origin" }),
		};
		const publicOperation = createProcedureClient(
			publicProcedure.handler(({ context }) => context.user),
			{ context },
		);
		await expect(publicOperation(undefined)).resolves.toBeNull();
		const protectedOperation = createProcedureClient(
			protectedProcedure.handler(() => "private"),
			{ context },
		);
		await expect(protectedOperation(undefined)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
	});

	it("accepts same-origin cookies and explicit bearer credentials from other origins", async () => {
		reset();
		authMock.api.getSession.mockResolvedValue({ user: { id: "session-user" } });
		setupDbResolves({ id: "session-user" });
		await expect(
			resolveUserFromRequestHeaders(new Headers({ cookie: "session=valid", origin: new URL(env.APP_URL).origin })),
		).resolves.toMatchObject({ id: "session-user" });
		verifyOAuthTokenMock.mockResolvedValueOnce({ sub: "token-user" });
		setupDbResolves({ id: "token-user" });
		await expect(
			resolveUserFromRequestHeaders(
				new Headers({ authorization: "Bearer token", cookie: "session=valid", origin: "https://client.example" }),
			),
		).resolves.toMatchObject({ id: "token-user" });
	});

	it("accepts loopback alias origins for session cookies", async () => {
		reset();
		authMock.api.getSession.mockResolvedValue({ user: { id: "loopback-user" } });
		setupDbResolves({ id: "loopback-user" });
		const loopbackOrigin =
			new URL(env.APP_URL).hostname === "localhost" ? "http://127.0.0.1:3000" : "http://localhost:3000";
		await expect(
			resolveUserFromRequestHeaders(new Headers({ cookie: "session=valid", origin: loopbackOrigin })),
		).resolves.toMatchObject({ id: "loopback-user" });
	});
});

describe("credential authorization", () => {
	it.each([
		{ banned: true, banExpires: null, allowed: false },
		{ banned: true, banExpires: new Date("2999-01-01"), allowed: false },
		{ banned: true, banExpires: new Date("2000-01-01"), allowed: true },
	])("enforces active bans for explicit credentials: %j", async ({ banned, banExpires, allowed }) => {
		reset();
		authMock.api.verifyApiKey.mockResolvedValue({ valid: true, key: { referenceId: "owner" } });
		setupDbResolves({ id: "owner", banned, banExpires });
		const result = await resolveUserFromRequestHeaders(new Headers({ "x-api-key": "key" }));
		expect(result?.id ?? null).toBe(allowed ? "owner" : null);
	});

	it.each([
		{ permissions: { api: ["read"] }, method: "GET" as const, allowed: true },
		{ permissions: { api: ["read"] }, method: "POST" as const, allowed: false },
		{ permissions: { api: ["write"] }, method: "DELETE" as const, allowed: false },
		{ permissions: null, method: "POST" as const, allowed: true },
		{ permissions: {}, method: "GET" as const, allowed: false },
		// Moving to Trash deletes the document from view, then for good after 30 days.
		{ permissions: { api: ["write"] }, method: "POST" as const, operationId: "trashDocument", allowed: false },
		{ permissions: { api: ["write"] }, method: "PUT" as const, operationId: "putDocumentTrash", allowed: false },
		{ permissions: { api: ["delete"] }, method: "POST" as const, operationId: "trashDocument", allowed: true },
		{ permissions: { api: ["write"] }, method: "POST" as const, operationId: "restoreDocuments", allowed: true },
		{ permissions: { api: ["write"] }, method: "POST" as const, operationId: "purgeDocuments", allowed: false },
		{ permissions: { api: ["delete"] }, method: "POST" as const, operationId: "purgeDocuments", allowed: true },
		{ permissions: { api: ["write"] }, method: "DELETE" as const, operationId: "emptyDocumentTrash", allowed: false },
		{ permissions: { api: ["delete"] }, method: "DELETE" as const, operationId: "emptyDocumentTrash", allowed: true },
	])("enforces API-key permissions at procedure execution: %j", async ({ permissions, method, allowed, ...route }) => {
		reset();
		authMock.api.verifyApiKey.mockResolvedValue({ valid: true, key: { referenceId: "owner", permissions } });
		setupDbResolves({ id: "owner" });
		const operation = createProcedureClient(
			protectedProcedure.route({ method, ...route }).handler(() => "executed"),
			{
				context: { locale: "en-US", reqHeaders: new Headers({ "x-api-key": "key" }) },
			},
		);
		if (allowed) await expect(operation(undefined)).resolves.toBe("executed");
		else await expect(operation(undefined)).rejects.toMatchObject({ code: "FORBIDDEN" });
	});

	it("preserves OAuth read-only scope when another identity cookie is present", async () => {
		reset();
		verifyOAuthTokenMock.mockResolvedValue({ sub: "owner", scope: "api:read" });
		setupDbResolves({ id: "owner" });
		const authentication = await resolveAuthenticationFromRequestHeaders(
			new Headers({ authorization: "Bearer token", cookie: "session=other" }),
		);
		const operation = createProcedureClient(
			protectedProcedure.route({ method: "POST" }).handler(() => "executed"),
			{
				context: { locale: "en-US", reqHeaders: new Headers(), authentication },
			},
		);
		await expect(operation(undefined)).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(authMock.api.getSession).not.toHaveBeenCalled();
	});
});

describe("account scope binding", () => {
	const authentication = {
		user: { id: "bob" },
		method: "session" as const,
		permissions: ["read", "write", "delete"] as const,
	} as unknown as RequestAuthentication;
	const operation = (
		headers: Record<string, string>,
		method: "GET" | "POST" | "DELETE",
		handler = vi.fn(() => "executed"),
	) =>
		createProcedureClient(protectedProcedure.route({ method }).handler(handler), {
			context: { locale: "en-US" as const, reqHeaders: new Headers(headers), authentication },
		});

	it.each(["POST", "DELETE"] as const)(
		"refuses a %s rendered for another account before the handler runs",
		async (method) => {
			reset();
			const handler = vi.fn(() => "executed");
			await expect(operation({ "x-account-id": "alice" }, method, handler)(undefined)).rejects.toMatchObject({
				code: "CONFLICT",
			});
			expect(handler).not.toHaveBeenCalled();
		},
	);

	it("accepts a write when the page's account matches the signed-in session", async () => {
		reset();
		await expect(operation({ "x-account-id": "bob" }, "POST")(undefined)).resolves.toBe("executed");
	});

	it("keeps clients that send no account scope working", async () => {
		reset();
		await expect(operation({}, "POST")(undefined)).resolves.toBe("executed");
	});

	it("still allows reads from a page that has not caught up with the new session", async () => {
		reset();
		await expect(operation({ "x-account-id": "alice" }, "GET")(undefined)).resolves.toBe("executed");
	});
});

describe("per-item account binding", () => {
	const authentication = {
		user: { id: "bob" },
		method: "session" as const,
		permissions: ["read", "write", "delete"] as const,
	} as unknown as RequestAuthentication;
	const itemOperation = (
		envelope: string | undefined,
		item: string | undefined,
		method: "GET" | "POST" = "POST",
		handler = vi.fn(() => "executed"),
	) =>
		createProcedureClient(protectedProcedure.route({ method }).handler(handler), {
			context: {
				locale: "en-US" as const,
				reqHeaders: new Headers(envelope ? { "x-account-id": envelope } : {}),
				...(item ? { rpcItemAccountId: item } : {}),
				authentication,
			},
		});

	it.each([
		{ envelope: "bob", item: "alice", why: "a mixed batch item keeps its own old account" },
		{ envelope: "alice", item: "bob", why: "the envelope and the item disagree" },
		{ envelope: undefined, item: "alice", why: "only the item is bound and it is stale" },
	])("refuses a write when $why", async ({ envelope, item }) => {
		reset();
		const handler = vi.fn(() => "executed");
		await expect(itemOperation(envelope, item, "POST", handler)(undefined)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect(handler).not.toHaveBeenCalled();
	});

	it.each([
		{ envelope: "bob", item: "bob" },
		{ envelope: "bob", item: undefined },
		{ envelope: undefined, item: "bob" },
		{ envelope: undefined, item: undefined },
	])("allows a write whose known bindings all match ($envelope / $item)", async ({ envelope, item }) => {
		reset();
		await expect(itemOperation(envelope, item)(undefined)).resolves.toBe("executed");
	});

	it("does not block a read item carrying another page's account", async () => {
		reset();
		await expect(itemOperation("bob", "alice", "GET")(undefined)).resolves.toBe("executed");
	});
});

describe("fresh cookie user lookups", () => {
	const headers = new Headers({ cookie: "session=test" });

	it("uses an uncached session's joined active user and observes a ban on the next request", async () => {
		reset();
		const user = { id: "owner", banned: false };
		authMock.api.getSession.mockResolvedValueOnce({ user });
		await expect(resolveUserFromRequestHeaders(headers)).resolves.toEqual(user);
		expect(authMock.api.getSession).toHaveBeenCalledWith({ headers, query: { disableCookieCache: true } });
		expect(dbMock.select).not.toHaveBeenCalled();

		const blocked = { ...user, banned: true, banExpires: null };
		authMock.api.getSession.mockResolvedValueOnce({ user: blocked });
		setupDbResolves(blocked);
		await expect(resolveUserFromRequestHeaders(headers)).resolves.toBeNull();
		expect(dbMock.select).toHaveBeenCalledOnce();
	});

	it("checks the database if a session could be from secondary storage", async () => {
		reset();
		authMock.$context = Promise.resolve({ secondaryStorage: {} });
		authMock.api.getSession.mockResolvedValueOnce({ user: { id: "owner", banned: false } });
		setupDbResolves({ id: "owner", banned: true, banExpires: new Date("2999-01-01") });
		await expect(resolveUserFromRequestHeaders(headers)).resolves.toBeNull();
		expect(dbMock.select).toHaveBeenCalledOnce();
	});

	it("still recognizes expired bans", async () => {
		reset();
		const user = { id: "owner", banned: true, banExpires: new Date("2000-01-01") };
		authMock.api.getSession.mockResolvedValueOnce({ user });
		setupDbResolves(user);
		await expect(resolveUserFromRequestHeaders(headers)).resolves.toEqual(user);
	});
});

describe("cookie authentication within an RPC batch", () => {
	it("shares the lookup only for one envelope and still checks each item's account", async () => {
		reset();
		authMock.api.getSession.mockResolvedValue({ user: { id: "owner" } });
		setupDbResolves({ id: "owner" });
		const request = {
			locale: "en-US" as const,
			reqHeaders: new Headers({ cookie: "session=test" }),
			sessionLookup: {},
		};
		const write = protectedProcedure.route({ method: "POST" }).handler(({ context }) => context.user.id);
		const send = (rpcItemAccountId: string) =>
			createProcedureClient(write, { context: { ...request, rpcItemAccountId } })(undefined);

		const results = await Promise.allSettled([send("owner"), send("other"), send("owner")]);
		expect(results).toMatchObject([
			{ status: "fulfilled", value: "owner" },
			{ status: "rejected", reason: { code: "CONFLICT" } },
			{ status: "fulfilled", value: "owner" },
		]);
		expect(authMock.api.getSession).toHaveBeenCalledTimes(1);
		expect(dbMock.select).toHaveBeenCalledTimes(1);

		authMock.api.getSession.mockResolvedValue(null);
		const later = createProcedureClient(write, { context: { ...request, sessionLookup: {} } });
		await expect(later(undefined)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
		expect(authMock.api.getSession).toHaveBeenCalledTimes(2);
	});

	it("meters API key credentials separately for every operation", async () => {
		reset();
		authMock.api.verifyApiKey.mockResolvedValue({ valid: false });
		const read = createProcedureClient(
			publicProcedure.handler(() => true),
			{
				context: { locale: "en-US" as const, reqHeaders: new Headers({ "x-api-key": "test" }), sessionLookup: {} },
			},
		);
		await Promise.all([read(undefined), read(undefined)]);
		expect(authMock.api.verifyApiKey).toHaveBeenCalledTimes(2);
	});
});
