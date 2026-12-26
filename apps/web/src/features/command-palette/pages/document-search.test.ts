// @vitest-environment happy-dom
import type { DocumentSummary } from "@/features/documents/filter";
import { expect, it } from "vite-plus/test";
import { QueryClient } from "@tanstack/react-query";
import { initialDocumentSearch } from "./document-search";
import { orpc } from "@/libs/orpc/client";

const key = orpc.documents.list.queryKey({ input: { trashed: false } });
const resume: DocumentSummary = {
	type: "resume",
	id: "r",
	name: "Résumé A",
	tags: ["100%_ready"],
	isLocked: false,
	isPublic: true,
	hasPassword: false,
	slug: "not-searchable",
	trashedAt: null,
	archivedAt: null,
	createdAt: new Date(),
	updatedAt: new Date(),
	editedAt: new Date(),
	recipient: null,
	application: { id: "a", company: "Fictional", role: "Editor", status: "saved" },
};
const letter: DocumentSummary = { ...resume, id: "l", type: "letter", name: "Cover letter", recipient: "Secret" };
const recent = { type: "all", offset: 0, q: "", limit: 2 } as const;

it("keeps server order, filters on visible search fields, and treats wildcards literally", () => {
	const client = new QueryClient();
	const updatedAt = Date.now() - 5000;
	client.setQueryData(key, [letter, resume], { updatedAt });
	const all = initialDocumentSearch(client, recent);
	expect(all.initialData()).toEqual([letter, resume]);
	expect(all.initialDataUpdatedAt()).toBe(updatedAt);
	for (const q of ["RÉSUMÉ", " %_ ", "fictional", "EDIT"]) {
		expect(initialDocumentSearch(client, { ...recent, q, type: "resume" }).initialData()).toEqual([resume]);
	}
	for (const q of ["not-searchable", "Secret", "%x"]) {
		expect(initialDocumentSearch(client, { ...recent, q }).initialData()).toEqual([]);
	}
	expect(initialDocumentSearch(client, { ...recent, offset: 1, limit: 1 }).initialData()).toEqual([resume]);
});

it("leaves missing, old, invalidated and large libraries to the server", async () => {
	const client = new QueryClient();
	const { initialData } = initialDocumentSearch(client, recent);
	expect(initialData()).toBeUndefined();
	client.setQueryData(key, [resume], { updatedAt: Date.now() - 31_000 });
	expect(initialData()).toBeUndefined();
	client.setQueryData(
		key,
		Array.from({ length: 101 }, () => resume),
	);
	expect(initialData()).toBeUndefined();
	client.setQueryData(key, [resume]);
	await client.invalidateQueries({ queryKey: key });
	expect(initialData()).toBeUndefined();
});
