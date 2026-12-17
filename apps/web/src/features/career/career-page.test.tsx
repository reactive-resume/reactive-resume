// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
	start: vi.fn(async () => ({ id: "thread-1" })),
	navigate: vi.fn(),
	webSearch: true,
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
	createLink: (component: unknown) => component,
	useNavigate: () => mocks.navigate,
	useRouteContext: () => ({
		session: { user: { id: "test-user", timezone: "UTC" } },
	}),
}));
vi.mock("@/libs/orpc/client", () => {
	const query = (key: string, data: () => unknown) => ({
		queryKey: [key],
		queryFn: async () => data(),
	});
	return {
		client: { agent: { threads: { start: mocks.start } } },
		orpc: {
			webAccess: {
				status: {
					queryOptions: () => query("web-access", () => ({ search: mocks.webSearch })),
				},
			},
			ai: {
				capabilities: {
					queryOptions: () => query("capabilities", () => ({ nativeWebSearch: 0 })),
				},
			},
			career: {
				facts: { queryOptions: () => query("facts", () => []) },
				stories: { queryOptions: () => query("stories", () => []) },
				opportunities: { queryOptions: () => query("opportunities", () => []) },
			},
		},
	};
});
vi.mock("@/features/applications/queries", () => ({
	applicationsListQueryOptions: () => ({
		queryKey: ["applications"],
		queryFn: async () => [],
	}),
}));
vi.mock("./needs-you", () => ({
	useApplicationsNeedingAttention: () => ({ attention: [] }),
}));
vi.mock("@/features/settings/integrations/hooks/use-has-usable-ai-provider", () => {
	const provider = {
		id: "provider-1",
		label: "OpenAI",
		provider: "openai",
		enabled: true,
	};
	return {
		useHasUsableAiProvider: () => ({
			usableProviders: [provider],
			providers: [provider],
			isLoading: false,
		}),
	};
});

import { CoachInvitation } from "./career-page";
import { takePrompt } from "./coach-thread";

function mount() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={queryClient}>
			<I18nProvider i18n={i18n}>
				<CoachInvitation />
			</I18nProvider>
		</QueryClientProvider>,
	);
}

async function send(text: string) {
	const input = screen.getByRole("textbox", { name: "Message the coach" });
	await waitFor(() => expect(input).toBeEnabled());
	fireEvent.change(input, { target: { value: text } });
	fireEvent.click(screen.getByRole("button", { name: "Send" }));
	await waitFor(() => expect(mocks.navigate).toHaveBeenCalled());
}

const storedContext = () =>
	JSON.parse(localStorage.getItem("career-context:thread-1") ?? "{}") as {
		web?: boolean;
	};

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
	mocks.webSearch = true;
	localStorage.clear();
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

it("lets the first message sent from Career use web research", async () => {
	mount();
	fireEvent.click(await screen.findByRole("button", { name: "Web research", pressed: false }));
	await send("Which companies are hiring?");
	expect(storedContext().web).toBe(true);
	expect(takePrompt("thread-1")?.used.context.web).toBe(true);
});

it("keeps web research off by default for the first message", async () => {
	mount();
	await screen.findByRole("button", { name: "Web research", pressed: false });
	await send("Hello");
	expect(storedContext().web).toBe(false);
	expect(takePrompt("thread-1")?.used.context.web).toBe(false);
});

it("offers to set up web research when no search service is connected", async () => {
	mocks.webSearch = false;
	mount();
	expect(await screen.findByText("Web research · Set up")).toBeVisible();
});
