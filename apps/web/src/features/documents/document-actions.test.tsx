// @vitest-environment happy-dom

import type { DocumentSummary } from "./filter";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TagsDialog, useBatchActions, useDocumentActions } from "./document-actions";
import { useExistingTags } from "./tag-suggestions";
import { ConfirmDialogProvider } from "@/hooks/use-confirm";
import { orpc } from "@/libs/orpc/client";
import { getQueryClient } from "@/libs/query/client";

const api = vi.hoisted(() => ({
	suggestions: vi.fn(),
	setTags: vi.fn(),
	editTags: vi.fn(),
	setLocked: vi.fn(),
	setLockedMany: vi.fn(),
	trashMany: vi.fn(),
	rename: vi.fn(),
	trash: vi.fn(),
	restoreMany: vi.fn(),
	archive: vi.fn(),
	archiveMany: vi.fn(),
	unarchiveMany: vi.fn(),
	toast: vi.fn(),
	suggestName: vi.fn(),
	duplicate: vi.fn(),
}));
const mutation = vi.hoisted(() => (mutationFn: unknown) => ({
	mutationOptions: (options: object = {}) => ({ ...options, mutationFn }),
}));

vi.mock("@/libs/orpc/client", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/libs/orpc/client")>();
	return {
		...actual,
		orpc: {
			...actual.orpc,
			applications: actual.orpc.applications,
			career: actual.orpc.career,
			documents: {
				navigationCounts: actual.orpc.documents.navigationCounts,
				list: actual.orpc.documents.list,
				tagSuggestions: {
					queryOptions: ({ input }: { input: { type: "resume" | "letter" } }) => ({
						queryKey: ["tag-suggestions", input.type],
						queryFn: () => api.suggestions(input.type),
					}),
				},
				setTags: mutation(api.setTags),
				editTags: mutation(api.editTags),
				trash: mutation(api.trash),
				restoreMany: mutation(api.restoreMany),
				archive: mutation(api.archive),
				archiveMany: mutation(api.archiveMany),
				unarchiveMany: mutation(api.unarchiveMany),
				rename: mutation(api.rename),
				setLocked: mutation(api.setLocked),
				setLockedMany: mutation(api.setLockedMany),
				trashMany: mutation(api.trashMany),
				restore: mutation(vi.fn()),
				purge: mutation(vi.fn()),
				purgeMany: mutation(vi.fn()),
				emptyTrash: mutation(vi.fn()),
				suggestDuplicateName: { call: api.suggestName },
				key: () => ["documents"],
			},
			resume: { list: { key: () => ["resumes"] }, duplicate: mutation(api.duplicate), update: mutation(vi.fn()) },
			coverLetters: { duplicate: mutation(vi.fn()) },
		},
	};
});

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@reactive-resume/ui/components/toast", () => ({ toast: { add: api.toast } }));

i18n.loadAndActivate({ locale: "en", messages: {} });

const document = (overrides: Partial<DocumentSummary> = {}): DocumentSummary => ({
	type: "resume",
	id: "r1",
	name: "Fictional resume",
	tags: ["design"],
	isLocked: false,
	isPublic: false,
	hasPassword: false,
	slug: "fictional-resume",
	trashedAt: null,
	archivedAt: null,
	createdAt: new Date(),
	updatedAt: new Date(),
	editedAt: new Date(),
	recipient: null,
	application: null,
	...overrides,
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

it("reuses a complete library with its original timestamp and tag type", () => {
	const client = new QueryClient();
	const updatedAt = Date.now() - 10_000;
	client.setQueryData(
		orpc.documents.list.queryKey({ input: { trashed: false } }),
		[document(), document({ id: "other", tags: ["remote", "design"] }), document({ type: "letter", tags: ["letter"] })],
		{ updatedAt },
	);
	expect(renderActions(() => useExistingTags(["resume", "resume"]), client)).toEqual(["design", "remote"]);
	expect(client.getQueryState(["tag-suggestions", "resume"])?.dataUpdatedAt).toBe(updatedAt);
	expect(api.suggestions).not.toHaveBeenCalled();
});

it.each(["invalidated", "over 100 tags"])("asks for suggestions when the library is %s", async (reason) => {
	const client = new QueryClient();
	const key = orpc.documents.list.queryKey({ input: { trashed: false } });
	client.setQueryData(
		key,
		Array.from({ length: reason === "invalidated" ? 1 : 101 }, (_, i) =>
			document({ id: String(i), tags: [String(i)] }),
		),
	);
	if (reason === "invalidated") await client.invalidateQueries({ queryKey: key });
	api.suggestions.mockResolvedValue(["fresh"]);
	renderActions(() => useExistingTags(["resume"]), client);
	await waitFor(() => expect(api.suggestions).toHaveBeenCalledOnce());
});

it.each([2, 1])(
	"sends one tag delta for all unlocked documents and closes only on full success (%i updated)",
	async (updated) => {
		api.suggestions.mockResolvedValue(["remote"]);
		api.editTags.mockResolvedValue({ updated });
		const onClose = vi.fn();
		const documents = [
			document(),
			document({ id: "locked", isLocked: true }),
			document({ type: "letter", id: "l1", tags: ["design", "letter"] }),
		];
		render(
			<I18nProvider i18n={i18n}>
				<QueryClientProvider client={new QueryClient()}>
					<TagsDialog documents={documents} onClose={onClose} />
				</QueryClientProvider>
			</I18nProvider>,
		);
		fireEvent.click(await screen.findByRole("button", { name: "Add remote" }));
		fireEvent.click(screen.getByRole("button", { name: "Save tags" }));
		await waitFor(() => expect(updated === 2 ? onClose : api.toast).toHaveBeenCalledOnce());
		expect(api.editTags).toHaveBeenCalledOnce();
		expect(api.editTags).toHaveBeenCalledWith(
			{
				documents: [
					{ type: "resume", id: "r1" },
					{ type: "letter", id: "l1" },
				],
				added: ["remote"],
				removed: [],
			},
			expect.anything(),
		);
		expect(api.setTags).not.toHaveBeenCalled();
		expect(onClose).toHaveBeenCalledTimes(updated === 2 ? 1 : 0);
	},
);

it("offers only existing tags for the document's type and saves a picked one", async () => {
	api.suggestions.mockImplementation((type: "resume" | "letter") =>
		Promise.resolve(type === "resume" ? ["design", "remote"] : ["support"]),
	);
	api.setTags.mockResolvedValue(undefined);
	const onClose = vi.fn();
	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<TagsDialog documents={[document()]} onClose={onClose} />
			</QueryClientProvider>
		</I18nProvider>,
	);

	expect(await screen.findByText("Your tags")).toBeTruthy();
	const remote = await screen.findByRole("button", { name: "Add remote" });
	expect(screen.queryByRole("button", { name: "Add design" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Add support" })).toBeNull();

	fireEvent.click(remote);
	fireEvent.click(screen.getByRole("button", { name: "Save tags" }));
	await waitFor(() =>
		expect(api.setTags).toHaveBeenCalledWith(
			{ type: "resume", id: "r1", tags: ["design", "remote"] },
			expect.anything(),
		),
	);
	await waitFor(() => expect(onClose).toHaveBeenCalled());
});

// Trash doesn't ask first because its toast can undo it; that Undo must bring back exactly what went.
it.each([
	[
		"a card",
		(documents: DocumentSummary[]) => renderActions(useDocumentActions).trash(documents[0] as DocumentSummary),
	],
	["a selection", (documents: DocumentSummary[]) => renderActions(useBatchActions).trash(documents)],
])("restores %s from the Trash toast's Undo", async (_, trash) => {
	const documents = [document(), document({ type: "letter", id: "l1" })];
	api.trash.mockResolvedValue(undefined);
	api.trashMany.mockImplementation(async ({ documents }: { documents: unknown[] }) => ({ documents }));
	api.restoreMany.mockImplementation(async ({ documents }: { documents: unknown[] }) => ({
		restored: documents.length,
	}));
	await trash(documents);
	const undo = api.toast.mock.lastCall?.[0].actionProps;
	expect(undo.children).toBe("Undo");
	const trashed = [
		...api.trash.mock.calls.map(([input]) => input),
		...api.trashMany.mock.calls.flatMap(([input]) => input.documents),
	];
	expect(trashed).toHaveLength(_ === "a selection" ? 2 : 1);
	undo.onClick();
	await waitFor(() => expect(api.restoreMany.mock.calls.flatMap(([input]) => input.documents)).toEqual(trashed));
});

// Archive doesn't ask either: its Undo unarchives exactly what went, and the batch archives locked documents too.
it("unarchives a card from the Archive toast's Undo", async () => {
	api.archive.mockResolvedValue({ archived: true });
	api.unarchiveMany.mockResolvedValue({ unarchived: 1 });
	await renderActions(useDocumentActions).archive(document({ isLocked: true }));
	expect(api.archive).toHaveBeenCalledWith({ type: "resume", id: "r1" }, expect.anything());
	const undo = api.toast.mock.lastCall?.[0].actionProps;
	expect(undo.children).toBe("Undo");
	undo.onClick();
	await waitFor(() =>
		expect(api.unarchiveMany).toHaveBeenCalledWith({ documents: [{ type: "resume", id: "r1" }] }, expect.anything()),
	);
});

it("offers no Undo when the document was already archived elsewhere", async () => {
	api.archive.mockResolvedValue({ archived: false });
	await renderActions(useDocumentActions).archive(document());
	const toast = api.toast.mock.lastCall?.[0];
	expect(toast.description).toContain("was already archived");
	expect(toast.actionProps).toBeUndefined();
	expect(api.unarchiveMany).not.toHaveBeenCalled();
});

it("archives a selection in one batch, and its Undo unarchives only what it archived", async () => {
	const documents = [document({ isLocked: true }), document({ type: "letter", id: "l1" })];
	// The server archived only the letter: something else had archived the resume already.
	api.archiveMany.mockResolvedValue({ archived: 1, documents: [{ type: "letter", id: "l1" }] });
	api.unarchiveMany.mockResolvedValue({ unarchived: 1 });
	await renderActions(useBatchActions).archive(documents);
	expect(api.archiveMany).toHaveBeenCalledWith(
		{
			documents: [
				{ type: "resume", id: "r1" },
				{ type: "letter", id: "l1" },
			],
		},
		expect.anything(),
	);
	const undo = api.toast.mock.lastCall?.[0].actionProps;
	expect(undo.children).toBe("Undo");
	undo.onClick();
	// Undo puts back only what this batch archived.
	await waitFor(() =>
		expect(api.unarchiveMany).toHaveBeenCalledWith({ documents: [{ type: "letter", id: "l1" }] }, expect.anything()),
	);
});

// Duplicating is undone by renaming or trashing the copy, so it makes the copy at once and offers Rename (D5).
it("duplicates at once under the suggested name, without asking for one", async () => {
	api.suggestName.mockResolvedValue("Fictional resume 2");
	api.duplicate.mockResolvedValue("r2");
	await renderActions(useDocumentActions).duplicate(document());
	expect(api.duplicate).toHaveBeenCalledWith(
		{ id: "r1", name: "Fictional resume 2", tags: ["design"] },
		expect.anything(),
	);
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(api.toast.mock.lastCall?.[0]).toMatchObject({
		description: "Duplicated “Fictional resume”",
		actionProps: { children: "Rename" },
	});
});

it("refreshes editor and library data but keeps unrelated sidebar data after a rename", async () => {
	const client = getQueryClient();
	const retained = [
		orpc.documents.navigationCounts.key(),
		orpc.applications.navigation.key(),
		orpc.applications.agenda.key(),
		orpc.applications.choices.key(),
		orpc.applications.documentLinks.key(),
		orpc.applications.listSummary.key(),
		orpc.applications.listTrash.key(),
		orpc.career.savedItems.key(),
		["auth"],
		["flags"],
	];
	const refreshed = [
		["documents", "page"],
		["resume", "r1"],
	];
	for (const queryKey of [...retained, ...refreshed]) client.setQueryData(queryKey, {});
	await renderActions(useDocumentActions, client).rename(document(), "Next name");
	for (const queryKey of retained) expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false);
	for (const queryKey of refreshed) expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);
});

it("refreshes a selection just once after every write has settled, even on partial failure", async () => {
	const client = getQueryClient();
	const invalidate = vi.spyOn(client, "invalidateQueries");
	const changed = [{ type: "resume", id: "r500" }];
	api.setLockedMany.mockRejectedValueOnce(new Error("Conflict")).mockResolvedValue({ documents: changed });
	const selection = Array.from({ length: 501 }, (_, index) => document({ id: "r" + index }));
	await renderActions(useBatchActions, client).setLocked(selection, true);
	expect(api.setLockedMany).toHaveBeenCalledTimes(2);
	expect(api.setLockedMany.mock.calls[0]?.[0].documents).toHaveLength(500);
	expect(api.setLockedMany.mock.calls[1]?.[0]).toEqual({ documents: changed, isLocked: true });
	expect(invalidate).toHaveBeenCalledTimes(1);
	api.toast.mock.lastCall?.[0].actionProps.onClick();
	await waitFor(() => expect(api.setLockedMany.mock.lastCall?.[0]).toEqual({ documents: changed, isLocked: false }));
});

function renderActions<T>(hook: () => T, client = new QueryClient()) {
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>
			<ConfirmDialogProvider>{children}</ConfirmDialogProvider>
		</QueryClientProvider>
	);
	return renderHook(hook, { wrapper }).result.current;
}
