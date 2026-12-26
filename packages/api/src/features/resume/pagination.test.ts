import { expect, it, vi } from "vite-plus/test";
import { call } from "@orpc/server";
const list = vi.hoisted(() => vi.fn());
vi.mock("./service", () => ({ resumeService: { list } }));
vi.mock("@reactive-resume/auth/config", () => ({
	auth: { api: { getSession: vi.fn().mockResolvedValue({ user: { id: "owner" } }) } },
	verifyOAuthToken: vi.fn(),
}));
vi.mock("@reactive-resume/db/client", () => ({
	db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: "owner", banned: false }] }) }) }) },
}));
const { crudRouter } = await import("./crud");

it("paginates the owner's filtered list without changing legacy array responses", async () => {
	const rows = ["a", "b", "c"].map((id) => ({
		id,
		name: id,
		slug: id,
		tags: ["engineering"],
		isPublic: false,
		isLocked: false,
		showDownloadButtons: false,
		allowWordDownload: false,
		showInSearchEngines: false,
		hideContactDetails: false,
		isPrimary: false,
		createdAt: new Date(),
		updatedAt: new Date(),
	}));
	list.mockResolvedValueOnce({ items: rows.slice(1, 2), total: rows.length }).mockResolvedValueOnce({
		items: rows,
		total: rows.length,
	});
	const resHeaders = new Headers();
	const context = { locale: "en-US" as const, reqHeaders: new Headers(), resHeaders };
	const result = await call(crudRouter.list, { tags: ["engineering"], limit: 1, offset: 1 }, { context });
	expect(result.map((row) => row.id)).toEqual(["b"]);
	expect(resHeaders.get("X-Total-Count")).toBe("3");
	expect(resHeaders.get("X-Limit")).toBe("1");
	expect(resHeaders.get("X-Offset")).toBe("1");
	expect(list).toHaveBeenCalledWith({
		userId: "owner",
		tags: ["engineering"],
		sort: "lastUpdatedAt",
		limit: 1,
		offset: 1,
	});
	const legacy = { ...context, resHeaders: new Headers() };
	expect(await call(crudRouter.list, {}, { context: legacy })).toEqual(rows);
	expect(list).toHaveBeenLastCalledWith({ userId: "owner", tags: [], sort: "lastUpdatedAt" });
	expect(legacy.resHeaders.get("X-Total-Count")).toBe("3");
	expect(legacy.resHeaders.has("X-Limit")).toBe(false);
	expect(legacy.resHeaders.has("X-Offset")).toBe(false);
	await expect(call(crudRouter.list, { limit: 101 }, { context })).rejects.toMatchObject({ code: "BAD_REQUEST" });
	expect(list).toHaveBeenCalledTimes(2);
});
