// @vitest-environment happy-dom
import type { UIMessage } from "ai";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
	send: vi.fn(),
	resume: vi.fn(),
	stop: vi.fn(),
	saveFact: vi.fn(),
	updateFact: vi.fn(),
	readFacts: vi.fn(async (): Promise<unknown[]> => []),
	readStories: vi.fn(async (): Promise<unknown[]> => []),
	thread: vi.fn(async () => ({
		history: { cutoffAt: null as Date | null, withheld: [] as string[] },
		interrupted: [] as string[],
	})),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	Link: () => null,
	createLink: (component: unknown) => component,
	useNavigate: () => vi.fn(),
	useRouteContext: () => ({ session: { user: { id: "test-user", timezone: "UTC" } } }),
}));
vi.mock("@/libs/orpc/client", () => ({
	streamClient: { agent: { messages: { send: mocks.send, resume: mocks.resume } } },
	client: {
		agent: {
			attachments: { create: vi.fn() },
			messages: { stop: mocks.stop },
			// The saved copy after Stop is the browser suites' job; here the read fails and the local transcript stays.
			threads: { get: async () => Promise.reject(new Error("Offline")) },
		},
		career: { saveFact: mocks.saveFact, updateFact: mocks.updateFact, forgetFact: vi.fn() },
	},
	orpc: {
		webAccess: {
			status: {
				key: () => ["web-access"],
				queryOptions: () => ({
					queryKey: ["web-access"],
					queryFn: async () => ({ provider: "firecrawl", managed: false, searxng: false }),
				}),
			},
		},
		agent: {
			threads: {
				list: { key: () => ["threads"] },
				coachHistory: { queryOptions: () => ({ queryKey: ["coach-history"], queryFn: mocks.thread }) },
				get: {
					queryOptions: ({ input }: { input: { id: string } }) => ({
						queryKey: ["thread", input.id],
						queryFn: () => {
							throw new Error("Transcript should not be refetched for a history check");
						},
					}),
				},
			},
		},
		documents: { choices: { queryOptions: () => ({ queryKey: ["documents"], queryFn: async () => [] }) } },
		career: {
			knowledgeSummary: { key: () => ["summary"] },
			facts: { key: () => ["facts"], queryOptions: () => ({ queryKey: ["facts"], queryFn: async () => [] }) },
			factList: { queryOptions: () => ({ queryKey: ["facts"], queryFn: async () => [] }) },
			coachFacts: { queryOptions: () => ({ queryKey: ["coach-facts"], queryFn: mocks.readFacts }) },
			stories: { key: () => ["stories"], queryOptions: () => ({ queryKey: ["stories"], queryFn: mocks.readStories }) },
			profile: { queryOptions: () => ({ queryKey: ["profile"], queryFn: async () => ({ memoryMode: "off" }) }) },
		},
	},
}));

import { ChatView } from "./coach-chat";
import { Composer } from "./coach-thread";
import { QuestionCard } from "@/features/assistant/question-card";
import { useAssistantChat } from "@/features/assistant/use-assistant-chat";
import { setAccountScope } from "@/libs/auth/account-scope";

const knowledge = {
	hasEditableResume: undefined as boolean | undefined,
	loaded: true,
	updatedAt: 0,
	isPending: false,
	isError: false,
	retry: vi.fn(),
	all: [],
	active: [],
	kept: 0,
	storyCount: 0,
	stories: [],
	allStories: [],
};
const input = { question: "Which office?", choices: ["Berlin", "London"] };
const question = (state = "input-available", extra: Record<string, unknown> = {}) => ({
	type: "tool-ask_user_question",
	toolCallId: "q-1",
	state,
	input,
	...extra,
});
const assistant = (part = question(), id = "a-1"): UIMessage => ({ id, role: "assistant", parts: [part] }) as UIMessage;
const textMessage = (text: string, id = "a-2"): UIMessage =>
	({ id, role: "assistant", parts: [{ type: "text", text, state: "done" }] }) as UIMessage;
const userMessage = (text: string, id = "u-2"): UIMessage =>
	({ id, role: "user", parts: [{ type: "text", text }] }) as UIMessage;

const frame = (chunk: object) => `data: ${JSON.stringify(chunk)}\n\n`;
async function* reply(id = "a-1") {
	for (const chunk of [
		{ type: "start", messageId: id },
		{ type: "start-step" },
		{ type: "text-start", id: "text-1" },
		{ type: "text-delta", id: "text-1", delta: "Continued with your answer." },
		{ type: "text-end", id: "text-1" },
		{ type: "finish-step" },
		{ type: "finish", finishReason: "stop" },
	])
		yield frame(chunk);
}

type ToolPart = UIMessage["parts"][number] & {
	toolCallId?: string;
	state?: string;
	output?: unknown;
};

/** Persist a question answer like the server's merge, so mounts can round-trip through serialized data. */
function answer(stored: UIMessage, incoming: UIMessage): UIMessage {
	const answered = (incoming.parts as ToolPart[]).find(
		(part) => part.type === "tool-ask_user_question" && part.state === "output-available",
	);
	if (!answered) return stored;
	return {
		...stored,
		parts: (stored.parts as ToolPart[]).map((part) =>
			part.type === "tool-ask_user_question" && part.toolCallId === answered.toolCallId
				? { ...part, state: "output-available", output: answered.output }
				: part,
		) as UIMessage["parts"],
	};
}

function mount(
	messages: UIMessage[],
	applicationId: string | null = null,
	activeRun = false,
	knowledgeState: typeof knowledge = knowledge,
	client = new QueryClient(),
) {
	return render(
		<QueryClientProvider client={client}>
			<I18nProvider i18n={i18n}>
				<ChatView
					threadId="thread-1"
					knowledge={knowledgeState}
					context={{ document: false, posting: false, memory: true }}
					connection="Local"
					onChangeConnection={() => {}}
					header={() => null}
					empty={() => null}
					privacy={() => null}
					placeholder="Ask coach"
					variant="page"
					createThread={async () => "thread-1"}
					onThreadCreated={() => {}}
					applicationId={applicationId}
					prompt={null}
					onPromptSent={() => {}}
					initialMessages={messages}
					activeRun={activeRun}
					readOnly={false}
				/>
			</I18nProvider>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	setAccountScope("coach-account");
	vi.clearAllMocks();
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	mocks.send.mockImplementation(async () => reply());
});
afterEach(cleanup);

it("uses the availability flag until an answer's menu gains focus", async () => {
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
	const messages = [textMessage("Example", "answer")];
	const absent = mount(messages, null, false, { ...knowledge, hasEditableResume: false }, client);
	expect(screen.queryByRole("button", { name: "Add to resume" })).toBeNull();
	absent.unmount();
	const view = mount(messages, null, false, { ...knowledge, hasEditableResume: true }, client);
	const trigger = screen.getByRole("button", { name: "Add to resume" });
	expect(client.getQueryState(["documents"])?.dataUpdatedAt ?? 0).toBe(0);
	fireEvent.mouseEnter(trigger);
	expect(client.getQueryState(["documents"])?.dataUpdatedAt ?? 0).toBe(0);
	fireEvent.focus(trigger);
	await waitFor(() => expect(client.getQueryData(["documents"])).toEqual([]));
	fireEvent.click(trigger);
	expect(await screen.findByText("No results found.")).toBeTruthy();
	view.unmount();
	client.clear();
});

it("falls back to one shared resume list when the summary is unavailable, and skips it before any answer", async () => {
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
	const empty = mount([userMessage("My question")], null, false, knowledge, client);
	expect(client.getQueryState(["documents"])?.dataUpdatedAt ?? 0).toBe(0);
	empty.unmount();
	client.setQueryData(
		["documents"],
		[
			{ type: "resume", id: "one", name: "Available", isLocked: false },
			{ type: "resume", id: "locked", name: "Locked", isLocked: true },
			{ type: "letter", id: "letter", name: "Letter", isLocked: false },
		],
	);
	const answers = Array.from({ length: 12 }, (_, i) => textMessage("Example", `a-${i}`));
	const view = mount(answers, null, false, knowledge, client);
	expect(screen.getAllByRole("button", { name: "Add to resume" })).toHaveLength(12);
	const query = client.getQueryCache().find({ queryKey: ["documents"] });
	expect(query?.getObserversCount()).toBe(1);
	view.unmount();
	expect(query?.getObserversCount()).toBe(0);
	client.clear();
});

it("collapses repeated sources across consecutive answers and resets after a question with no recorded context", () => {
	const asked = (id: string) =>
		({
			...userMessage("My question", id),
			metadata: { context: { facts: ["fact-one"], stories: [] } },
		}) as UIMessage;
	mount([
		asked("q1"),
		textMessage("First", "a1"),
		textMessage("Another", "a2"),
		asked("q2"),
		textMessage("Same sources", "a3"),
		userMessage("No metadata", "q3"),
		textMessage("Nothing shared", "a4"),
		asked("q4"),
		textMessage("Different sources", "a5"),
	]);
	const repeats = screen.getAllByRole("button", { name: "What was sent" });
	expect(repeats).toHaveLength(2);
	expect(screen.getAllByRole("button", { name: "1 fact" })).toHaveLength(2);
	fireEvent.click(repeats[0] as HTMLElement);
	expect(screen.getAllByRole("button", { name: "1 fact" })).toHaveLength(3);
});

it("answers, continues, persists and restores a choice", async () => {
	let persisted = assistant();
	mocks.send.mockImplementation(async ({ message }: { message: UIMessage }) => {
		persisted = answer(persisted, message);
		return reply();
	});
	const view = mount([persisted]);
	fireEvent.click(screen.getByRole("button", { name: "London" }));
	await screen.findByText("Continued with your answer.");
	expect(mocks.send).toHaveBeenCalledTimes(1);
	expect(mocks.send.mock.calls[0]?.[0].message.id).toBe("a-1");
	expect(screen.getByText("You answered: London")).toBeDefined();
	expect(persisted.parts[0]).toMatchObject({ state: "output-available", output: "London" });
	view.unmount();
	mount([persisted]);
	expect(screen.getByText("You answered: London")).toBeDefined();
	expect(screen.queryByRole("button", { name: "London" })).toBeNull();
});

it("trims a custom answer before sending it", async () => {
	mount([assistant()]);
	const text = screen.getByLabelText("Answer in your own words");
	fireEvent.change(text, { target: { value: "  Munich  " } });
	fireEvent.submit(text.closest("form") as HTMLFormElement);
	await screen.findByText("You answered: Munich");
	expect(mocks.send.mock.calls[0]?.[0].message.parts[0].output).toBe("Munich");
});

// Was flaky on CI: another test file's account switch reached this worker through Node's process-wide BroadcastChannel
// and fenced the account mid-test. apps/web/vitest.setup.ts now keeps each file's account scope to itself.
it.each(["finished", "account changed"])("refreshes saved web status after a reply: %s", async (outcome) => {
	setAccountScope("web-search-owner");
	const queryClient = new QueryClient();
	queryClient.setQueryData(["web-access"], { search: true });
	let release: (() => void) | undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	mocks.send.mockImplementation(async () => {
		await held;
		return reply();
	});
	const { result } = renderHook(
		() =>
			useAssistantChat({
				threadId: "web-search",
				initialMessages: [],
				resume: false,
				context: { document: false, posting: false },
				onFinish: () => {},
			}),
		{ wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider> },
	);
	let sending: Promise<void> | undefined;
	act(() => {
		sending = result.current.sendMessage({ text: "Find public roles." });
	});
	await waitFor(() => expect(mocks.send).toHaveBeenCalled());
	if (outcome === "account changed") setAccountScope("different-owner");
	await act(async () => {
		release?.();
		await sending;
	});
	if (outcome === "finished")
		await waitFor(() => expect(queryClient.getQueryState(["web-access"])?.isInvalidated).toBe(true));
	else expect(queryClient.getQueryState(["web-access"])?.isInvalidated).toBe(false);
	queryClient.clear();
	setAccountScope(null);
});

it("shows a recorded web failure with in-place repair instead of hiding the failed tool", async () => {
	mount([
		{
			id: "failed-web",
			role: "assistant",
			parts: [
				{
					type: "tool-search_web",
					toolCallId: "search",
					state: "output-error",
					input: { query: "Public roles" },
					errorText: "Web access failed (auth).",
				},
			],
		},
	] as UIMessage[]);
	expect(await screen.findByText(/firecrawl · .*rejected the API key/)).toBeTruthy();
	expect(screen.getByRole("button", { name: "Set up web access" })).toBeTruthy();
});

it("does not offer an old unanswered question as actionable", () => {
	mount([assistant(), userMessage("Never mind, another topic."), textMessage("New reply.")]);
	expect(screen.queryByRole("button", { name: "Berlin" })).toBeNull();
	expect(screen.queryByText("You answered: Berlin")).toBeNull();
	cleanup();
	mount([assistant(), textMessage("New reply.")]);
	expect(screen.queryByRole("button", { name: "Berlin" })).toBeNull();
	expect(mocks.send).not.toHaveBeenCalled();
});

it("shows terminal question states without offering an answer the server cannot merge", () => {
	mount([assistant(question("output-error", { errorText: "Invalid tool input" }))]);
	expect(screen.getByText("This question couldn't be asked. Send a new message to continue.")).toBeDefined();
	expect(screen.queryByRole("button", { name: "Berlin" })).toBeNull();
	expect(mocks.send).not.toHaveBeenCalled();
	cleanup();
	mount([assistant(question("input-streaming"))]);
	expect(screen.getByText("This question didn't finish.")).toBeDefined();
	expect(screen.queryByRole("button", { name: "Berlin" })).toBeNull();
	expect(mocks.send).not.toHaveBeenCalled();
});

it("accepts only the first of two activations before a render", async () => {
	let persisted = assistant();
	mocks.send.mockImplementation(async ({ message }: { message: UIMessage }) => {
		persisted = answer(persisted, message);
		return reply();
	});
	mount([assistant()]);
	const berlin = screen.getByRole("button", { name: "Berlin" });
	const london = screen.getByRole("button", { name: "London" });
	act(() => {
		fireEvent.click(berlin);
		fireEvent.click(london);
	});
	await screen.findByText("You answered: Berlin");
	expect(screen.queryByText("You answered: London")).toBeNull();
	await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
	expect(mocks.send.mock.calls[0]?.[0].message.parts[0].output).toBe("Berlin");
	expect(persisted.parts[0]).toMatchObject({ output: "Berlin" });
});

it("locks the question until a pending active-run resume settles", async () => {
	let release: (() => void) | undefined;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	mocks.resume.mockImplementation(async () => {
		await gate;
		return (async function* () {
			yield frame({ type: "start", messageId: "a-1" });
			yield frame({ type: "tool-input-available", toolCallId: "q-1", toolName: "ask_user_question", input });
			yield frame({ type: "finish", finishReason: "tool-calls" });
		})();
	});
	mount([assistant()], null, true);
	await waitFor(() => expect(mocks.resume).toHaveBeenCalled());
	expect((screen.getByRole("button", { name: "Berlin" }) as HTMLButtonElement).disabled).toBe(true);
	fireEvent.click(screen.getByRole("button", { name: "Berlin" }));
	expect(mocks.send).not.toHaveBeenCalled();
	await act(async () => release?.());
	await waitFor(() =>
		expect((screen.getByRole("button", { name: "Berlin" }) as HTMLButtonElement).disabled).toBe(false),
	);
});

it("aborts a pending resume RPC and unlocks choices when stopped", async () => {
	let signal: AbortSignal | undefined;
	mocks.resume.mockImplementation(
		(_input, options?: { signal?: AbortSignal }) =>
			new Promise((_resolve, reject) => {
				signal = options?.signal;
				signal?.addEventListener("abort", () => reject(signal?.reason), { once: true });
			}),
	);
	mocks.stop.mockResolvedValue(undefined);
	mount([assistant()], null, true);
	await waitFor(() => expect(mocks.resume).toHaveBeenCalled());
	fireEvent.click(screen.getByRole("button", { name: /stop/i }));
	await waitFor(() =>
		expect((screen.getByRole("button", { name: "Berlin" }) as HTMLButtonElement).disabled).toBe(false),
	);
	expect(signal?.aborted).toBe(true);
});

it("keeps a newer resume locked when a superseded request settles late", async () => {
	const release: Array<() => void> = [];
	// A response can arrive after cancellation; it must not clear the newer request's busy state.
	mocks.resume.mockImplementation(() => new Promise((resolve) => release.push(() => resolve(reply()))));
	const queryClient = new QueryClient();
	const { result } = renderHook(
		() =>
			useAssistantChat({
				threadId: "overlapping-resumes",
				initialMessages: [assistant()],
				resume: false,
				context: { document: false, posting: false, memory: true },
				onFinish: () => {},
			}),
		{ wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider> },
	);
	let first: Promise<void> | undefined;
	let second: Promise<void> | undefined;
	act(() => {
		first = result.current.resumeStream();
	});
	await waitFor(() => expect(mocks.resume).toHaveBeenCalledTimes(1));
	act(() => {
		second = result.current.resumeStream();
	});
	await waitFor(() => expect(mocks.resume).toHaveBeenCalledTimes(2));
	await act(async () => {
		release[0]?.();
		await first;
	});
	expect(result.current.resuming).toBe(true);
	await act(async () => {
		release[1]?.();
		await second;
	});
	expect(result.current.resuming).toBe(false);
});

it("retries a failed continuation with the same persisted answer", async () => {
	let persisted = assistant();
	let attempt = 0;
	mocks.send.mockImplementation(async ({ message }: { message: UIMessage }) => {
		persisted = answer(persisted, message);
		attempt += 1;
		if (attempt === 1)
			return (async function* () {
				yield frame({ type: "start", messageId: "a-1" });
				yield frame({ type: "error", errorText: "Provider unavailable." });
			})();
		return reply();
	});
	mount([persisted]);
	fireEvent.click(screen.getByRole("button", { name: "Berlin" }));
	await screen.findByRole("alert");
	expect(screen.getByRole("alert").textContent).toContain("Provider unavailable");
	expect(persisted.parts[0]).toMatchObject({ state: "output-available", output: "Berlin" });
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	await screen.findByText("Continued with your answer.");
	expect(mocks.send).toHaveBeenCalledTimes(2);
});

it("keeps the card visible but inert while busy or read-only", () => {
	const onAnswer = vi.fn();
	const view = render(
		<I18nProvider i18n={i18n}>
			<QuestionCard part={question()} readOnly={false} busy onAnswer={onAnswer} />
		</I18nProvider>,
	);
	expect((screen.getByRole("button", { name: "Berlin" }) as HTMLButtonElement).disabled).toBe(true);
	const inputElement = screen.getByLabelText("Answer in your own words");
	fireEvent.change(inputElement, { target: { value: "  " } });
	fireEvent.submit(inputElement.closest("form") as HTMLFormElement);
	expect(onAnswer).not.toHaveBeenCalled();
	view.rerender(
		<I18nProvider i18n={i18n}>
			<QuestionCard part={question()} readOnly onAnswer={onAnswer} />
		</I18nProvider>,
	);
	expect(screen.queryByRole("button", { name: "Berlin" })).toBeNull();
	view.rerender(
		<I18nProvider i18n={i18n}>
			<QuestionCard part={question("input-streaming")} readOnly={false} busy onAnswer={onAnswer} />
		</I18nProvider>,
	);
	expect(screen.queryByText("This question didn't finish.")).toBeNull();
});

it("marks a reply that ended early after a reopen, without crediting Knowledge to an empty one", async () => {
	const used = {
		context: { facts: ["f-1"], stories: [], preferences: true, applications: false, offers: [], web: false },
	};
	const asked = { ...userMessage("Answer slowly please."), metadata: used } as UIMessage;
	mocks.thread.mockResolvedValue({ history: { cutoffAt: null, withheld: [] }, interrupted: ["a-2"] });
	const view = mount([asked, { id: "a-2", role: "assistant", parts: [] } as UIMessage]);
	await screen.findByText("Stopped before answering.");
	expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
	expect(screen.queryByText("Sent")).toBeNull();
	view.unmount();
	mount([asked, textMessage("word0 word1 word27")]);
	await screen.findByText("Stopped before the answer finished.");
	fireEvent.click(screen.getByRole("button", { name: "Continue" }));
	await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
	expect(mocks.send.mock.calls[0]?.[0].message).toMatchObject({
		role: "user",
		parts: [{ type: "text", text: "Continue" }],
	});
});

it("says which messages Knowledge changes hold back, as the server names them", async () => {
	mocks.thread.mockResolvedValue({
		history: { cutoffAt: new Date("2026-10-30T10:00:00Z"), withheld: ["u-2", "a-2"] },
		interrupted: [],
	});
	mount([userMessage("My code word is PELICAN-42."), textMessage("Noted."), userMessage("What was it?", "u-3")]);
	await screen.findByText(/Messages above aren't sent to the AI anymore/);
});

it("remembers a message only after the user reviews it, in Never mode, without asking the AI", async () => {
	mocks.saveFact.mockResolvedValue({ id: "fact-1" });
	mount([userMessage("I mentored three junior designers; two were promoted.", "u-9")], "application-1");
	fireEvent.click(screen.getByRole("button", { name: "Remember" }));
	const field = screen.getByRole("textbox", { name: "Remember as a fact in Knowledge" });
	fireEvent.change(field, { target: { value: "Mentored three junior designers" } });
	fireEvent.click(screen.getAllByRole("button", { name: "Remember" }).at(-1) as HTMLElement);
	await screen.findByText("Added to Knowledge.");
	expect(mocks.saveFact).toHaveBeenCalledWith(
		{
			applicationId: "application-1",
			text: "Mentored three junior designers",
			category: "accomplishment",
			source: { kind: "user-message", id: "u-9", quote: "I mentored three junior designers; two were promoted." },
		},
		{ context: { accountId: "coach-account" } },
	);
	expect(mocks.send).not.toHaveBeenCalled();
});

it("shows current evidence and the previous wording before enabling a story update", async () => {
	const approval = {
		id: "reply",
		role: "assistant",
		parts: [
			{
				type: "tool-save_story",
				toolCallId: "update-1",
				state: "approval-requested",
				approval: { id: "approve-1" },
				input: {
					id: "story-1",
					title: "Proposed story",
					situation: "Prototype",
					task: "Test",
					action: "Edited the form",
					factIds: ["support"],
				},
			},
		],
	} as UIMessage;
	let release: ((facts: unknown[]) => void) | undefined;
	mocks.readFacts.mockReturnValueOnce(
		new Promise<unknown[]>((resolve) => {
			release = resolve;
		}),
	);
	mocks.readStories.mockResolvedValueOnce([
		{
			id: "story-1",
			applicationId: null,
			updatedAt: new Date(),
			data: {
				title: "Saved story",
				situation: "First draft",
				task: "Test",
				action: "Used the form",
				result: "",
				reflection: "",
				factIds: ["support"],
				tags: [],
			},
		},
	]);
	mount([approval]);
	await waitFor(() => expect(mocks.readStories).toHaveBeenCalledTimes(1));
	expect(mocks.readFacts).toHaveBeenCalledTimes(1);
	expect(screen.queryByText(/Update .* in Knowledge/)).toBeNull();
	release?.([
		{
			id: "support",
			status: "active",
			applicationId: null,
			text: "Redesigned the form.",
		},
	]);
	await screen.findByText("Redesigned the form.");
	expect(screen.getByText(/Update .*Saved story.* in Knowledge/)).toBeVisible();
	expect(screen.getByText(/Was: First draft/)).toBeVisible();
});

it("says an automatic memory is private to one application and shares it only when asked", async () => {
	mocks.updateFact.mockResolvedValue(undefined);
	const remembered = {
		id: "a-3",
		role: "assistant",
		parts: [
			{
				type: "tool-remember_fact",
				toolCallId: "r-1",
				state: "output-available",
				input: {},
				output: {
					status: "saved",
					id: "fact-2",
					fact: {
						applicationId: "application-1",
						text: "I gave a talk on design tokens.",
						category: "accomplishment",
						source: { kind: "user-message", id: "row-1", quote: "I gave a talk on design tokens." },
					},
				},
			},
		],
	} as UIMessage;
	const fact = {
		id: "fact-2",
		applicationId: "application-1",
		company: "Figma",
		status: "active",
		text: "x",
	};
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
	client.setQueryData(["facts", "coach"], [fact]);
	mount([remembered], "application-1", false, knowledge, client);
	await screen.findByText(/Remembered for/);
	fireEvent.click(screen.getByRole("button", { name: "Use for all applications" }));
	await waitFor(() => expect(mocks.updateFact).toHaveBeenCalledWith({ id: "fact-2", share: true }));
});

it("names a lost connection and offers another AI connection only for provider failures", async () => {
	mocks.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
	mount([]);
	const view = screen.getByRole("textbox", { name: "Message the coach" });
	fireEvent.change(view, { target: { value: "Hello" } });
	fireEvent.keyDown(view, { key: "Enter" });
	await screen.findByText("Couldn't reach Reactive Resume. Check your internet connection, then try again.");
	expect(screen.queryByRole("button", { name: "Change connection" })).toBeNull();
});

it("keeps the coach draft when sending is declined, and clears only after successful send", async () => {
	const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
	render(
		<I18nProvider i18n={i18n}>
			<Composer
				variant="page"
				placeholder="Ask about your next career step…"
				draftKey="shared-chrome"
				chips={<span>Applications context</span>}
				privacy={() => <p>Coach privacy stays here</p>}
				streaming={false}
				disabled={false}
				ensureThread={async () => "thread"}
				onSend={send}
				onStop={() => {}}
			/>
		</I18nProvider>,
	);
	const input = screen.getByRole("textbox", { name: "Message the coach" });
	fireEvent.change(input, { target: { value: "My career draft" } });
	fireEvent.keyDown(input, { key: "Enter", isComposing: true });
	expect(send).not.toHaveBeenCalled();
	fireEvent.keyDown(input, { key: "Enter" });
	await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
	expect(input).toHaveValue("My career draft");
	expect(screen.getByText("Applications context")).toBeVisible();
	expect(screen.getByText("Coach privacy stays here")).toBeVisible();
	fireEvent.click(screen.getByRole("button", { name: "Send" }));
	await waitFor(() => expect(input).toHaveValue(""));
	expect(send).toHaveBeenLastCalledWith("My career draft", []);
});
