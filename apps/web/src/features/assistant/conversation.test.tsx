import type { AssistantDocument } from "./document";
// @vitest-environment happy-dom
import type { Proposal } from "@reactive-resume/resume/proposals";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { applyProposals, getStateIn } from "@reactive-resume/resume/proposals";

const mocks = vi.hoisted(() => ({
	chat: vi.fn(),
	send: vi.fn(),
	attach: vi.fn(),
	saveFact: vi.fn(),
	publish: vi.fn(),
	record: vi.fn(),
	receipts: vi.fn(),
}));
vi.mock("@tanstack/react-query", () => ({
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
	useQuery: mocks.receipts,
}));
vi.mock("@/features/resume/editor/store", () => ({
	// Nothing drawn yet: no overflow line under applied sets.
	useEditorStore: Object.assign(
		(select: (state: { rendered: { pageCount: number }; fitRendered: { pageCount: number } }) => unknown) =>
			select({ rendered: { pageCount: 0 }, fitRendered: { pageCount: 0 } }),
		{ setState: mocks.publish },
	),
}));
vi.mock("@/features/resume/builder/draft", () => ({
	usePatchResume: () => vi.fn(),
	useResumeStore: (select: (state: { resume: null }) => unknown) => select({ resume: null }),
}));
vi.mock("@/features/resume/editor/proposals/page-fit", () => ({ ProposalPageFit: () => null }));
vi.mock("@/libs/orpc/client", () => ({
	client: {
		career: { saveFact: mocks.saveFact },
		agent: { attachments: { create: mocks.attach }, messages: { setEditStatus: mocks.record } },
	},
	orpc: {
		agent: { threads: { get: { queryOptions: () => ({ queryKey: ["thread"] }) }, list: { key: () => ["threads"] } } },
		career: {
			knowledgeSummary: { key: () => ["summary"] },
			facts: { key: () => ["facts"] },
			citedFacts: { queryOptions: () => ({ queryKey: ["citations"] }) },
		},
	},
}));
vi.mock("@reactive-resume/ui/components/toast", () => ({ toast: { add: vi.fn() } }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn(), useSearch: () => ({}) }));
vi.mock("./use-assistant-chat", () => ({ useAssistantChat: mocks.chat }));
vi.mock("./chat", async (importOriginal) => ({
	...(await importOriginal<typeof import("./chat")>()),
	attachmentPart: (file: { id: string; filename: string; mediaType: string }) => ({
		type: "file",
		url: `agent-attachment:${file.id}`,
		filename: file.filename,
		mediaType: file.mediaType,
	}),
	transcriptOf: () => "",
}));

import { Composer, Conversation } from "./conversation";
import { setAccountScope } from "@/libs/auth/account-scope";

const document: AssistantDocument = {
	kind: "resume",
	id: "resume-1",
	name: "Resume",
	locked: false,
	jobCopy: true,
	madeFor: "application-2",
	posting: { id: "application-2", company: "Selected Company", role: "Engineer" },
	stateOf: () => "pending",
	accept: () => ({ applied: [], stale: [] }),
	locationOf: () => undefined,
};
beforeEach(() => {
	vi.clearAllMocks();
	setAccountScope("assistant-account");
	mocks.receipts.mockReturnValue({});
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	mocks.chat.mockReturnValue({ messages: [], sendMessage: mocks.send, status: "ready", clearError: vi.fn() });
	mocks.record.mockResolvedValue(undefined);
	mocks.attach.mockResolvedValue({ id: "file-1", filename: "posting.txt", mediaType: "text/plain" });
});
afterEach(cleanup);

it("offers explicit save only beneath a successfully read page", () => {
	renderConversation([
		{
			id: "read-posting",
			role: "assistant",
			parts: [
				{
					type: "tool-read_page",
					toolCallId: "read",
					state: "output-available",
					input: {},
					output: {
						requestedUrl: "https://jobs.example/engineer",
						content: "Engineer — Fictional Labs\nBuild accessible tools.",
						format: "text",
						retrievedAt: "2026-11-03T00:00:00Z",
						method: "builtin",
						truncated: false,
						completeness: "unknown",
					},
				},
			],
		},
	]);
	expect(screen.getByText("Sources")).toBeDefined();
	expect(screen.getByRole("button", { name: "Save as a job…" })).toBeDefined();
	fireEvent.click(screen.getByRole("button", { name: "Don't send Resume" }));
	expect(screen.getByRole("button", { name: "Save as a job…" })).toBeEnabled();
});

it("keeps composition and newlines local, submits Enter, and offers Stop while streaming", () => {
	const send = vi.fn();
	const stop = vi.fn();
	const composer = (streaming: boolean) => (
		<I18nProvider i18n={i18n}>
			<Composer
				document={document}
				context={{ document: false, posting: false }}
				onContextChange={() => {}}
				streaming={streaming}
				disabled={false}
				threadId={null}
				onSend={send}
				onStop={stop}
			/>
		</I18nProvider>
	);
	const view = render(composer(false));
	const input = screen.getByRole("textbox", { name: "Message the assistant" });
	expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
	fireEvent.change(input, { target: { value: "Keep this draft" } });
	for (const options of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }])
		fireEvent.keyDown(input, { key: "Enter", ...options });
	expect(send).not.toHaveBeenCalled();
	expect(input).toHaveValue("Keep this draft");
	fireEvent.keyDown(input, { key: "Enter" });
	expect(send).toHaveBeenCalledWith("Keep this draft", []);
	view.rerender(composer(true));
	fireEvent.keyDown(input, { key: "Enter" });
	expect(send).toHaveBeenCalledTimes(1);
	fireEvent.click(screen.getByRole("button", { name: "Stop" }));
	expect(stop).toHaveBeenCalledOnce();
});

it("uploads a file in the initial composer before sending its first message", async () => {
	const ensureThread = vi.fn(async () => "draft-thread");
	const send = vi.fn();
	const { container } = render(
		<I18nProvider i18n={i18n}>
			<Composer
				document={document}
				context={{ document: false, posting: false }}
				onContextChange={() => {}}
				streaming={false}
				disabled={false}
				threadId={null}
				ensureThread={ensureThread}
				onSend={send}
				onStop={() => {}}
			/>
		</I18nProvider>,
	);
	expect(screen.getByRole("button", { name: "Attach a file" })).toBeDefined();
	const input = container.querySelector('input[type="file"]');
	if (!input) throw new Error("File picker missing");
	fireEvent.change(input, { target: { files: [new File(["foo"], "posting.txt", { type: "text/plain" })] } });
	await waitFor(() => expect(screen.getByText("posting.txt")).toBeDefined());
	expect(mocks.attach).toHaveBeenCalledWith(
		{
			threadId: "draft-thread",
			filename: "posting.txt",
			mediaType: "text/plain",
			data: "Zm9v",
		},
		{ context: { accountId: "assistant-account" } },
	);
	fireEvent.change(screen.getByRole("textbox"), { target: { value: "Review this posting" } });
	fireEvent.click(screen.getByRole("button", { name: "Send" }));
	expect(send).toHaveBeenCalledWith("Review this posting", [
		{ id: "file-1", filename: "posting.txt", mediaType: "text/plain" },
	]);
});

// A long paste moves into message.txt and the composer then reads "Read the attachment": the file must hold all of it.
it("attaches a long paste as a file holding the exact text", async () => {
	const pasted = `${"Fictional posting line.\n".repeat(200)}Ends here.`;
	render(
		<I18nProvider i18n={i18n}>
			<Composer
				document={document}
				context={{ document: false, posting: false }}
				onContextChange={() => {}}
				streaming={false}
				disabled={false}
				threadId={null}
				ensureThread={async () => "draft-thread"}
				onSend={vi.fn()}
				onStop={() => {}}
			/>
		</I18nProvider>,
	);
	fireEvent.change(screen.getByRole("textbox"), { target: { value: pasted } });
	fireEvent.click(screen.getByRole("button", { name: "Attach a file instead" }));
	await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue("Read the attachment"));
	expect(mocks.attach).toHaveBeenLastCalledWith(
		expect.objectContaining({ filename: "message.txt", data: Buffer.from(pasted).toString("base64") }),
		expect.anything(),
	);
});

it("preserves first-message context exclusions, selected application and attachment IDs", async () => {
	const context = { document: false, posting: true, applicationId: "application-2" };
	render(
		<I18nProvider i18n={i18n}>
			<Conversation
				document={document}
				threadId="thread-1"
				initialMessages={[]}
				activeRun={false}
				readOnly={false}
				providerLabel="Local"
				initialContext={context}
				prompt="Prepare"
				promptAttachments={[{ id: "file-1", filename: "posting.txt", mediaType: "text/plain" }]}
				onPromptSent={() => {}}
				onSwitchModel={() => {}}
			/>
		</I18nProvider>,
	);
	await waitFor(() =>
		expect(mocks.send).toHaveBeenCalledWith(
			{ text: "Prepare", files: [expect.objectContaining({ url: "agent-attachment:file-1" })] },
			{ body: { attachmentIds: ["file-1"] } },
		),
	);
	expect(mocks.chat.mock.calls[0]?.[0].context).toEqual(context);
});

it("keeps old questions inert and shows terminal question states without answer controls", () => {
	const question = (state: string, extra: Record<string, unknown> = {}) => ({
		type: "tool-ask_user_question",
		toolCallId: "question-1",
		state,
		input: { question: "Which office?", choices: ["Berlin", "London"] },
		...extra,
	});
	mocks.chat.mockReturnValue({
		messages: [
			{ id: "old", role: "assistant", parts: [question("input-available")] },
			{ id: "user", role: "user", parts: [{ type: "text", text: "Another topic." }] },
			{ id: "new", role: "assistant", parts: [{ type: "text", text: "New reply.", state: "done" }] },
		],
		status: "ready",
		clearError: vi.fn(),
	});
	const view = render(
		<I18nProvider i18n={i18n}>
			<Conversation
				document={document}
				threadId="thread-1"
				initialMessages={[]}
				activeRun={false}
				readOnly={false}
				providerLabel="Local"
				initialContext={{ document: true, posting: true }}
				prompt={null}
				promptAttachments={[]}
				onPromptSent={() => {}}
				onSwitchModel={() => {}}
			/>
		</I18nProvider>,
	);
	expect(screen.queryByRole("button", { name: "Berlin" })).toBeNull();
	view.unmount();

	mocks.chat.mockReturnValue({
		messages: [
			{ id: "failed", role: "assistant", parts: [question("output-error", { errorText: "Invalid tool input" })] },
		],
		status: "ready",
		clearError: vi.fn(),
	});
	render(
		<I18nProvider i18n={i18n}>
			<Conversation
				document={document}
				threadId="thread-1"
				initialMessages={[]}
				activeRun={false}
				readOnly={false}
				providerLabel="Local"
				initialContext={{ document: true, posting: true }}
				prompt={null}
				promptAttachments={[]}
				onPromptSent={() => {}}
				onSwitchModel={() => {}}
			/>
		</I18nProvider>,
	);
	expect(screen.getByText("This question couldn't be asked. Send a new message to continue.")).toBeDefined();
	expect(screen.queryByRole("button", { name: "Berlin" })).toBeNull();
});

it("reopens native and custom web results with sources, clipping and failed or unfinished tool status", () => {
	const messages = [
		{
			id: "web-history",
			role: "assistant",
			parts: [
				{ type: "tool-web_search", toolCallId: "old-native", state: "output-available", input: {}, output: {} },
				{ type: "source-url", sourceId: "native", url: "https://company.example/job", title: "Company role" },
				{
					type: "tool-search_web",
					toolCallId: "failed",
					state: "output-error",
					input: {},
					errorText: "Enhanced access quota exhausted",
				},
				{ type: "tool-google_search", toolCallId: "stopped", state: "input-available", input: {} },
				{
					type: "tool-read_page",
					toolCallId: "read",
					state: "output-available",
					input: { url: "https://careers.example/role" },
					output: {
						requestedUrl: "https://careers.example/role",
						content: "Description",
						format: "text",
						method: "builtin",
						retrievedAt: "2026-09-30T12:00:00Z",
						truncated: true,
						completeness: "incomplete",
					},
				},
			],
		},
	];
	mocks.chat.mockReturnValue({ messages, status: "ready", clearError: vi.fn() });
	render(
		<I18nProvider i18n={i18n}>
			<Conversation
				document={document}
				threadId="thread-1"
				initialMessages={[]}
				activeRun={false}
				readOnly={false}
				providerLabel="Local"
				initialContext={{ document: true, posting: true }}
				prompt={null}
				promptAttachments={[]}
				onPromptSent={() => {}}
				onSwitchModel={() => {}}
			/>
		</I18nProvider>,
	);
	expect(screen.getAllByText("Searched the web")).toHaveLength(1);
	expect(screen.getByRole("alert").textContent).toContain("Enhanced access quota exhausted");
	expect(screen.getByText("Web search didn't finish.")).toBeDefined();
	expect(screen.getByText("This page is clipped or incomplete. Check the original before using it.")).toBeDefined();
	expect(screen.getByRole("link", { name: "Company role" }).getAttribute("href")).toBe("https://company.example/job");
	expect(screen.getByRole("link", { name: "https://careers.example/role" }).getAttribute("href")).toBe(
		"https://careers.example/role",
	);
});

it("records only edits actually applied, with failed cards out of date and an accurate applied count", async () => {
	let content = "<p>Original</p>";
	const applications: Record<string, boolean> = {};
	const base: Proposal = {
		id: "rewrite",
		target: { sectionId: "summary", field: "content" },
		location: "Summary",
		before: content,
		after: "<p>Rewritten</p>",
		why: "Clearer",
		status: "pending",
		source: "assistant",
	};
	const edits = [base, { ...base, id: "addition", after: "<p>Conflicting rewrite</p>" }];
	const doc: AssistantDocument = {
		...document,
		stateOf: (edit) => getStateIn(content, edit, applications),
		accept: (chosen) => {
			const result = applyProposals(
				chosen,
				() => content,
				(_, value) => {
					content = value;
				},
			);
			for (const edit of result.applied) applications[edit.id] = true;
			return result;
		},
	};
	mocks.chat.mockReturnValue({
		messages: [
			{
				id: "message",
				role: "assistant",
				parts: [
					{
						type: "tool-propose_edits",
						toolCallId: "call",
						state: "output-available",
						output: { edits, skipped: [], tailoredFor: null },
					},
				],
			},
		],
		status: "ready",
		clearError: vi.fn(),
	});
	const view = () => (
		<I18nProvider i18n={i18n}>
			<Conversation
				document={doc}
				threadId="thread-1"
				initialMessages={[]}
				activeRun={false}
				readOnly={false}
				providerLabel="Local"
				initialContext={{ document: true, posting: true }}
				prompt={null}
				promptAttachments={[]}
				onPromptSent={() => {}}
				onSwitchModel={() => {}}
			/>
		</I18nProvider>
	);
	const { rerender } = render(view());
	fireEvent.click(screen.getByRole("button", { name: "Accept all" }));
	rerender(view());
	expect(mocks.record).not.toHaveBeenCalled();
	expect(content).toBe("<p>Rewritten</p>");
	expect(screen.getByText("1 of 2 applied")).toBeDefined();
	expect(screen.getByText("Out of date: the text has changed since.")).toBeDefined();
	expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
});

it.each([false, true])("persists local decisions and Undo/Redo with sending blocked=%s", async (sendBlocked) => {
	const edit: Proposal = {
		id: "edit",
		target: { sectionId: "summary", field: "content" },
		location: "Summary",
		before: "<p>Old</p>",
		after: "<p>Old</p><p>Added</p>",
		why: "Clearer",
		status: "pending",
		source: "assistant",
	};
	const part = {
		type: "tool-propose_edits",
		toolCallId: "call",
		state: "output-available",
		output: { edits: [edit], skipped: [], tailoredFor: null },
	};
	mocks.chat.mockReturnValue({
		messages: [{ id: "message", role: "assistant", parts: [part] }],
		status: "ready",
		clearError: vi.fn(),
	});
	let content = edit.before;
	let proposalRevision = "local";
	mocks.receipts.mockReturnValue({ data: { messages: [] } });
	let applied: boolean | undefined;
	const view = () => {
		const doc: AssistantDocument = {
			...document,
			proposalRevision,
			stateOf: (proposal) => getStateIn(content, proposal, applied === undefined ? {} : { edit: applied }),
			accept: (chosen) => {
				const result = applyProposals(
					chosen,
					() => content,
					(_, value) => {
						content = value;
					},
					applied === undefined ? {} : { edit: applied },
				);
				if (result.applied.length) applied = true;
				return result;
			},
		};
		return (
			<I18nProvider i18n={i18n}>
				<Conversation
					document={doc}
					threadId="thread-1"
					initialMessages={[]}
					activeRun={false}
					readOnly={sendBlocked}
					providerLabel="Local"
					initialContext={{ document: true, posting: true }}
					prompt={sendBlocked ? "Must not send" : null}
					promptAttachments={[]}
					onPromptSent={() => {}}
					onSwitchModel={() => {}}
				/>
			</I18nProvider>
		);
	};
	const { rerender } = render(view());
	fireEvent.click(screen.getByRole("button", { name: "Accept" }));
	rerender(view());
	await waitFor(() => expect(screen.getByText("1 of 1 applied")).toBeDefined());
	content = "<p>Refined anchor</p><p>Refined addition</p>";
	rerender(view());
	expect(screen.getByText("1 of 1 applied")).toBeDefined();
	expect(mocks.record).not.toHaveBeenCalled();
	applied = false;
	content = edit.before;
	rerender(view());
	await waitFor(() => expect(screen.getByRole("button", { name: "Accept" })).toBeDefined());
	applied = true;
	content = "<p>Refined anchor</p><p>Refined addition</p>";
	rerender(view());
	await waitFor(() => expect(screen.getByText("1 of 1 applied")).toBeDefined());
	expect(mocks.record).not.toHaveBeenCalled();
	expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
	// A newer remote Undo invalidates both the owner overlay and mounted chat's old receipt.
	applied = undefined;
	content = edit.before;
	proposalRevision = "remote-undo";
	mocks.receipts.mockReturnValue({ data: { messages: [{ id: "message", role: "assistant", parts: [part] }] } });
	rerender(view());
	expect(screen.getByRole("button", { name: "Accept" })).toBeDefined();
	expect(mocks.receipts).toHaveBeenLastCalledWith(expect.objectContaining({ queryKey: ["thread", "remote-undo"] }));
	const refetch = vi.fn();
	proposalRevision = "remote-unread";
	mocks.receipts.mockReturnValue({ error: new Error("Offline"), refetch });
	rerender(view());
	expect(screen.getByRole("button", { name: "Accept" }).hasAttribute("disabled")).toBe(true);
	expect(screen.getByRole("alert").textContent).toContain("This conversation couldn't be opened.");
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	expect(refetch).toHaveBeenCalledOnce();
	expect(mocks.send).not.toHaveBeenCalled();
});

const proposing = (output: Record<string, unknown>, contextScope = "[true,true]") => ({
	id: "proposal-reply",
	role: "assistant",
	metadata: { contextScope },
	parts: [
		{
			type: "tool-propose_edits",
			toolCallId: "call-1",
			state: "output-available",
			input: {},
			output: {
				title: "Tailor",
				skipped: [],
				edits: [
					{
						id: "edit-1",
						target: { sectionId: "summary", field: "content" },
						location: "Summary",
						before: "<p>Old</p>",
						after: "<p>Tailored</p>",
						why: "Posting",
						status: "pending",
					},
				],
				...output,
			},
		},
	],
});

function renderConversation(messages: unknown[], overrides: Partial<AssistantDocument> = {}) {
	const accept = vi.fn((chosen: readonly Proposal[]) => ({ applied: [...chosen], stale: [] }));
	mocks.chat.mockReturnValue({ messages, sendMessage: mocks.send, status: "ready", clearError: vi.fn() });
	const view = (doc: AssistantDocument) => (
		<I18nProvider i18n={i18n}>
			<Conversation
				document={doc}
				threadId="thread-1"
				initialMessages={[]}
				activeRun={false}
				readOnly={false}
				providerLabel="Local"
				initialContext={{ document: true, posting: true }}
				prompt={null}
				promptAttachments={[]}
				onPromptSent={() => {}}
				onSwitchModel={() => {}}
			/>
		</I18nProvider>
	);
	const doc = { ...document, accept, ...overrides };
	const { rerender } = render(view(doc));
	return { accept, rerender: () => rerender(view(doc)) };
}

it("keeps highlights while text streams and republishes changes to an existing edit's sources", () => {
	const original = proposing({ tailoredFor: "application-2" });
	const { rerender } = renderConversation([original]);
	expect(mocks.publish).toHaveBeenCalledTimes(1);
	const append = (message: unknown) => {
		mocks.chat.mockReturnValue({
			messages: [message, { id: "new", role: "assistant", parts: [{ type: "text", text: "More text" }] }],
			sendMessage: mocks.send,
			status: "streaming",
			clearError: vi.fn(),
		});
		rerender();
	};
	append(original);
	expect(mocks.publish).toHaveBeenCalledTimes(1);
	append({ ...original, metadata: { ...original.metadata, aiOperationIds: ["new-source"] } });
	expect(mocks.publish).toHaveBeenLastCalledWith({
		assistantProposals: [expect.objectContaining({ id: "edit-1", aiOperationIds: ["new-source"] })],
	});
	append({ ...original, parts: [] });
	expect(mocks.publish).toHaveBeenLastCalledWith({ assistantProposals: [] });
});

it("accepts in the same turn as the click, with the decision left to the document save", () => {
	const { accept } = renderConversation([proposing({ tailoredFor: "application-2" })]);
	fireEvent.click(screen.getByRole("button", { name: "Accept" }));
	// No request sits between the click and the document change, so a later navigation can't receive it.
	expect(accept).toHaveBeenCalledTimes(1);
	expect(mocks.record).not.toHaveBeenCalled();
});

it.each([undefined, ["recorded-assistant-source"]])(
	"accepts only stored message sources, including older source-less replies: %s",
	(sources) => {
		const base = proposing({ tailoredFor: "application-2" });
		const part = base.parts[0];
		const proposal = part?.output.edits[0];
		if (!part || !proposal) throw new Error("Missing proposal fixture");
		const message = {
			...base,
			metadata: { ...base.metadata, ...(sources ? { aiOperationIds: sources } : {}) },
			parts: [
				{ ...part, output: { ...part.output, edits: [{ ...proposal, aiOperationIds: ["model-forged-source"] }] } },
			],
		};
		const { accept } = renderConversation([message]);
		fireEvent.click(screen.getByRole("button", { name: "Accept" }));
		expect(accept).toHaveBeenCalledWith([expect.objectContaining({ aiOperationIds: sources })]);
	},
);

it("never accepts tailored or older sets into a resume that isn't the job's copy, whatever it's linked to now", () => {
	// The base resume after copying moved its job link: no posting is linked any more.
	const base = { jobCopy: true, madeFor: null, posting: null };
	let { accept } = renderConversation([proposing({})], base);
	fireEvent.click(screen.getByRole("button", { name: "Accept" }));
	expect(accept).not.toHaveBeenCalled();
	expect(screen.getByText(/from before the assistant recorded which job posting/)).toBeDefined();
	cleanup();
	({ accept } = renderConversation([proposing({ tailoredFor: "application-2" })], base));
	fireEvent.click(screen.getByRole("button", { name: "Accept" }));
	expect(accept).not.toHaveBeenCalled();
	expect(screen.getByText(/go to a copy of this resume made for that job/)).toBeDefined();
	cleanup();
	for (const [output, scope, overrides] of [
		[{ tailoredFor: "application-2" }, undefined, {}],
		[{ tailoredFor: null }, undefined, base],
		[{}, "[true,false]", base],
	] as const) {
		({ accept } = renderConversation([proposing(output, scope)], overrides));
		fireEvent.click(screen.getByRole("button", { name: "Accept" }));
		expect(accept).toHaveBeenCalledTimes(1);
		cleanup();
	}
});

it("keeps restored edits and Accept bound to wording confirmed by a fresh read", async () => {
	const saved = {
		messages: [
			proposing({
				tailoredFor: "application-2",
				edits: [
					{
						id: "edit-1",
						target: { sectionId: "summary", field: "content" },
						location: "Summary",
						before: "<p>Old</p>",
						after: "<p>My final wording</p>",
						why: "Posting",
						status: "pending",
						edited: true,
					},
				],
			}),
		],
	};
	let data: unknown;
	// TanStack Query resolves a failed refetch with the error and the previous data; it never throws.
	const refetch = vi
		.fn()
		.mockResolvedValueOnce({ data: undefined, isError: true })
		// A read that went through but doesn't show the wording (another device changed it meanwhile).
		.mockResolvedValueOnce({ data: { messages: [proposing({ tailoredFor: "application-2" })] }, isError: false })
		.mockImplementation(async () => {
			data = saved;
			return { data, isError: false };
		});
	mocks.receipts.mockImplementation(() => ({ data, refetch }));
	mocks.record
		.mockResolvedValueOnce({})
		.mockResolvedValueOnce({})
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValue({});
	const { accept, rerender } = renderConversation([proposing({ tailoredFor: "application-2" })], {
		stateOf: (proposal) => proposal.status,
	});
	fireEvent.click(screen.getByRole("button", { name: "Reject" }));
	fireEvent.click(screen.getByRole("button", { name: "Undo" }));
	await waitFor(() => expect(mocks.record).toHaveBeenCalledTimes(2));
	mocks.record.mockClear();
	const write = {
		threadId: "thread-1",
		messageId: "proposal-reply",
		toolCallId: "call-1",
		edits: [{ id: "edit-1", status: "pending", text: "My final wording", after: "<p>Tailored</p>" }],
	};
	const stillDrafting = () => {
		expect(screen.getByRole("alert").textContent).toContain("Couldn't save your wording");
		expect((screen.getByLabelText("Your wording") as HTMLTextAreaElement).value).toBe("My final wording");
		expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Accept all" })).toBeNull();
	};

	fireEvent.click(screen.getByRole("button", { name: "Edit" }));
	fireEvent.change(screen.getByLabelText("Your wording"), { target: { value: "My final wording" } });
	fireEvent.click(screen.getByRole("button", { name: "Save wording" }));
	await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
	stillDrafting();
	expect(refetch).not.toHaveBeenCalled();

	// The write goes through, the read back fails: nothing confirms the wording, so the draft stays.
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
	await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
	stillDrafting();

	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	await waitFor(() => expect(refetch).toHaveBeenCalledTimes(2));
	await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
	stillDrafting();

	// Retrying names the same reviewed wording (the server finds its earlier save) and the fresh read confirms it.
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	await waitFor(() => expect(refetch).toHaveBeenCalledTimes(3));
	expect(mocks.record.mock.calls.map(([input]) => input)).toEqual([write, write, write, write]);
	rerender();
	await waitFor(() => expect(screen.getByText("Edited by you")).toBeDefined());
	expect(screen.queryByLabelText("Your wording")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Accept" }));
	expect(accept).toHaveBeenCalledWith([expect.objectContaining({ after: "<p>My final wording</p>", edited: true })]);

	// A failed read never confirms, even when the receipts it kept already show that wording.
	refetch.mockResolvedValueOnce({ data: saved, isError: true });
	fireEvent.click(screen.getByRole("button", { name: "Edit" }));
	fireEvent.click(screen.getByRole("button", { name: "Save wording" }));
	await waitFor(() => expect(refetch).toHaveBeenCalledTimes(4));
	await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
	expect(screen.getByLabelText("Your wording")).toBeDefined();
});

it("shows requirement gaps when no edit could be placed, and a notice for a withdrawn Knowledge reply", () => {
	renderConversation([
		proposing({
			edits: [],
			skipped: [{ passageId: "p1", reason: "Changed" }],
			requirements: [{ text: "Kubernetes operations", status: "missing", evidence: [] }],
		}),
		{ id: "withdrawn", role: "assistant", parts: [{ type: "data-knowledge-withdrawn", data: {} }] },
	]);
	expect(screen.getByText("Kubernetes operations")).toBeDefined();
	expect(screen.getByText("No evidence found · left as a gap")).toBeDefined();
	expect(screen.getByText("This reply used Knowledge that has since changed, so it's hidden.")).toBeDefined();
});

it("reviews a completed interview answer before an explicit manual Knowledge save", async () => {
	mocks.saveFact.mockResolvedValue({ id: "fact" });
	renderConversation([
		{
			id: "question-message",
			role: "assistant",
			parts: [
				{
					type: "tool-ask_user_question",
					toolCallId: "question",
					state: "output-available",
					input: { question: "What happened?", choices: [] },
					output: "I cut response time by 20%.",
				},
			],
		},
	]);
	expect(mocks.saveFact).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Remember" }));
	fireEvent.change(screen.getByLabelText("Remember as a fact in Knowledge"), {
		target: { value: "I cut response time by 20% in a pilot." },
	});
	fireEvent.click(screen.getByRole("button", { name: "Remember" }));
	await waitFor(() =>
		expect(mocks.saveFact).toHaveBeenCalledWith(
			{
				applicationId: "application-2",
				text: "I cut response time by 20% in a pilot.",
				category: "accomplishment",
				source: { kind: "manual", id: "question-message", quote: "I cut response time by 20%." },
			},
			{ context: { accountId: "assistant-account" } },
		),
	);
	expect(mocks.send).not.toHaveBeenCalled();
});

it.each(["success", "failure", "changed"])(
	"converts long pasted text only after explicit upload, preserving draft on %s",
	async (mode) => {
		let resolve: (value: { id: string; filename: string; mediaType: string }) => void = () => {};
		let reject: (reason: Error) => void = () => {};
		mocks.attach.mockReturnValue(
			new Promise((yes, no) => {
				resolve = yes;
				reject = no;
			}),
		);
		const pasted = "Unicode résumé مرحبا\n".repeat(300);
		render(
			<I18nProvider i18n={i18n}>
				<Composer
					document={document}
					context={{ document: true, posting: true }}
					onContextChange={() => {}}
					streaming={false}
					disabled={false}
					threadId="thread-1"
					onSend={mocks.send}
					onStop={() => {}}
					initialText={pasted}
				/>
			</I18nProvider>,
		);
		expect(mocks.attach).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Attach a file instead" }));
		await waitFor(() => expect(mocks.attach).toHaveBeenCalled());
		const box = screen.getByRole("textbox", { name: "Message the assistant" });
		if (mode === "changed") fireEvent.change(box, { target: { value: "New unsent words" } });
		if (mode === "failure") reject(new Error("offline"));
		else resolve({ id: "paste", filename: "message.txt", mediaType: "text/plain" });
		await waitFor(() =>
			expect((box as HTMLTextAreaElement).value).toBe(
				mode === "success" ? "Read the attachment" : mode === "changed" ? "New unsent words" : pasted,
			),
		);
		expect(mocks.send).not.toHaveBeenCalled();
	},
);

it("does not save a reviewed answer after its account has changed", () => {
	renderConversation([
		{
			id: "scoped-answer",
			role: "assistant",
			parts: [
				{
					type: "tool-ask_user_question",
					toolCallId: "answer",
					state: "output-available",
					input: { question: "What did you do?" },
					output: "I repaired six defects.",
				},
			],
		},
	]);
	fireEvent.click(screen.getByRole("button", { name: "Remember" }));
	setAccountScope("different-account");
	fireEvent.click(screen.getByRole("button", { name: "Remember" }));
	expect(mocks.saveFact).not.toHaveBeenCalled();
});

it("restores owned unsent files as visible chips and waits for explicit Send", () => {
	const send = vi.fn();
	const files = [{ id: "recovered", filename: "Fictional draft.txt", mediaType: "text/plain" }];
	render(
		<I18nProvider i18n={i18n}>
			<Composer
				document={document}
				context={{ document: false, posting: false }}
				onContextChange={() => {}}
				streaming={false}
				disabled={false}
				threadId="original-thread"
				initialAttachments={files}
				onSend={send}
				onStop={() => {}}
			/>
		</I18nProvider>,
	);
	expect(screen.getByText("Fictional draft.txt")).toBeDefined();
	expect(send).not.toHaveBeenCalled();
	fireEvent.change(screen.getByRole("textbox"), { target: { value: "Review this recovered file" } });
	fireEvent.click(screen.getByRole("button", { name: "Send" }));
	expect(send).toHaveBeenCalledWith("Review this recovered file", files);
	expect(screen.queryByText("Fictional draft.txt")).toBeNull();
});

it("restores the interrupted reply notice after reopening and continues only on request", () => {
	const messages = [
		{
			id: "interrupted-reply",
			role: "assistant" as const,
			parts: [{ type: "text" as const, text: "I started checking the summary." }],
		},
	];
	mocks.chat.mockReturnValue({ messages, sendMessage: mocks.send, status: "ready", clearError: vi.fn() });
	render(
		<I18nProvider i18n={i18n}>
			<Conversation
				document={document}
				threadId="thread-1"
				initialMessages={messages}
				interrupted={["interrupted-reply"]}
				activeRun={false}
				readOnly={false}
				providerLabel="Local"
				initialContext={{ document: true, posting: true }}
				prompt={null}
				promptAttachments={[]}
				onPromptSent={() => {}}
				onSwitchModel={() => {}}
			/>
		</I18nProvider>,
	);
	expect(screen.getByText("Stopped. No edits were proposed.")).toBeDefined();
	expect(mocks.send).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Continue" }));
	expect(mocks.send).toHaveBeenCalledWith({ text: "Continue" }, { body: { attachmentIds: [] } });
	expect(screen.queryByText("Stopped. No edits were proposed.")).toBeNull();
});
