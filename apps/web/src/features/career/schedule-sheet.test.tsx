// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
	save: vi.fn(async (_input: unknown) => ({})),
	profile: { targetRoles: [] as string[], locations: [] as string[] },
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useRouteContext: () => ({
		session: { user: { id: "test-user", timezone: "UTC" } },
		flags: { careerSchedulingEnabled: true },
	}),
}));
vi.mock("@/libs/orpc/client", () => {
	const query = (key: string, data: () => unknown) => ({
		queryOptions: () => ({ queryKey: [key], queryFn: async () => data() }),
	});
	return {
		orpc: {
			career: {
				schedules: query("schedules", () => [
					{
						id: "saved",
						kind: "discovery",
						query: "Product designer · UX designer · Berlin · Lisbon",
						intervalDays: 7,
						nextRunAt: new Date("2099-01-05T08:00:00Z"),
						timezone: "UTC",
						enabled: true,
						email: false,
						interviewId: null,
						applicationId: null,
						aiProviderId: null,
						lead: null,
					},
				]),
				profile: query("profile", () => mocks.profile),
				knowledgeSummary: query("summary", () => ({ activeCount: 0, storyCount: 0 })),
			},
			webAccess: { status: query("web-access", () => ({ search: true, provider: "tavily" })) },
		},
	};
});
vi.mock("./schedule-mutations", () => ({ saveScheduleOptions: () => ({ mutationFn: mocks.save }) }));
vi.mock("@/features/applications/queries", () => ({
	useApplicationAgenda: () => ({ data: { items: [] } }),
	applicationDetailQueryOptions: () => ({ queryKey: ["application"], queryFn: async () => null }),
}));
vi.mock("@/features/settings/integrations/hooks/use-has-usable-ai-provider", () => ({
	useHasUsableAiProvider: () => ({ usableProviders: [], isLoading: false }),
}));
vi.mock("@/features/assistant/provider-setup", () => ({ SetUpAi: () => null }));
vi.mock("@/features/settings/ai/web-access", () => ({ SetUpWebAccess: () => null }));

import { ScheduleSheet } from "./schedule-sheet";

const OTHERS = /only your first target role and place.*add another schedule/;

async function open(schedule: string) {
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<I18nProvider i18n={i18n}>
				<ScheduleSheet schedule={schedule} onScheduleChange={vi.fn()} onDelete={vi.fn()} />
			</I18nProvider>
		</QueryClientProvider>,
	);
	return screen.findByRole<HTMLInputElement>("textbox", { name: "Look for" });
}

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
	mocks.profile = { targetRoles: ["Product designer", "UX designer", "Design lead"], locations: ["Berlin", "Lisbon"] };
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

it("starts a new schedule with one editable search and says the other preferences are not in it", async () => {
	const field = await open("new");
	expect(field).toHaveValue("Product designer Berlin");
	expect(field).toHaveAccessibleDescription(OTHERS);
	fireEvent.change(field, { target: { value: "Design lead Lisbon" } });
	fireEvent.click(screen.getByRole("button", { name: "Save schedule" }));
	await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
	expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({ kind: "discovery", query: "Design lead Lisbon" });
});

it("does not mention other preferences when the search covers them all", async () => {
	mocks.profile = { targetRoles: ["Product designer"], locations: ["Berlin"] };
	const field = await open("new");
	expect(field).toHaveValue("Product designer Berlin");
	expect(field).not.toHaveAccessibleDescription(OTHERS);
});

it("keeps a saved schedule's query when it is opened and saved again", async () => {
	const field = await open("saved");
	expect(field).toHaveValue("Product designer · UX designer · Berlin · Lisbon");
	expect(field).not.toHaveAccessibleDescription(OTHERS);
	fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
	await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
	expect(mocks.save.mock.calls[0]?.[0]).toMatchObject({
		id: "saved",
		query: "Product designer · UX designer · Berlin · Lisbon",
	});
});
