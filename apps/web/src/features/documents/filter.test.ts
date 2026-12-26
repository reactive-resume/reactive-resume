import { expect, it } from "vite-plus/test";
import { defaultCopySource } from "./filter";

it("prefers the latest edited base resume, even after a job copy or a metadata-only update", () => {
	const application = { id: "job", role: "Editor", company: "Example", status: "saved" as const };
	const oldBase = { application: null, updatedAt: new Date(5), editedAt: new Date(1) };
	const base = { application: null, updatedAt: new Date(2) };
	const tie = { ...base };
	const copy = { application, updatedAt: new Date(4) };
	const olderCopy = { application, updatedAt: new Date(3) };
	expect(defaultCopySource([copy, oldBase, base, tie, olderCopy])).toBe(base);
	expect(defaultCopySource([base, copy, oldBase])).toBe(base);
	expect(defaultCopySource([olderCopy, copy])).toBe(copy);
	expect(defaultCopySource([])).toBeUndefined();
});
