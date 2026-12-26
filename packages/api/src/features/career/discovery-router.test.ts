import { beforeEach, expect, it, vi } from "vite-plus/test";
import { createRouterClient } from "@orpc/server";
import { careerRouter } from "./router";

const service = vi.hoisted(() => ({
	suggest: vi.fn(),
	track: vi.fn(),
	dismiss: vi.fn(),
	trackMany: vi.fn(),
	dismissMany: vi.fn(),
	saveDebrief: vi.fn(),
}));
vi.mock("./role-suggestions", () => ({ suggestTargetRoles: service.suggest }));
vi.mock("./jobs", () => ({
	careerJobs: { dismissOpportunity: service.dismiss, dismissOpportunities: service.dismissMany },
}));
vi.mock("./service", () => ({
	careerService: {
		trackOpportunity: service.track,
		trackOpportunities: service.trackMany,
		saveDebrief: service.saveDebrief,
	},
}));
vi.mock("../../middleware/rate-limit", async () => {
	const { os } = await import("@orpc/server");
	return {
		aiRequestRateLimit: os.middleware(({ next }) => next()),
		aiVoiceRateLimit: os.middleware(({ next }) => next()),
	};
});
const user = {
	id: "owner",
	name: "Synthetic Owner",
	email: "owner@example.test",
	emailVerified: true,
	createdAt: new Date(),
	updatedAt: new Date(),
};
const client = (permissions: ("read" | "write" | "delete")[]) =>
	createRouterClient(careerRouter, {
		context: { locale: "en-US", reqHeaders: new Headers(), authentication: { user, method: "apiKey", permissions } },
	});
beforeEach(() => vi.clearAllMocks());
it("limits review batches and applies the same permissions as individual writes", async () => {
	const roles = { ids: ["first", "second"] };
	await expect(client(["read"]).trackOpportunities(roles)).rejects.toMatchObject({ code: "FORBIDDEN" });
	await expect(client(["write"]).dismissOpportunities(roles)).rejects.toMatchObject({ code: "FORBIDDEN" });
	await expect(client(["write"]).trackOpportunities({ ids: [] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
	await expect(client(["delete"]).dismissOpportunities({ ids: Array(101).fill("a") })).rejects.toMatchObject({
		code: "BAD_REQUEST",
	});
	expect(service.trackMany).not.toHaveBeenCalled();
	expect(service.dismissMany).not.toHaveBeenCalled();
	service.trackMany.mockResolvedValue({ failed: ["second"] });
	service.dismissMany.mockResolvedValue({ failed: [] });
	await expect(client(["write"]).trackOpportunities(roles)).resolves.toEqual({ failed: ["second"] });
	await expect(client(["delete"]).dismissOpportunities(roles)).resolves.toEqual({ failed: [] });
	expect(service.trackMany).toHaveBeenCalledWith("owner", roles.ids);
	expect(service.dismissMany).toHaveBeenCalledWith("owner", roles.ids);
});
it("requires write for provider disclosure and track, delete for dismiss", async () => {
	const input = { providerId: "connection", recipientVersion: "a".repeat(64), resumeId: null, includeKnowledge: true };
	await expect(client(["read"]).suggestTargetRoles(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
	await expect(client(["read"]).trackOpportunity({ id: "role" })).rejects.toMatchObject({ code: "FORBIDDEN" });
	await expect(client(["write"]).dismissOpportunity({ id: "role" })).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(service.suggest).not.toHaveBeenCalled();
	expect(service.track).not.toHaveBeenCalled();
	expect(service.dismiss).not.toHaveBeenCalled();
	service.suggest.mockResolvedValue({ suggestions: [] });
	await expect(client(["write"]).suggestTargetRoles(input)).resolves.toEqual({ suggestions: [] });
	expect(service.suggest).toHaveBeenCalledWith("owner", { ...input, locale: "en-US" }, undefined);
});
it("refuses to save a debrief for a read-only credential", async () => {
	const debrief = {
		applicationId: "job",
		interviewId: "round",
		question: "Why this role?",
		answer: "The team.",
		landed: "well" as const,
	};
	await expect(client(["read"]).saveDebrief(debrief)).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(service.saveDebrief).not.toHaveBeenCalled();
});
