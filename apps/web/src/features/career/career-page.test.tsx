// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
	start: vi.fn(async () => ({ id: "thread-1" })),
	send: vi.fn(async function* () {
		yield 'data: {"type":"start","messageId":"reply"}\n\n';
		yield 'data: {"type":"finish"}\n\n';
	}),
	navigate: vi.fn(),
	webSearch: true,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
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
		streamClient: { agent: { messages: { send: mocks.send } } },
		orpc: {
			agent: {
				threads: {
					list: {
						key: () => ["threads"],
						queryKey: () => ["threads"],
						queryOptions: () =>
							query("threads", () => [
								{ id: "thread-1", scope: "career", aiProviderId: "provider-1", title: "New conversation" },
							]),
					},
					coachHistory: { queryOptions: () => query("coach-history", () => ({ interrupted: [] })) },
					get: { queryOptions: () => query("thread", () => ({ messages: [], thread: {}, interrupted: [] })) },
				},
			},
			documents: { choices: { queryOptions: () => query("documents", () => []) } },
			webAccess: {
				status: {
					key: () => ["web-access"],
					queryOptions: () => query("web-access", () => ({ search: mocks.webSearch })),
				},
			},
			ai: {
				capabilities: {
					queryOptions: () => query("capabilities", () => ({ nativeWebSearch: 0 })),
				},
			},
			career: {
				knowledgeSummary: {
					key: () => ["summary"],
					queryOptions: () =>
						query("summary", () => ({
							factCount: 2,
							activeCount: 1,
							storyCount: 1,
							hasPendingRoles: false,
							active: [{ id: "first-fact" }],
							stories: [{ id: "first-story" }],
						})),
				},
				factList: { queryOptions: () => query("facts", () => []) },
				coachFacts: { queryOptions: () => query("coachFacts", () => []) },
				facts: { key: () => ["facts"], queryOptions: () => query("facts", () => []) },
				stories: { key: () => ["stories"], queryOptions: () => query("stories", () => []) },
				profile: { queryOptions: () => query("profile", () => ({ memoryMode: "off" })) },
			},
		},
	};
});
vi.mock("@/features/applications/queries", () => ({
	useApplicationAgenda: () => ({ data: { items: [] } }),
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
			hasUsableProvider: true,
			isLoading: false,
		}),
	};
});

import { CoachInvitation } from "./career-page";
import { CoachPage } from "./coach";
import { dropPrompt, takePrompt } from "./coach-thread";

function mount() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const wrap = (children: ReactNode) => (
		<QueryClientProvider client={queryClient}>
			<I18nProvider i18n={i18n}>{children}</I18nProvider>
		</QueryClientProvider>
	);
	const view = render(wrap(<CoachInvitation />));
	return () => view.rerender(wrap(<CoachPage conversationId="thread-1" offerIds={[]} />));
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
	dropPrompt("thread-1");
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it("sends the selected context exactly once when storage is unavailable and conversations are still loading", async () => {
	const openThread = mount();
	vi.stubGlobal("localStorage", {
		getItem: () => null,
		setItem: () => {
			throw new Error("Storage unavailable");
		},
	});
	fireEvent.click(await screen.findByRole("button", { name: "Web research", pressed: false }));
	fireEvent.click(screen.getByRole("button", { name: "Knowledge", pressed: true }));
	fireEvent.click(screen.getByRole("button", { name: "Applications", pressed: true }));
	expect(screen.queryByText(/The coach can see your applications/)).toBeNull();
	await send("Find public openings");
	expect(localStorage.getItem("career-context:thread-1")).toBeNull();
	openThread();
	await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1), { timeout: 2500 });
	expect(mocks.send).toHaveBeenCalledWith(
		expect.objectContaining({
			threadId: "thread-1",
			context: expect.objectContaining({ web: true, application: false, memory: false }),
			message: expect.objectContaining({ role: "user", parts: [{ type: "text", text: "Find public openings" }] }),
		}),
		expect.anything(),
	);
	expect(takePrompt("thread-1")).toBeUndefined();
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
	expect(takePrompt("thread-1")?.used.context).toMatchObject({
		web: false,
		facts: ["first-fact"],
		stories: ["first-story"],
	});
});

it("offers to set up web research when no search service is connected", async () => {
	mocks.webSearch = false;
	mount();
	expect(await screen.findByText("Web research · Set up")).toBeVisible();
});

it("uses only the selected sources before and after an ordinary first message", async () => {
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={queryClient}>
			<I18nProvider i18n={i18n}>
				<CoachPage conversationId={undefined} offerIds={[]} />
			</I18nProvider>
		</QueryClientProvider>,
	);
	expect(await screen.findByRole("button", { name: /Knowledge · 2 facts/ })).toBeVisible();
	expect(queryClient.getQueryState(["facts"])).toBeUndefined();
	expect(queryClient.getQueryState(["stories"])).toBeUndefined();
	expect(queryClient.getQueryData(["facts"])).toBeUndefined();
	expect(queryClient.getQueryData(["stories"])).toBeUndefined();
	expect(queryClient.getQueryData(["facts", "coach"])).toBeUndefined();

	await send("Where should I start?");
	await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1), { timeout: 2500 });
	expect(mocks.send).toHaveBeenCalledWith(
		expect.objectContaining({
			message: expect.objectContaining({
				metadata: { context: expect.objectContaining({ facts: ["first-fact"], stories: ["first-story"] }) },
			}),
		}),
		expect.anything(),
	);
	expect(queryClient.getQueryData(["facts", "coach"])).toBeUndefined();
	expect(queryClient.getQueryData(["facts"])).toBeUndefined();
	expect(queryClient.getQueryData(["stories"])).toBeUndefined();
});
