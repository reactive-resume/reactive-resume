// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApplicationNotes } from "./application-notes";
import { invalidateAccountScope } from "@/libs/auth/account-scope";

const mocks = vi.hoisted(() => ({ update: vi.fn(), invalidate: vi.fn() }));
vi.mock("@/libs/orpc/client", () => ({
	orpc: {
		career: {
			savedItems: {
				queryKey: ({ input }: { input: { applicationId: string } }) => ["savedItems", input.applicationId],
			},
		},
		applications: {
			key: () => ["applications"],
			update: { mutationOptions: ({ meta }: { meta: unknown }) => ({ mutationFn: mocks.update, meta }) },
			list: { key: () => ["applications", "list"] },
			listSummary: { key: () => ["applications", "summary"] },
			agenda: { key: () => ["applications", "agenda"] },
			choices: { key: () => ["applications", "choices"] },
			documentLinks: { key: () => ["applications", "links"] },
			priorNoResponse: { key: () => ["applications", "prior"] },
			getById: { queryKey: ({ input }: { input: { id: string } }) => ["application", input.id] },
		},
	},
}));
vi.mock("../use-application-actions", () => ({ useInvalidateApplications: () => mocks.invalidate }));
vi.mock("@reactive-resume/ui/components/toast", () => ({ toast: { add: vi.fn() } }));

afterEach(() => {
	vi.resetAllMocks();
	sessionStorage.clear();
	localStorage.clear();
});
vi.mock("@tanstack/react-router", () => ({ useRouteContext: () => ({ session: { user: { id: "notes-owner" } } }) }));

/** Types and leaves the field: leaving saves at once, so no test waits out the 800 ms typing pause. */
function type(value: string) {
	const field = screen.getByRole("textbox", { name: "Notes" });
	fireEvent.change(field, { target: { value } });
	fireEvent.blur(field);
}

function open(id: string, client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })) {
	i18n.load("en", {});
	i18n.activate("en");
	const notes = client.getQueryData<{ notes: string }>(["application", id])?.notes ?? "Saved";
	return render(
		<QueryClientProvider client={client}>
			<I18nProvider i18n={i18n}>
				<ApplicationNotes application={{ id, notes }} />
			</I18nProvider>
		</QueryClientProvider>,
	);
}

it("retains a failed note across closing and reopening, then retries it", async () => {
	mocks.update.mockRejectedValue(new Error("offline"));
	const view = open("failed-notes");
	type("Keep this draft");
	await waitFor(() => expect(mocks.update).toHaveBeenCalled());
	await act(async () => {
		view.unmount();
	});
	// Only the retry may count: the failed call already carried the same text.
	mocks.update.mockReset().mockResolvedValue({});
	open("failed-notes");
	expect((screen.getByRole("textbox", { name: "Notes" }) as HTMLTextAreaElement).value).toBe("Keep this draft");
	// A recovered draft waits for the user: leaving the field must not replay it over newer server notes.
	await act(async () => {
		fireEvent.blur(screen.getByRole("textbox", { name: "Notes" }));
	});
	expect(mocks.update).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Save recovered draft" }));
	fireEvent.blur(screen.getByRole("textbox", { name: "Notes" }));
	await waitFor(() =>
		expect(mocks.update).toHaveBeenCalledWith({ id: "failed-notes", notes: "Keep this draft" }, expect.anything()),
	);
});

it("uses the saved snapshot on reopen and marks ordered lists stale without refetching", async () => {
	const saved = { id: "acknowledged-notes", notes: "Acknowledged draft", replyVersion: "new", updatedAt: new Date() };
	mocks.update.mockResolvedValue(saved);
	const client = new QueryClient();
	const key = ["application", saved.id];
	client.setQueryData(key, { notes: "Saved", replyVersion: "old" });
	client.setQueryData(["applications", "summary", { includeInitialDetails: 3 }], []);
	client.setQueryData(["application", "other"], { notes: "Other" });
	const refresh = vi.spyOn(client, "refetchQueries");
	const view = open("acknowledged-notes", client);
	type("Acknowledged draft");
	await waitFor(() => expect(client.getQueryData(key)).toEqual(saved));
	expect(client.getMutationCache().getAll()[0]?.meta?.noInvalidate).toBe(true);
	expect(client.getQueryState(["applications", "summary", { includeInitialDetails: 3 }])?.isInvalidated).toBe(true);
	expect(client.getQueryState(["application", "other"])?.isInvalidated).toBe(false);
	expect(mocks.invalidate).not.toHaveBeenCalled();
	expect(refresh).not.toHaveBeenCalled();
	view.unmount();
	open("acknowledged-notes", client);
	expect(screen.getByRole("textbox", { name: "Notes" })).toHaveValue("Acknowledged draft");
});

it.each([
	{ kind: "answers", outdated: false, refresh: false },
	{ kind: "fit", outdated: true, refresh: false },
	{ kind: "fit", outdated: false, refresh: true },
])(
	"refreshes only a generated item whose outdated badge can change ($kind, $outdated)",
	async ({ kind, outdated, refresh }) => {
		const id = "items";
		const client = new QueryClient();
		client.setQueryData(["application", id], { id, notes: "Saved" });
		client.setQueryData(["savedItems", id], [{ data: { kind }, outdated }]);
		client.setQueryData(["savedItems", "other"], [{ data: { kind }, outdated }]);
		mocks.update.mockResolvedValue({ id, notes: "New" });
		open(id, client);
		type("New");
		await waitFor(() => expect(client.getQueryData(["application", id])).toMatchObject({ notes: "New" }));
		expect(client.getQueryState(["savedItems", id])?.isInvalidated).toBe(refresh);
		expect(client.getQueryState(["savedItems", "other"])?.isInvalidated).toBe(false);
	},
);

it.each(["concurrent edit", "account change"])("does not overwrite a %s with a delayed save", async (race) => {
	const client = new QueryClient();
	const id = "delayed-notes";
	const key = ["application", id];
	client.setQueryData(key, { notes: "Saved", replyVersion: "old" });
	let finish: (value: unknown) => void = vi.fn();
	mocks.update.mockReturnValueOnce(
		new Promise<unknown>((resolve) => {
			finish = resolve;
		}),
	);
	open(id, client);
	type("Earlier edit");
	await waitFor(() => expect(mocks.update).toHaveBeenCalledOnce());
	if (race === "account change") invalidateAccountScope();
	const current = { notes: "Later edit", replyVersion: "latest" };
	client.setQueryData(key, current);
	await act(async () => {
		finish({ id, notes: "Earlier edit", replyVersion: "earlier" });
	});
	await waitFor(() => expect(client.isMutating()).toBe(0));
	expect(client.getQueryData(key)).toEqual(current);
	if (race === "account change") expect(mocks.invalidate).not.toHaveBeenCalled();
	else expect(mocks.invalidate).toHaveBeenCalledWith(id);
});

it("serializes note saves so a delayed response cannot overwrite newer text", async () => {
	let resolve: (value: unknown) => void = vi.fn();
	const first = new Promise<unknown>((accept) => {
		resolve = accept;
	});
	mocks.update.mockReturnValueOnce(first).mockResolvedValue({});
	const view = open("ordered-notes");
	type("First");
	await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
	fireEvent.change(screen.getByRole("textbox", { name: "Notes" }), { target: { value: "Second" } });
	await act(async () => {
		view.unmount();
	});
	expect(mocks.update).toHaveBeenCalledTimes(1);
	await act(async () => {
		resolve({});
	});
	await waitFor(() =>
		expect(mocks.update).toHaveBeenLastCalledWith({ id: "ordered-notes", notes: "Second" }, expect.anything()),
	);
});

it("still saves notes when the browser refuses a recovery copy", async () => {
	const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
		throw new DOMException("Storage denied", "QuotaExceededError");
	});
	try {
		mocks.update.mockResolvedValue({});
		open("denied-storage");
		type("Save despite denied recovery");
		expect(screen.getByText(/could not keep a recovery copy/)).toBeTruthy();
		await waitFor(() =>
			expect(mocks.update).toHaveBeenCalledWith(
				{ id: "denied-storage", notes: "Save despite denied recovery" },
				expect.anything(),
			),
		);
	} finally {
		setItem.mockRestore();
	}
});
