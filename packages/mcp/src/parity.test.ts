import type { RouterClient } from "@orpc/server";
import type { RequestAuthentication } from "@reactive-resume/api/context";
import type z from "zod";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ORPCError } from "@orpc/server";
import router from "@reactive-resume/api/routers";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";

const storage = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@reactive-resume/api/features/storage", () => ({
	getStorageService: () => ({ read: storage.read }),
}));

import type { MCP_ROUTER } from "./parity";
import { buildMcpServerCard } from "./mcp-server-card";
import { registerParityTools } from "./parity";
import { registerPrompts } from "./prompts";
import { registerTools } from "./tools";

let client: Client;
let server: McpServer;
const calls = {
	ai: { parsePdf: vi.fn(), parseDocx: vi.fn() },
	agent: { attachments: { create: vi.fn() } },
	career: { suggestTargetRoles: vi.fn(), trackOpportunity: vi.fn(), dismissOpportunity: vi.fn() },
	auth: { deleteAccount: vi.fn(), exportData: vi.fn() },
	resume: { listVersions: vi.fn(), getById: vi.fn() },
	rest: { fileUpload: vi.fn(), documentExports: { resume: vi.fn() } },
	coverLetters: { draft: vi.fn() },
	applications: {
		list: vi.fn(),
		lanes: { get: vi.fn(), create: vi.fn() },
		priorNoResponse: vi.fn(),
	},
};

// The registered server is stateless between calls; only the API mocks are reset per test.
beforeAll(async () => {
	server = new McpServer({ name: "parity-test", version: "1.0.0" });
	const context = {
		authentication: {
			user: {
				id: "owner-1",
				name: "Owner",
				email: "owner@example.test",
				emailVerified: true,
				createdAt: new Date(0),
				updatedAt: new Date(0),
			},
			method: "bearer",
			permissions: ["read", "write", "delete"],
		} satisfies RequestAuthentication,
		resHeaders: new Headers(),
		locale: "en-US" as const,
		trustedClient: "127.0.0.1",
	};
	registerTools(server, calls as unknown as RouterClient<typeof MCP_ROUTER>, new Headers(), context.authentication);
	registerParityTools(server, calls as unknown as RouterClient<typeof MCP_ROUTER>, new Headers(), context);
	registerPrompts(server, calls as unknown as RouterClient<typeof MCP_ROUTER>);
	client = new Client({ name: "parity-client", version: "1.0.0" });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await server.connect(serverTransport);
	await client.connect(clientTransport);
});

beforeEach(() => {
	vi.clearAllMocks();
});

afterAll(async () => {
	await client?.close();
	await server?.close();
});

it("hands account deletion to browser settings without invoking the API", async () => {
	const result = await client.callTool({ name: "api_auth_delete_account", arguments: {} });
	expect(result.isError).not.toBe(true);
	expect(result.structuredContent).toMatchObject({ action: "auth.deleteAccount", requiresBrowser: true });
	expect(new URL((result.structuredContent as { url: string }).url).pathname).toBe("/dashboard/settings/account");
	expect(calls.auth.deleteAccount).not.toHaveBeenCalled();
});

it("rejects misspelled settings arguments and keeps legacy page names on current routes", async () => {
	const invalid = await client.callTool({ name: "open_account_settings", arguments: { section: "api-keys" } });
	expect(invalid.isError).toBe(true);
	expect(JSON.stringify(invalid.content)).toContain("section");
	for (const [page, path] of Object.entries({
		account: "/dashboard/settings/account",
		profile: "/dashboard/settings/account",
		security: "/dashboard/settings/account#security",
		authentication: "/dashboard/settings/account#security",
		preferences: "/dashboard/settings/preferences",
		ai: "/dashboard/settings/ai",
		"api-keys": "/dashboard/settings/ai#api-keys",
		"connected-applications": "/dashboard/settings/ai#connected-applications",
	})) {
		const result = await client.callTool({ name: "open_account_settings", arguments: { page } });
		expect(result.isError).not.toBe(true);
		const url = new URL((result.structuredContent as { url: string }).url);
		expect(url.pathname + url.hash).toBe(path);
	}
});

it("discovers API-derived contracts and exchanges native files and dates through the SDK", async () => {
	// discovery.test.ts proves the SDK listing equals the server card, so read the cheaper card here.
	const { tools } = buildMcpServerCard("1.0.0");
	expect(tools.find((tool) => tool.name === "api_resume_list_versions")?.outputSchema).toBeDefined();
	expect(tools.find((tool) => tool.name === "update_resume")?.inputSchema.properties?.data).toBeDefined();
	calls.resume.listVersions.mockResolvedValueOnce([
		{ id: "version-1", kind: "named", name: "Submitted", createdAt: new Date("2026-09-15T10:00:00Z") },
	]);
	const versions = await client.callTool({ name: "api_resume_list_versions", arguments: { resumeId: "resume-1" } });
	expect(versions.isError).not.toBe(true);
	expect(versions.structuredContent).toMatchObject({ items: [{ createdAt: "2026-09-15T10:00:00.000Z" }] });

	calls.rest.fileUpload.mockImplementationOnce(async ({ file }: { file: File }) => {
		expect(file).toBeInstanceOf(File);
		expect(await file.text()).toBe("%PDF-file-content");
		return {
			url: "https://resume.example/api/uploads/owner-1/pictures/input.pdf",
			path: "uploads/owner-1/pictures/input.pdf",
			contentType: "application/pdf",
		};
	});
	const uploaded = await client.callTool({
		name: "api_rest_file_upload",
		arguments: {
			file: {
				name: "input.pdf",
				contentType: "application/pdf",
				dataBase64: Buffer.from("%PDF-file-content").toString("base64"),
			},
		},
	});
	expect(uploaded.isError).not.toBe(true);

	calls.resume.getById.mockResolvedValueOnce({ id: "resume-1" });
	const exported = await client.callTool({
		name: "api_rest_document_exports_resume",
		arguments: { id: "resume-1", format: "pdf" },
	});
	expect(exported.isError).not.toBe(true);
	expect(exported.structuredContent).toMatchObject({ requiresAuthentication: true });
	const descriptor = exported.structuredContent as { url: string };
	expect(new URL(descriptor.url).pathname).toBe("/api/openapi/resumes/resume-1/exports/pdf");
	expect(calls.rest.documentExports.resume).not.toHaveBeenCalled();
	calls.resume.getById.mockRejectedValueOnce(new ORPCError("NOT_FOUND"));
	expect(
		(
			await client.callTool({
				name: "api_rest_document_exports_resume",
				arguments: { id: "foreign-resume", format: "pdf" },
			})
		).isError,
	).toBe(true);
});

it("rejects foreign and traversing file references before reading storage or invoking the API", async () => {
	for (const storagePath of ["uploads/other-user/pictures/private.pdf", "uploads/owner-1/pictures/../private.pdf"]) {
		const result = await client.callTool({
			name: "api_rest_file_upload",
			arguments: { file: { name: "input.pdf", contentType: "application/pdf", storagePath } },
		});
		expect(result.isError).toBe(true);
		expect(result.content).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ type: "text", text: expect.stringContaining("uploaded by this account") }),
			]),
		);
	}
	expect(storage.read).not.toHaveBeenCalled();
	expect(calls.rest.fileUpload).not.toHaveBeenCalled();
});

it("passes { name, data } to ai.parsePdf and ai.parseDocx while keeping bare base64 data for agent.attachments.create", async () => {
	const pdfBase64 = Buffer.from("%PDF-1.7\n").toString("base64");
	const docxBytes = new Uint8Array(Buffer.from("PK\x03\x04docx"));
	const docxBase64 = Buffer.from(docxBytes).toString("base64");
	const docxMediaType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

	calls.ai.parsePdf.mockImplementationOnce(async (input: unknown) => {
		(router.ai.parsePdf["~orpc"].inputSchema as z.ZodType).parse(input);
		return defaultResumeData;
	});
	const pdfResult = await client.callTool({
		name: "api_ai_parse_pdf",
		arguments: { file: { name: "resume.pdf", contentType: "application/pdf", dataBase64: pdfBase64 } },
	});
	expect(pdfResult.isError).not.toBe(true);
	expect(calls.ai.parsePdf).toHaveBeenCalledWith({ file: { name: "resume.pdf", data: pdfBase64 } });

	storage.read.mockResolvedValueOnce({ data: docxBytes });
	calls.ai.parseDocx.mockImplementationOnce(async (input: unknown) => {
		(router.ai.parseDocx["~orpc"].inputSchema as z.ZodType).parse(input);
		return defaultResumeData;
	});
	const docxResult = await client.callTool({
		name: "api_ai_parse_docx",
		arguments: {
			file: {
				name: "resume.docx",
				contentType: docxMediaType,
				storagePath: "uploads/owner-1/pictures/resume.docx",
			},
			mediaType: docxMediaType,
		},
	});
	expect(docxResult.isError).not.toBe(true);
	expect(calls.ai.parseDocx).toHaveBeenCalledWith({
		file: { name: "resume.docx", data: docxBase64 },
		mediaType: docxMediaType,
	});

	calls.agent.attachments.create.mockImplementationOnce(async (input: unknown) => {
		(router.agent.attachments.create["~orpc"].inputSchema as z.ZodType).parse(input);
		return {
			id: "attachment-1",
			threadId: "thread-1",
			messageId: null,
			filename: "notes.pdf",
			mediaType: "application/pdf",
			size: 9,
			createdAt: new Date("2026-09-15T10:00:00Z"),
		};
	});
	const attachmentResult = await client.callTool({
		name: "api_agent_attachments_create",
		arguments: {
			threadId: "thread-1",
			filename: "notes.pdf",
			mediaType: "application/pdf",
			data: { name: "notes.pdf", contentType: "application/pdf", dataBase64: pdfBase64 },
		},
	});
	expect(attachmentResult.isError).not.toBe(true);
	expect(calls.agent.attachments.create).toHaveBeenCalledWith({
		threadId: "thread-1",
		filename: "notes.pdf",
		mediaType: "application/pdf",
		data: pdfBase64,
	});
});

it("exchanges custom application lane contracts and dates through the SDK", async () => {
	const lane = {
		id: "lane-take-home",
		category: "interview",
		label: "Take-home assignment",
		color: "#336699",
		position: 6,
		systemKey: null,
		closedReason: null,
		retiredAt: new Date("2026-10-29T12:00:00Z"),
	};
	calls.applications.lanes.get.mockResolvedValueOnce({ revision: 3, lanes: [lane] });
	const pipeline = await client.callTool({ name: "api_applications_lanes_get", arguments: {} });
	expect(pipeline.isError).not.toBe(true);
	expect(pipeline.structuredContent).toMatchObject({
		revision: 3,
		lanes: [{ id: "lane-take-home", category: "interview", retiredAt: "2026-10-29T12:00:00.000Z" }],
	});

	const invalidColor = await client.callTool({
		name: "api_applications_lanes_create",
		arguments: { expectedRevision: 3, label: "Assessment", category: "interview", color: "url(unsafe)" },
	});
	expect(invalidColor.isError).toBe(true);
	expect(calls.applications.lanes.create).not.toHaveBeenCalled();

	calls.applications.list.mockResolvedValueOnce([]);
	await client.callTool({ name: "list_applications", arguments: { laneId: "lane-take-home" } });
	expect(calls.applications.list).toHaveBeenCalledWith(expect.objectContaining({ laneId: "lane-take-home" }));

	calls.applications.priorNoResponse.mockResolvedValueOnce([
		{ id: "application-old", company: "Fictional Labs", role: "Engineer", at: new Date("2026-09-01T12:00:00Z") },
	]);
	const prior = await client.callTool({
		name: "api_applications_prior_no_response",
		arguments: { company: "Fictional Labs" },
	});
	expect(prior.isError).not.toBe(true);
	expect(prior.structuredContent).toMatchObject({ items: [{ at: "2026-09-01T12:00:00.000Z" }] });
});

it("collects streaming drafts within the documented bound and closes the producer when truncated", async () => {
	let closed = false;
	calls.coverLetters.draft.mockImplementationOnce(async function* () {
		try {
			yield "Draft introduction";
			yield "x".repeat(500_000);
		} finally {
			closed = true;
		}
	});
	const result = await client.callTool({
		name: "api_cover_letters_draft",
		arguments: { id: "letter-1", variant: "draft" },
	});
	expect(result.isError).not.toBe(true);
	expect(result.structuredContent).toEqual({ events: ["Draft introduction"], truncated: true });
	expect(closed).toBe(true);
});

it("embeds actual resume JSON in prompts and propagates inaccessible-document errors", async () => {
	const data = { basics: { name: "Morgan Lee" }, summary: { content: "Verified content" } };
	calls.resume.getById.mockResolvedValueOnce({ data });
	const prompt = await client.getPrompt({ name: "review_resume", arguments: { id: "resume-1" } });
	const resource = prompt.messages.find(
		(message) => message.content.type === "resource" && message.content.resource.uri === "resume://resume-1",
	)?.content;
	expect(resource?.type).toBe("resource");
	if (resource?.type !== "resource" || !("text" in resource.resource)) throw new Error("Prompt lacks resume JSON");
	expect(JSON.parse(resource.resource.text)).toEqual(data);
	calls.resume.getById.mockRejectedValueOnce(new ORPCError("NOT_FOUND"));
	await expect(client.getPrompt({ name: "review_resume", arguments: { id: "foreign-resume" } })).rejects.toThrow();
	calls.resume.getById.mockRejectedValueOnce(new Error("credential secret"));
	await expect(client.getPrompt({ name: "review_resume", arguments: { id: "resume-1" } })).rejects.not.toThrow(
		"credential secret",
	);
});

it("keeps private profiles and derived upload bytes out of MCP exports", async () => {
	const { tools } = buildMcpServerCard("1.0.0");
	expect(tools.some((tool) => /application_profile/.test(tool.name))).toBe(false);
	expect(tools.find((tool) => tool.name === "api_auth_export_data")?.description).toContain("Settings → Profile");
	expect(tools.find((tool) => tool.name === "api_auth_export_data")?.inputSchema.properties).not.toHaveProperty(
		"includeUploads",
	);
	calls.auth.exportData.mockResolvedValueOnce({
		exportedAt: "2030-01-01T00:00:00Z",
		user: {},
		resumes: [],
		coverLetters: [],
		applications: [],
		career: {},
		applicationProfile: { data: { email: "PRIVATE-PROFILE@example.test" } },
		uploads: {
			files: [{ key: "uploads/owner/pictures/PRIVATE-PROFILE.png", base64: "PRIVATE-PROFILE-BYTES" }],
			skipped: [],
		},
	});
	const result = await client.callTool({ name: "api_auth_export_data", arguments: {} });
	expect(result.isError).not.toBe(true);
	expect(result.structuredContent).toMatchObject({ resumes: [], applications: [] });
	expect(JSON.stringify(result)).not.toContain("PRIVATE-PROFILE");
	expect(result.structuredContent).not.toHaveProperty("applicationProfile");
	expect(result.structuredContent).not.toHaveProperty("uploads");
	expect(calls.auth.exportData).toHaveBeenLastCalledWith({ includeUploads: false });
	calls.auth.exportData.mockClear();
	const denied = await client.callTool({ name: "api_auth_export_data", arguments: { includeUploads: true } });
	expect(denied.isError).toBe(true);
	expect(calls.auth.exportData).not.toHaveBeenCalled();
});

it("exposes explicit discovery context consent and blocks delegated read-only AI/triage", async () => {
	const input = {
		providerId: "synthetic",
		recipientVersion: "a".repeat(64),
		resumeId: null,
		includeKnowledge: true,
		locale: "en-US",
	};
	const { recipientVersion: _version, ...missingVersion } = input;
	for (const args of [missingVersion, { ...input, recipientVersion: "invalid" }])
		expect((await client.callTool({ name: "api_career_suggest_target_roles", arguments: args })).isError).toBe(true);
	expect(calls.career.suggestTargetRoles).not.toHaveBeenCalled();
	calls.career.suggestTargetRoles.mockResolvedValueOnce({ suggestions: [] });
	const result = await client.callTool({ name: "api_career_suggest_target_roles", arguments: input });
	expect(result.isError).not.toBe(true);
	expect(calls.career.suggestTargetRoles).toHaveBeenCalledWith(input);
	const limited = new McpServer({ name: "limited-discovery", version: "1.0.0" });
	const limitedClient = new Client({ name: "limited", version: "1.0.0" });
	registerParityTools(limited, calls as unknown as RouterClient<typeof MCP_ROUTER>, new Headers(), {
		authentication: {
			user: {
				id: "owner-1",
				name: "Owner",
				email: "owner@example.test",
				emailVerified: true,
				createdAt: new Date(0),
				updatedAt: new Date(0),
			},
			method: "bearer",
			permissions: ["read"],
		},
		resHeaders: new Headers(),
		locale: "en-US",
		trustedClient: "127.0.0.1",
	});
	const [a, b] = InMemoryTransport.createLinkedPair();
	try {
		await limited.connect(b);
		await limitedClient.connect(a);
		for (const [name, args] of [
			["api_career_suggest_target_roles", input],
			["api_career_track_opportunity", { id: "role" }],
			["api_career_dismiss_opportunity", { id: "role" }],
		] as const) {
			expect((await limitedClient.callTool({ name, arguments: args })).isError).toBe(true);
		}
		expect(calls.career.suggestTargetRoles).toHaveBeenCalledTimes(1);
		expect(calls.career.trackOpportunity).not.toHaveBeenCalled();
		expect(calls.career.dismissOpportunity).not.toHaveBeenCalled();
	} finally {
		await limitedClient.close();
		await limited.close();
	}
});
