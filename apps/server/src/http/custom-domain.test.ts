import { describe, expect, it, vi } from "vite-plus/test";

const secret = "s".repeat(40);
const mocks = vi.hoisted(() => ({
	traefikConfiguration: vi.fn(async () => ({})),
	customDomainUsername: vi.fn(async () => "test-user"),
	serveResumePage: vi.fn(async () => new Response("public")),
}));

vi.mock("@reactive-resume/env/server", () => ({
	env: { APP_URL: "https://rxresu.me", CUSTOM_DOMAIN_PROVIDER_SECRET: "s".repeat(40) },
}));
vi.mock("@reactive-resume/api/features/custom-domain", () => ({
	isCustomDomainsEnabled: () => true,
	customDomainUsername: mocks.customDomainUsername,
	ownHosts: () => new Set(["rxresu.me"]),
	traefikConfiguration: mocks.traefikConfiguration,
}));

vi.mock("../static/resume-page", () => ({ serveResumePage: mocks.serveResumePage }));

const { handleCustomDomain, handleTraefikProvider } = await import("./custom-domain");

const poll = (headers: Record<string, string>, query = "?service=app@swarm&entryPoint=websecure&certResolver=le") =>
	handleTraefikProvider(new Request(`https://rxresu.me/api/internal/traefik${query}`, { headers }));

describe("custom host routing", () => {
	it("resolves the client only for the verified host's primary resume", async () => {
		const trustedClient = vi.fn(() => "192.0.2.45");
		expect(await handleCustomDomain(new Request("https://rxresu.me/"), trustedClient)).toBeNull();
		expect(mocks.customDomainUsername).not.toHaveBeenCalled();

		const redirected = await handleCustomDomain(new Request("https://cv.example/dashboard"), trustedClient);
		expect(redirected?.headers.get("location")).toBe("https://rxresu.me/dashboard");
		expect(await handleCustomDomain(new Request("https://cv.example/favicon.ico"), trustedClient)).toBeNull();
		expect(trustedClient).not.toHaveBeenCalled();

		const request = new Request("https://cv.example/");
		const result = await handleCustomDomain(request, trustedClient);
		expect(await result?.text()).toBe("public");
		expect(trustedClient).toHaveBeenCalledOnce();
		expect(mocks.serveResumePage).toHaveBeenCalledWith(
			request,
			{ username: "test-user", primary: true },
			"192.0.2.45",
			{ customDomain: "cv.example" },
		);
	});
});

describe("Traefik provider endpoint", () => {
	it.each([{}, { "x-provider-secret": "t".repeat(secret.length) }])(
		"hides the routers from a request without the secret: %j",
		async (headers) => {
			const response = await poll(headers);
			expect(response.status).toBe(404);
			expect(mocks.traefikConfiguration).not.toHaveBeenCalled();
		},
	);

	it("returns the routers for the deployment's own Traefik names", async () => {
		const response = await poll({ "x-provider-secret": secret });
		expect(response.status).toBe(200);
		expect(mocks.traefikConfiguration).toHaveBeenCalledWith({
			service: "app@swarm",
			entryPoint: "websecure",
			certResolver: "le",
		});
	});

	it("refuses names that could break out of a router rule", async () => {
		const response = await poll({ "x-provider-secret": secret }, "?service=app`)||Host(`x");
		expect(response.status).toBe(400);
	});
});
