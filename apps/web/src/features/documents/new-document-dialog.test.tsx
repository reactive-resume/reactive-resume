// @vitest-environment happy-dom

import type { Application } from "@/features/applications/types";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Dialog } from "@reactive-resume/ui/components/dialog";
import { NewDocumentDialog } from "./new-document-dialog";
import { applicationsListQueryKey } from "@/features/applications/queries";
import { orpc } from "@/libs/orpc/client";

// Unmocked queries must fail like an offline browser, not reach whatever listens on the test origin.
vi.stubGlobal("fetch", async () => {
	throw new TypeError("Failed to fetch");
});
const navigate = vi.hoisted(() => vi.fn());
const loadJobs = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@/features/applications/queries", async (importOriginal) => {
	const { useQuery } = await import("@tanstack/react-query");
	const queries = await importOriginal<typeof import("@/features/applications/queries")>();
	return {
		...queries,
		useApplicationChoices: (enabled = true) =>
			useQuery({ ...queries.applicationsListQueryOptions(), queryFn: loadJobs, enabled }),
	};
});

function mountDialog(context: "documents" | "letters" | "applications" | "career") {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={queryClient}>
				<Dialog open>
					<NewDocumentDialog data={{ context }} />
				</Dialog>
			</QueryClientProvider>
		</I18nProvider>,
	);
}

it("waits for the letter picker before loading jobs for a blank document", () => {
	loadJobs.mockClear();
	mountDialog("documents");
	expect(loadJobs).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("radio", { name: /^Cover letter/ }));
	expect(loadJobs).toHaveBeenCalledTimes(1);
});

it("explains a missing source resume and offers import or creation when copying directly from an application", () => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const queryClient = new QueryClient({
		defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
	});
	queryClient.setQueryData(orpc.documents.choices.queryKey(), []);
	queryClient.setQueryData(orpc.aiProviders.list.queryKey(), []);
	queryClient.setQueryData(applicationsListQueryKey(), [
		{ id: "application-1", company: "ABOUT YOU", role: "", status: "saved" } as Application,
	]);

	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={queryClient}>
				<Dialog open>
					<NewDocumentDialog data={{ step: "copy", applicationId: "application-1" }} />
				</Dialog>
			</QueryClientProvider>
		</I18nProvider>,
	);

	expect(screen.getByText(/You don't have a resume to copy yet/)).toBeVisible();
	expect(screen.getByRole("button", { name: "Create and open" })).toBeDisabled();
	fireEvent.click(screen.getByRole("button", { name: "Import or create a resume" }));
	expect(screen.getByRole("heading", { name: "New document" })).toBeVisible();
	expect(screen.getByRole("radio", { name: "Blank" })).toBeChecked();
	expect(screen.getByRole("radio", { name: "Import a PDF, Word or JSON file" })).toBeEnabled();
	// With nothing to copy, a copy isn't offered.
	expect(screen.queryByRole("radio", { name: /^A copy of/ })).toBeNull();
});

it("waits for a newly selected job to load before offering an unlinked copy", async () => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
	queryClient.setQueryData(orpc.documents.choices.queryKey(), [
		{
			id: "source",
			type: "resume",
			name: "Resume",
			isLocked: false,
			trashedAt: null,
			updatedAt: new Date(),
			editedAt: new Date(),
			application: null,
		},
	]);
	queryClient.setQueryData(orpc.aiProviders.list.queryKey(), []);
	let finish = (_jobs: Application[]) => {};
	loadJobs.mockImplementation(() => new Promise<Application[]>((resolve) => (finish = resolve)));
	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={queryClient}>
				<Dialog open>
					<NewDocumentDialog data={{ step: "copy", applicationId: "new-job" }} />
				</Dialog>
			</QueryClientProvider>
		</I18nProvider>,
	);
	expect(screen.getByRole("button", { name: "Create and open" })).toBeDisabled();
	await act(async () =>
		finish([{ id: "new-job", company: "Example", role: "Engineer", status: "saved" } as Application]),
	);
	expect(await screen.findByRole("radio", { name: "Example · Engineer" })).toBeChecked();
	expect(screen.getByRole("button", { name: "Create and open" })).toBeEnabled();
	queryClient.clear();
});

it("routes Save a job from New through Applications' own dialog", () => {
	navigate.mockClear();
	mountDialog("career");
	fireEvent.click(screen.getByRole("button", { name: "Save a job instead" }));
	expect(navigate).toHaveBeenCalledWith({ to: "/dashboard/applications", search: { create: true } });
});
