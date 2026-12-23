// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { SharePanel } from "./share-panel";
import { useEditorStore } from "@/features/resume/editor/store";
import { getQueryClient } from "@/libs/query/client";

const state = vi.hoisted(() => ({
	resume: { id: "resume", slug: "resume", isPublic: false, isLocked: false, isPrimary: false },
	getLinkTarget: vi.fn(),
	update: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	useRouteContext: () => ({ flags: {}, session: { user: { username: "owner" } } }),
}));
vi.mock("./use-share-origin", () => ({ useShareOrigin: () => "https://example.test" }));
vi.mock("./address-field", () => ({
	AddressField: ({ url }: { url: string }) => <input aria-label="Address" value={url} readOnly />,
}));
vi.mock("./custom-domain-field", () => ({ CustomDomainField: () => null }));
vi.mock("./feedback-links", () => ({ FeedbackLinksSection: () => null }));
vi.mock("@/features/resume/builder/password-dialog", () => ({ ResumePasswordDialog: () => null }));
vi.mock("@/hooks/use-confirm", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@reactive-resume/ui/components/toast", () => ({ toast: { add: vi.fn() } }));
vi.mock("@/features/resume/builder/draft", () => ({
	useCurrentResume: () => state.resume,
	useResumeData: () => ({ metadata: {} }),
	useUpdateResumeData: () => vi.fn(),
	useIsResumeLocked: () => false,
	usePatchResume: () => vi.fn(),
	saveResumeMetadata: (_id: string, write: (revision: Date, options: object) => unknown) => write(new Date(), {}),
}));
vi.mock("@/libs/orpc/client", () => {
	const query = (key: string, data: unknown) => ({
		key: () => [key],
		queryOptions: () => ({ queryKey: [key], queryFn: async () => data }),
	});
	return {
		orpc: {
			documents: { key: () => ["documents"] },
			resume: {
				update: { mutationOptions: (options: object) => options, call: (...args: unknown[]) => state.update(...args) },
				list: query("resumes", []),
				getById: {
					key: () => ["detail"],
					queryKey: ({ input }: { input: { id: string } }) => ["detail", input.id],
				},
				getLinkTarget: {
					key: () => ["primary"],
					queryOptions: () => ({ queryKey: ["primary"], queryFn: state.getLinkTarget }),
				},
				statistics: { getById: query("statistics", {}), getDailyById: query("daily", []) },
			},
			feedback: { list: query("feedback", []) },
			customDomain: { get: query("domain", null) },
		},
	};
});

beforeEach(() => {
	vi.clearAllMocks();
	useEditorStore.getState().reset();
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	state.resume = { id: "resume", slug: "resume", isPublic: false, isLocked: false, isPrimary: false };
	state.getLinkTarget.mockResolvedValue(null);
	state.update.mockImplementation(async (changes) => {
		state.resume = { ...state.resume, ...changes };
		return { ...state.resume, updatedAt: new Date(5678) };
	});
});
afterEach(cleanup);

function mount() {
	const client = getQueryClient();
	const ui = () => (
		<QueryClientProvider client={client}>
			<I18nProvider i18n={i18n}>
				<SharePanel />
			</I18nProvider>
		</QueryClientProvider>
	);
	const view = render(ui());
	return { ...view, client, refresh: () => view.rerender(ui()) };
}

it("shows only Publish until a private resume is published", async () => {
	const view = mount();
	expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
	expect(screen.queryByLabelText("Address")).toBeNull();
	expect(screen.queryByText("Visitors")).toBeNull();
	expect(screen.queryByRole("button", { name: /Privacy and downloads/ })).toBeNull();
	expect(screen.queryByRole("button", { name: /Feedback links/ })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Publish" }));
	await waitFor(() => expect(state.update).toHaveBeenCalledTimes(1));
	view.refresh();
	expect(await screen.findByRole("switch", { name: "Public link" })).toBeChecked();
	expect(screen.getByLabelText("Address")).toBeTruthy();
	state.resume = { ...state.resume, id: "another-resume", isPublic: false };
	view.refresh();
	expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
	expect(screen.queryByLabelText("Address")).toBeNull();
});

it("uses the open primary resume directly and shares a lookup for another short link target", async () => {
	state.resume.isPublic = true;
	state.resume.isPrimary = true;
	state.getLinkTarget.mockResolvedValue({ id: "other", name: "Other CV", isPublic: false });
	const view = mount();
	expect(screen.getByText(/opens this resume/)).toBeTruthy();
	expect(state.getLinkTarget).not.toHaveBeenCalled();

	state.resume = { ...state.resume, isPrimary: false };
	view.refresh();
	expect(await screen.findByText(/opens “Other CV”/)).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: /Short link/ }));
	expect(await screen.findByText(/points to “Other CV”/)).toBeTruthy();
	expect(state.getLinkTarget).toHaveBeenCalledTimes(1);
});

it("keeps the Off switch and address, dims downstream options, and permits republishing", async () => {
	state.resume.isPublic = true;
	const view = mount();
	const address = (screen.getByLabelText("Address") as HTMLInputElement).value;
	fireEvent.click(screen.getByRole("switch", { name: "Public link" }));
	await waitFor(() => expect(state.update).toHaveBeenCalledTimes(1));
	view.refresh();
	expect(screen.getByRole("switch", { name: "Public link" })).not.toBeChecked();
	expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
	expect((screen.getByLabelText("Address") as HTMLInputElement).value).toBe(address);
	expect(screen.getByRole("button", { name: /Privacy and downloads/ }).closest("[inert]")).toBeTruthy();
	fireEvent.click(screen.getByRole("switch", { name: "Public link" }));
	await waitFor(() => expect(state.update).toHaveBeenCalledTimes(2));
	view.refresh();
	expect(screen.getByRole("switch", { name: "Public link" })).toBeChecked();
});

it("keeps the accepted revision and analytics fresh while invalidating displaced primary and library data", async () => {
	state.resume.isPublic = true;
	state.resume.isPrimary = true;
	const { client } = mount();
	client.setQueryData(["detail", "resume"], { updatedAt: new Date(5678) });
	client.setQueryData(["detail", "other"], { updatedAt: new Date(1234) });
	client.setQueryData(["documents"], []);
	client.setQueryData(["resumes"], []);
	fireEvent.click(screen.getByRole("switch", { name: "Public link" }));
	await waitFor(() => expect(client.getQueryState(["documents"])?.isInvalidated).toBe(true));
	expect(client.getQueryState(["detail", "resume"])?.isInvalidated).toBe(false);
	expect(client.getQueryState(["detail", "other"])?.isInvalidated).toBe(true);
	expect(client.getQueryState(["resumes"])?.isInvalidated).toBe(true);
	expect(client.getQueryState(["statistics"])?.isInvalidated).toBe(false);
});

it("revalidates when the draft could not accept a sharing update", async () => {
	state.resume.isPublic = true;
	const { client } = mount();
	client.setQueryData(["detail", "resume"], { updatedAt: new Date(1234) });
	fireEvent.click(screen.getByRole("switch", { name: "Public link" }));
	await waitFor(() => expect(client.getQueryState(["detail", "resume"])?.isInvalidated).toBe(true));
});
