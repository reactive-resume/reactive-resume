import { expect, it, vi } from "vite-plus/test";
import { createRenderCache } from "./render-cache";

it("honours both budgets while keeping hot sheets through unrelated misses", async () => {
	const cached = createRenderCache<string>({ entries: 2, bytes: 6, size: (v) => v.length });
	const draw = vi.fn(async () => "aa");
	await cached("a", draw);
	await cached("b", async () => "b");
	expect(cached("a", draw)).toBe("aa");
	await cached("c", async () => "cc");
	expect(cached("a", draw)).toBe("aa");
	expect(draw).toHaveBeenCalledTimes(1);
	await cached("d", async () => "ddddd");
	await cached("a", draw);
	expect(draw).toHaveBeenCalledTimes(2);
});

it("shares in-flight work but never retains errors, incomplete renders or oversized pages", async () => {
	const cached = createRenderCache<string>({ entries: 2, bytes: 4, size: (v) => v.length || undefined });
	const draw = vi
		.fn(async () => "ok")
		.mockRejectedValueOnce(new Error("failed"))
		.mockResolvedValueOnce("")
		.mockResolvedValueOnce("large");
	const first = cached("key", draw);
	expect(cached("key", draw)).toBe(first);
	await expect(first).rejects.toThrow("failed");
	expect(await cached("key", draw)).toBe("");
	expect(await cached("key", draw)).toBe("large");
	expect(await cached("key", draw)).toBe("ok");
	expect(cached("key", draw)).toBe("ok");
	expect(draw).toHaveBeenCalledTimes(4);
});

it("can isolate pending renders and charge the same key only once after both finish", async () => {
	const cached = createRenderCache<string>({ entries: 2, bytes: 4, size: (v) => v.length, sharePending: false });
	const pending = Promise.withResolvers<string>();
	const first = cached("key", () => pending.promise);
	const second = cached("key", async () => "ok");
	expect(first).not.toBe(second);
	expect(await second).toBe("ok");
	pending.resolve("ok");
	await first;
	await cached("next", async () => "ok");
	const draw = vi.fn(async () => "unexpected");
	expect(cached("key", draw)).toBe("ok");
	expect(draw).not.toHaveBeenCalled();
});
