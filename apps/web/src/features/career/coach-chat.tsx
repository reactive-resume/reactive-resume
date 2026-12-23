import type { Prompt, SessionProps, Used } from "./coach-thread";
import type { ChatAttachment } from "@/features/assistant/chat";
import type { DocumentChoice } from "@/features/documents/filter";
import type { FactCategory } from "@reactive-resume/schema/career";
import type { UIMessage } from "ai";
import type { ReactNode } from "react";
import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouteContext } from "@tanstack/react-router";
import { lastAssistantMessageIsCompleteWithApprovalResponses, lastAssistantMessageIsCompleteWithToolCalls } from "ai";
import { createContext, memo, useCallback, useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import z from "zod";
import { agentWebFailure, agentWebSources, type AgentUIMessage } from "@reactive-resume/ai/tools/agent-tool-contracts";
import { careerSourceSchema, factCategorySchema } from "@reactive-resume/schema/career-knowledge";
import { Button } from "@reactive-resume/ui/components/button";
import {
	createDropdownMenuHandle,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "@reactive-resume/ui/components/dropdown-menu";
import { Icon } from "@reactive-resume/ui/components/icon";
import { IconButton } from "@reactive-resume/ui/components/icon-button";
import {
	MessageScroller,
	MessageScrollerButton,
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerProvider,
	MessageScrollerViewport,
} from "@reactive-resume/ui/components/message-scroller";
import { Spinner } from "@reactive-resume/ui/components/spinner";
import { toast } from "@reactive-resume/ui/components/toast";
import { TraceIcon, TraceLine, TraceTitle } from "@reactive-resume/ui/components/trace";
import { cn } from "@reactive-resume/utils/style";
import { Composer, contentClass, copyToClipboard, usedFor, usedSchema } from "./coach-thread";
import { refreshFactSources } from "./knowledge/refresh";
import { StoryEditor } from "./knowledge/stories";
import { MemoryProposal, useCareerTime, Working, workingSteps } from "./shared";
import { type Knowledge, useCoachFacts, useCoachKnowledge, useCoachStories } from "./use-coach-knowledge";
import { Chip } from "@/components/calm/filter-bar";
import { attachmentPart } from "@/features/assistant/chat";
import { handToAssistant } from "@/features/assistant/handoff";
import { AssistantMarkdown } from "@/features/assistant/markdown";
import { QuestionCard } from "@/features/assistant/question-card";
import { RememberMessage } from "@/features/assistant/remember-message";
import { threadSnapshotOptions } from "@/features/assistant/thread-snapshot";
import { ToolApprovals, type StoryEditorRender } from "@/features/assistant/tool-approvals";
import { useAssistantChat } from "@/features/assistant/use-assistant-chat";
import { UsedChip } from "@/features/assistant/used-chip";
import { WebAccessAttention } from "@/features/settings/ai/web-access";
import { getOrpcErrorMessage, isProviderFailure, toastError } from "@/libs/error-message";
import { ENTER_CLASS } from "@/libs/motion";
import { client, orpc } from "@/libs/orpc/client";

// The open conversation, loaded lazily by CoachThread: it carries the AI SDK and Markdown.

const rememberSchema = z.object({
	status: z.enum(["proposed", "saved", "skipped"]),
	fact: z.object({
		applicationId: z.string().nullable(),
		text: z.string(),
		category: factCategorySchema,
		source: careerSourceSchema,
	}),
	id: z.string().optional(),
});
type Remember = z.infer<typeof rememberSchema> & { toolCallId: string };

const opportunitiesSchema = z.array(z.object({ id: z.string(), company: z.string(), role: z.string() }));
const storySchema = z.object({ id: z.string(), data: z.object({ title: z.string() }) });

type Part = { type: string; text?: string; toolCallId?: string; state?: string; input?: unknown; output?: unknown };
const partsOf = (message: UIMessage) => message.parts as unknown as Part[];
const textOf = (message: UIMessage) =>
	partsOf(message)
		.flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
		.join("\n\n")
		.trim();
const outputsOf = (message: UIMessage, tool: string) =>
	partsOf(message).filter((part) => part.type === `tool-${tool}` && part.state === "output-available");

type ChatViewProps = SessionProps & { initialMessages: UIMessage[]; activeRun: boolean; readOnly: boolean };

export function ChatView(props: ChatViewProps) {
	const { threadId, knowledge: sources, variant, connection } = props;
	const queryClient = useQueryClient();
	const [stopped, setStopped] = useState(false);
	// Messages already in the thread when it opens are history; only new ones rise in.
	const [initialIds] = useState(() => new Set(props.initialMessages.map((message) => message.id)));

	const refresh = () => {
		void queryClient.invalidateQueries({ queryKey: orpc.agent.threads.list.key() });
		// The coach may have remembered a fact or saved a story.
		void refreshFactSources(queryClient);
		void queryClient.invalidateQueries({ queryKey: orpc.career.stories.key() });
	};
	const {
		messages,
		sendMessage,
		status,
		error,
		clearError,
		regenerate,
		setMessages,
		stop,
		resuming,
		addToolOutput,
		addToolApprovalResponse,
	} = useAssistantChat({
		threadId,
		initialMessages: props.initialMessages,
		resume: props.activeRun,
		context: props.context,
		onFinish: refresh,
	});
	const streaming = status === "submitted" || status === "streaming";
	// A pending resume keeps the SDK at "ready"; lock the conversation until the replayed run starts or ends.
	const busy = streaming || resuming;
	const last = messages.at(-1);
	const rows = conversationRows(messages);
	// Ordinary answers and closed source chips only need IDs. Story proposals
	// and memory controls must be checked against the current source text.
	const knowledge = useCoachKnowledge(
		props.applicationId,
		rows.some((row) => row.storyApproval || row.memory),
	);
	// A long first reply can still be streaming when its title is ready.
	// A completed one already refreshed the list, and later turns keep the title.
	const awaitingTitle = streaming && props.initialMessages.length === 0 && messages.length <= 2;
	useEffect(() => {
		if (!awaitingTitle) return;
		const timer = window.setTimeout(() => {
			void queryClient.invalidateQueries({ queryKey: orpc.agent.threads.list.key() });
		}, 1500);
		return () => window.clearTimeout(timer);
	}, [awaitingTitle, queryClient]);

	// What the server no longer sends (Knowledge changed) and which replies ended early, read again whenever Knowledge
	// changes; the transcript itself is the chat's own.
	const historyOptions = threadSnapshotOptions(
		queryClient,
		threadId,
		props.initialMessages,
		(fetchedAt) => fetchedAt >= sources.updatedAt,
	);
	const historyKey = [...historyOptions.queryKey, "history", sources.updatedAt];
	const history = useQuery({
		...orpc.agent.threads.coachHistory.queryOptions({ input: { id: threadId } }),
		queryKey: historyKey,
		gcTime: historyOptions.gcTime,
		initialData: () => {
			const opened = historyOptions.initialData();
			return opened && { history: opened.history, interrupted: opened.interrupted };
		},
		initialDataUpdatedAt: historyOptions.initialDataUpdatedAt,
		select: (data) => ({
			cutoffAt: data.history?.cutoffAt ?? null,
			withheld: new Set(data.history?.withheld ?? []),
			interrupted: data.interrupted ?? [],
		}),
		placeholderData: (previous) => previous,
	});
	const withheld = history.data?.withheld ?? new Set<string>();
	const lastWithheld = messages.findLast((message) => withheld.has(message.id));
	const earlier = messages.filter((message) => !withheld.has(message.id)).length;
	const answering = status === "streaming" && last?.role === "assistant" && textOf(last) !== "";
	const readOnly = props.readOnly || props.disabled === true;
	// Stable so a streaming reply doesn't re-render every message above it.
	const answer = useCallback(
		(toolCallId: string, output: string) => addToolOutput({ tool: "ask_user_question", toolCallId, output }),
		[addToolOutput],
	);

	const deliver = ({ text, attachments, used }: Prompt) => {
		const files = attachments.map(attachmentPart);
		void sendMessage(
			{ text, metadata: used, ...(files.length > 0 ? { files } : {}) },
			{ body: { attachmentIds: attachments.map((attachment) => attachment.id) } },
		);
	};

	const send = (text: string, attachments: ChatAttachment[] = []) => {
		if (busy || readOnly) return false;
		clearError();
		setStopped(false);
		deliver({ text, attachments, used: usedFor(sources, props.context) });
		return true;
	};

	// The first message of a new conversation goes out once the chat exists.
	const { prompt } = props;
	const sentPrompt = useRef(false);
	const sendPrompt = useEffectEvent((value: Prompt) => {
		props.onPromptSent();
		deliver(value);
	});
	useEffect(() => {
		if (!prompt || sentPrompt.current) return;
		sentPrompt.current = true;
		sendPrompt(prompt);
	}, [prompt]);

	// A failed continuation (after an answer) is sent again as it was; regenerating would drop the answer.
	const retry = () => {
		if (busy || readOnly) return;
		clearError();
		if (
			lastAssistantMessageIsCompleteWithToolCalls({ messages }) ||
			lastAssistantMessageIsCompleteWithApprovalResponses({ messages })
		)
			void sendMessage();
		else void regenerate();
	};

	const stopReply = async () => {
		setStopped(true);
		await Promise.all([client.agent.messages.stop({ threadId }).catch(() => undefined), stop()]);
		// The server keeps what it wrote before the stop reached it, which can be more (or less) than arrived here. Show
		// its copy once the run is settled, so Continue and Try again act on what was actually saved.
		for (let attempt = 0; attempt < 10; attempt++) {
			const saved = await client.agent.threads.get({ id: threadId }).catch(() => null);
			if (!saved) return;
			if (!saved.thread.activeRunId) {
				setMessages(saved.messages as AgentUIMessage[]);
				queryClient.setQueryData(historyKey, (previous) =>
					previous ? { history: saved.history, interrupted: saved.interrupted } : undefined,
				);
				return;
			}
			await new Promise((resolve) => window.setTimeout(resolve, 300));
		}
	};

	// "Edit first": the proposal opens in the story editor in place, in this conversation's scope. Saving the edited
	// story declines the proposal as it stood; Cancel goes back to the review card and keeps the edits.
	const storyEditor = ({ approvalId, story, onSaved, onCancel }: Parameters<StoryEditorRender>[0]) => (
		<StoryEditor
			story={undefined}
			facts={knowledge.all}
			proposal={{ key: `${threadId}:${approvalId}`, story, applicationId: props.applicationId }}
			onSaved={() => {
				onSaved();
				refresh();
				toast.add({ description: t`Your edited story is saved to Knowledge.` });
			}}
			onCancel={onCancel}
			onDelete={undefined}
		/>
	);

	// A reply that ended early, here or before a reload: continue what it said, or ask again if it said nothing.
	const lastReply = last?.role === "assistant" ? last : undefined;
	const endedEarly =
		!busy &&
		!error &&
		(stopped || (lastReply !== undefined && (history.data?.interrupted ?? []).includes(lastReply.id)));
	const saidSomething = lastReply !== undefined && textOf(lastReply) !== "";

	// Status rows live inside the last message's row, never as rows of their own: swapping a row (working → stopped →
	// error) makes the scroller re-anchor to the first turn it hasn't settled, which is the top of a reopened thread.
	const footer = (
		<>
			{busy && (
				<TraceLine status="running" className={cn("mt-6 text-[13px]", ENTER_CLASS)}>
					<TraceIcon>
						<Spinner decorative className="size-3" />
					</TraceIcon>
					<TraceTitle>
						{/* Until the first words arrive, say what's happening; then the answer itself shows progress. */}
						{answering ? (
							<Trans>Writing an answer…</Trans>
						) : (
							<Working steps={[...workingSteps("chat"), ...(props.context.web ? [t`Searching the web`] : [])]} />
						)}
					</TraceTitle>
				</TraceLine>
			)}

			{endedEarly && (
				<p className="mt-6 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-2 transition-opacity duration-standard ease-enter starting:opacity-0">
					<Icon name="stop-circle" size={18} className="text-ink-3" />
					{saidSomething ? (
						<Trans>Stopped before the answer finished.</Trans>
					) : (
						<Trans>Stopped before answering.</Trans>
					)}
					{!readOnly && (
						<button
							type="button"
							className="font-medium text-ink underline underline-offset-2"
							onClick={() => (saidSomething ? send(t`Continue`) : retry())}
						>
							{saidSomething ? <Trans>Continue</Trans> : <Trans>Try again</Trans>}
						</button>
					)}
				</p>
			)}

			{error && !busy && (
				<div
					role="alert"
					className="mt-6 grid gap-2.5 rounded-xl bg-danger-soft p-3.5 text-[13px] text-danger-text transition-opacity duration-standard ease-enter starting:opacity-0"
				>
					<span className="flex gap-2">
						<Icon name="warning-circle" size={18} className="shrink-0" />
						{/* Say why when the server knows (a switched-off connection, a limit); otherwise that it didn't answer. */}
						<span>
							{getOrpcErrorMessage(error, {
								fallback: t`${connection} didn't respond.`,
								allowServerMessage: true,
							})}
						</span>
					</span>
					<span className="flex flex-wrap gap-1.5">
						<Button size="sm" variant="secondary" onClick={retry}>
							<Trans>Try again</Trans>
						</Button>
						{/* Another connection can't fix a lost network or this server's own refusal. */}
						{isProviderFailure(error) && (
							<Button size="sm" variant="ghost" onClick={props.onChangeConnection}>
								<Trans>Change connection</Trans>
							</Button>
						)}
					</span>
				</div>
			)}
		</>
	);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			{props.header(messages)}
			{/* Follows the reply only while the reader is at the latest message; a saved thread opens on its last question. */}
			<ResumeActions
				hasEditableResume={sources.hasEditableResume}
				applicationId={props.applicationId}
				company={props.company}
				enabled={rows.some((row, index) => row.hasAnswer && (!busy || index !== rows.length - 1))}
			>
				<MessageScrollerProvider autoScroll defaultScrollPosition="last-anchor">
					<div className="relative min-h-0 flex-1">
						<MessageScroller>
							<MessageScrollerViewport aria-label={t`Conversation`}>
								{/* Announced when the answer is complete, not token by token. */}
								<MessageScrollerContent aria-busy={busy} className={cn(contentClass[variant], "flex")}>
									{messages.length === 0 && (
										<MessageScrollerItem>
											{!busy && props.empty(send)}
											{footer}
										</MessageScrollerItem>
									)}
									{rows.map(({ message, used, repeated, approvals, storyApproval }, index) => (
										<MessageScrollerItem key={message.id} messageId={message.id} scrollAnchor={message.role === "user"}>
											<MessageView
												message={message}
												used={used}
												sentRepeats={repeated}
												streaming={busy && index === messages.length - 1}
												enter={!initialIds.has(message.id)}
												knowledge={knowledge}
												company={props.company}
												applicationId={props.applicationId}
												readOnly={readOnly || index !== messages.length - 1}
												onAnswer={answer}
											/>
											{approvals &&
												(storyApproval && !knowledge.loaded ? (
													<SourceStatus error={knowledge.isError} retry={knowledge.retry} />
												) : (
													<ToolApprovals
														message={message}
														disabled={readOnly || busy || index !== messages.length - 1}
														facts={knowledge.all}
														stories={knowledge.allStories}
														storyEditor={storyEditor}
														onDecision={(decision) => {
															void addToolApprovalResponse(decision);
														}}
													/>
												))}
											{message === lastWithheld && <HistoryCutoff cutoffAt={history.data?.cutoffAt ?? null} />}
											{index === messages.length - 1 && footer}
										</MessageScrollerItem>
									))}
								</MessageScrollerContent>
							</MessageScrollerViewport>
							<MessageScrollerButton>
								<Icon name="arrow-down" size={16} />
								<Trans>Latest</Trans>
							</MessageScrollerButton>
						</MessageScroller>
					</div>
				</MessageScrollerProvider>
			</ResumeActions>

			{props.suggestions && props.suggestions.length > 0 && messages.length > 0 && !busy && !readOnly && (
				<div className={cn("flex flex-wrap gap-1.5 pt-2", variant === "sheet" && "px-6")}>
					{props.suggestions.map((suggestion) => (
						<Chip key={suggestion} onClick={() => send(suggestion)}>
							{suggestion}
						</Chip>
					))}
				</div>
			)}
			<Composer
				{...props}
				privacy={(attached) => props.privacy({ earlier, withheld: messages.length - earlier, attached })}
				streaming={busy}
				disabled={readOnly}
				ensureThread={() => Promise.resolve(threadId)}
				onSend={send}
				onStop={() => void stopReply()}
			/>
		</div>
	);
}

// A streaming reply replaces the message array many times. Keep the parsed context
// stable across chunks without retaining a question after its metadata is discarded.
type Sent = { context: Used["context"]; key: string };
const sentContexts = new WeakMap<object, Sent | null>();
function sentContext(metadata: unknown) {
	if (!metadata || typeof metadata !== "object") return null;
	const previous = sentContexts.get(metadata);
	if (previous !== undefined) return previous;
	const parsed = usedSchema.safeParse(metadata);
	const sent = parsed.success ? { context: parsed.data.context, key: JSON.stringify(parsed.data.context) } : null;
	sentContexts.set(metadata, sent);
	return sent;
}

/** Match each answer with the latest question and the context of the previous answer in one pass. */
function conversationRows(messages: readonly UIMessage[]) {
	let question: Sent | null = null;
	let previous: string | undefined;
	return messages.map((message) => {
		if (message.role === "user") question = sentContext(message.metadata);
		const assistant = message.role === "assistant";
		const repeated = assistant && question !== null && question.key === previous;
		if (assistant) previous = question?.key;
		return {
			message,
			used: assistant ? (question?.context ?? null) : null,
			repeated,
			hasAnswer: assistant && message.parts.some((part) => part.type === "text" && part.text.trim() !== ""),
			approvals: partsOf(message).some((part) => part.state === "approval-requested"),
			storyApproval: partsOf(message).some(
				(part) => part.type === "tool-save_story" && part.state === "approval-requested",
			),
			memory: partsOf(message).some((part) => part.type === "tool-remember_fact" && part.state === "output-available"),
		};
	});
}

// ---- One message ----

type MessageViewProps = {
	message: UIMessage;
	/** The sources shared by the question preceding this answer. */
	used: Used["context"] | null;
	/** It sent the same as the answer before: the Sent row moves behind a button in the Copy row. */
	sentRepeats: boolean;
	streaming: boolean;
	enter: boolean;
	knowledge: Knowledge;
	company: string | undefined;
	/** About one application: its facts are private to it, and the application itself is implied. */
	applicationId: string | null;
	readOnly: boolean;
	onAnswer: (toolCallId: string, answer: string) => void;
};

/** Memoized: while a reply streams, only its own message re-renders; the ones above keep their props. */
const MessageView = memo(function MessageView({
	message,
	used,
	sentRepeats,
	streaming,
	enter,
	knowledge,
	company,
	applicationId,
	readOnly,
	onAnswer,
}: MessageViewProps) {
	const text = textOf(message);
	const scoped = applicationId !== null;
	const [showSent, setShowSent] = useState(false);

	if (message.role === "user") {
		const files = partsOf(message).filter((part) => part.type === "file") as Array<Part & { filename?: string }>;
		return (
			<div className={cn("group/message grid justify-items-end gap-1", enter && ENTER_CLASS)}>
				{text && (
					<p
						dir="auto"
						className={cn(
							"max-w-[80%] rounded-lg bg-sunken px-3.5 py-2.5 text-sm whitespace-pre-wrap",
							scoped ? "leading-5" : "leading-[21px]",
						)}
					>
						{text}
					</p>
				)}
				{files.map((file, index) => (
					<span key={index} className="flex items-center gap-1 rounded-sm bg-sunken px-2 py-1 text-xs text-ink-2">
						<Icon name="paperclip" size={14} />
						{file.filename ?? t`Attachment`}
					</span>
				))}
				{text && !streaming && <RememberMessage message={message} applicationId={applicationId} company={company} />}
			</div>
		);
	}

	const sources = agentWebSources(message);
	const failedWeb = message.parts.findLast(
		(part) => (part.type === "tool-read_page" || part.type === "tool-search_web") && agentWebFailure(part),
	);
	const webFailure = failedWeb && agentWebFailure(failedWeb);
	const questions = partsOf(message).filter((part) => part.type === "tool-ask_user_question");
	const stories = outputsOf(message, "save_story").flatMap((part) => {
		const parsed = storySchema.safeParse(part.output);
		return parsed.success ? [parsed.data] : [];
	});
	const applications = outputsOf(message, "list_opportunities").flatMap((part) => {
		const parsed = opportunitiesSchema.safeParse(part.output);
		return parsed.success ? parsed.data : [];
	});

	return (
		<div className={cn("grid min-w-0 gap-3", enter && ENTER_CLASS)}>
			{failedWeb?.type === "tool-read_page" && "state" in failedWeb && failedWeb.state === "output-available" && (
				<p className="text-xs text-ink-3">
					<Trans>Enhanced reading unavailable; used the built-in reader.</Trans>
				</p>
			)}
			{webFailure && (
				<WebAccessAttention failure={webFailure} operation={failedWeb?.type === "tool-read_page" ? "read" : "search"} />
			)}
			{text && (
				// min-w-0 lets a wide table scroll inside its own box instead of stretching the column.
				<div className={cn("min-w-0 text-ink", scoped ? "text-sm/[22px]" : "text-[15px]")}>
					<AssistantMarkdown text={text} />
				</div>
			)}

			{questions.map((part, index) => (
				<QuestionCard
					key={part.toolCallId ?? index}
					part={part}
					readOnly={readOnly}
					busy={streaming}
					onAnswer={onAnswer}
				/>
			))}

			{sources.length > 0 && !scoped && (
				<div className="grid gap-1 text-xs">
					<span className="font-medium text-ink-3">
						<Trans>Sources</Trans>
					</span>
					{sources.map((source) => (
						<a
							key={source.url}
							href={source.url}
							target="_blank"
							rel="noreferrer"
							className="truncate text-accent-text underline underline-offset-2"
						>
							{source.title?.trim() || source.url}
						</a>
					))}
				</div>
			)}

			{/* An answer that never came was sent nothing; a stopped one still shows what it was given. Repeats of the
			    answer before stay one click away, so a long thread doesn't list the same row under every answer. */}
			{stories.map((story) => (
				<p key={story.id} className="flex flex-wrap items-center gap-1.5 text-sm text-accent-text">
					<Icon name="check-circle" size={18} />
					<Trans>Saved a story: {story.data.title}</Trans>
					<Link
						to="/dashboard/career/knowledge/stories/{-$storyId}"
						params={{ storyId: story.id }}
						className="underline underline-offset-2"
					>
						<Trans>View</Trans>
					</Link>
				</p>
			))}

			{!streaming && !scoped && <MemoryNotes message={message} knowledge={knowledge} company={company} />}

			{/* What went with the question, then Copy at the end of the same row. */}
			{!streaming && (text || (used && stories.length > 0)) && (
				<div className="flex flex-wrap items-center gap-x-1.5 gap-y-2">
					{/* W12: in the workspace sheet the pages read and what was sent are one row of chips. */}
					{scoped && sources.length > 0 && (
						<>
							<span className="me-0.5 text-xs font-medium text-ink-3">
								<Trans>Sources</Trans>
							</span>
							{sources.map((source) => (
								<a
									key={source.url}
									href={source.url}
									target="_blank"
									rel="noreferrer"
									title={source.title?.trim() || source.url}
									className="inline-flex h-6 max-w-[220px] items-center gap-1 rounded-xs border border-line-2 px-2 text-xs font-medium text-ink-2 transition-colors duration-quick hover:bg-hover hover:text-ink"
								>
									<Icon name="globe-simple" size={14} className="shrink-0" />
									<span className="truncate">{sourceHost(source.url)}</span>
								</a>
							))}
						</>
					)}
					{/* An answer that never came was sent nothing; a stopped one still shows what it was given. Repeats of
					    the answer before stay one click away, so a long thread doesn't list the same row under every answer. */}
					{used && (!sentRepeats || applications.length > 0 || showSent) && (
						<UsedChips
							used={used}
							applications={scoped ? [] : applications}
							applicationId={applicationId}
							short={scoped}
						/>
					)}
					{text && (
						<div className="ms-auto flex gap-1">
							{scoped ? (
								<IconButton
									icon="copy"
									label={t`Copy`}
									size="icon-sm"
									className="text-ink-2"
									onClick={() => void copyToClipboard(text, t`Answer copied`)}
								/>
							) : (
								<Button
									size="sm"
									variant="ghost"
									className="text-ink-2"
									onClick={() => void copyToClipboard(text, t`Answer copied`)}
								>
									<Icon name="copy" size={16} />
									<Trans>Copy</Trans>
								</Button>
							)}
							{sentRepeats && used && applications.length === 0 && (
								<Button
									size="sm"
									variant="ghost"
									className="text-ink-2"
									aria-expanded={showSent}
									onClick={() => setShowSent((current) => !current)}
								>
									<Trans>What was sent</Trans>
								</Button>
							)}
							<AddToResume text={text} iconOnly={scoped} />
						</div>
					)}
				</div>
			)}

			{/* W12: in the workspace sheet the offer to remember follows the sources. */}
			{!streaming && scoped && <MemoryNotes message={message} knowledge={knowledge} company={company} />}
		</div>
	);
});

// ---- "Sent": what went with the question for this answer, each group opening the exact items ----

type UsedChipsProps = {
	used: Used["context"];
	applications: z.infer<typeof opportunitiesSchema>;
	applicationId: string | null;
	/** "Sent" instead of "Sent with your message", where the row also lists sources (W12). */
	short?: boolean;
};

/** "lumen.example/customers": the host and path a source chip shows. */
const sourceHost = (url: string) => {
	try {
		const parsed = new URL(url);
		return `${parsed.host.replace(/^www\./, "")}${parsed.pathname === "/" ? "" : parsed.pathname}`;
	} catch {
		return url;
	}
};

const linkClass = "text-[13px] leading-[19px] text-ink hover:underline underline-offset-2";

function SourceStatus({ error, retry }: { error: boolean; retry: () => void }) {
	return error ? (
		<Button variant="ghost" size="sm" onClick={retry}>
			<Trans>Try again</Trans>
		</Button>
	) : (
		<Spinner />
	);
}

// Resolve the recorded IDs only when that popover opens, against current Knowledge.
function FactSources({ ids }: { ids: string[] }) {
	const facts = useCoachFacts();
	if (!facts.data)
		return (
			<li>
				<SourceStatus error={facts.isError} retry={() => void facts.refetch()} />
			</li>
		);
	const byId = new Map(facts.data.map((fact) => [fact.id, fact]));
	return ids.map((id) => {
		const fact = byId.get(id);
		return (
			<li key={id}>
				{fact ? (
					<Link to="/dashboard/career/knowledge/facts" search={{ highlight: id }} className={linkClass}>
						{fact.text}
					</Link>
				) : (
					<span className="text-[13px] text-ink-3">
						<Trans>A fact you've since forgotten</Trans>
					</span>
				)}
			</li>
		);
	});
}

function StorySources({ ids, applicationId }: { ids: string[]; applicationId: string | null }) {
	const stories = useCoachStories(applicationId);
	if (!stories.data)
		return (
			<li>
				<SourceStatus error={stories.isError} retry={() => void stories.refetch()} />
			</li>
		);
	const byId = new Map(stories.data.map((story) => [story.id, story]));
	return ids.map((id) => {
		const story = byId.get(id);
		return (
			<li key={id}>
				{story ? (
					<Link to="/dashboard/career/knowledge/stories/{-$storyId}" params={{ storyId: id }} className={linkClass}>
						{story.data.title}
					</Link>
				) : (
					<span className="text-[13px] text-ink-3">
						<Trans>A story you've since deleted</Trans>
					</span>
				)}
			</li>
		);
	});
}

function UsedChips({ used, applications, applicationId, short }: UsedChipsProps) {
	const chips: ReactNode[] = [];

	if (used.facts.length > 0)
		chips.push(
			<UsedChip key="facts" label={plural(used.facts.length, { one: "# fact", other: "# facts" })} title={t`Facts`}>
				<FactSources ids={used.facts} />
			</UsedChip>,
		);
	if (used.stories.length > 0)
		chips.push(
			<UsedChip
				key="stories"
				label={plural(used.stories.length, { one: "# story", other: "# stories" })}
				title={t`Stories`}
			>
				<StorySources ids={used.stories} applicationId={applicationId} />
			</UsedChip>,
		);
	if (used.preferences)
		chips.push(
			<UsedChip
				key="preferences"
				label={t({
					message: "Preferences",
					context: "Career preferences: the roles, places, pay and ways of working you want",
				})}
				title={t({
					message: "Preferences",
					context: "Career preferences: the roles, places, pay and ways of working you want",
				})}
			>
				<PreferencesList />
			</UsedChip>,
		);
	if (applications.length > 0)
		chips.push(
			<UsedChip
				key="applications"
				label={plural(applications.length, { one: "# application", other: "# applications" })}
				title={t`Applications`}
			>
				{applications.map((application) => (
					<li key={application.id}>
						<Link
							to="/dashboard/applications/$applicationId/{-$tab}"
							params={{ applicationId: application.id }}
							className={linkClass}
						>
							{application.company} · {application.role}
						</Link>
					</li>
				))}
			</UsedChip>,
		);
	if (used.offers.length > 0)
		chips.push(
			<UsedChip
				key="offers"
				label={plural(used.offers.length, { one: "# saved offer", other: "# saved offers" })}
				title={t`Saved offers`}
			>
				<OffersList ids={used.offers} className={linkClass} />
			</UsedChip>,
		);

	if (chips.length === 0) return null;
	return (
		<div className="flex flex-wrap items-center gap-1.5">
			<span className={cn("me-0.5 text-xs text-ink-3", short && "font-medium")}>
				{short ? (
					<Trans context="What went to the AI provider with a message">Sent</Trans>
				) : (
					<Trans context="What went to the AI provider with a message">Sent with your message</Trans>
				)}
			</span>
			{chips}
		</div>
	);
}

function PreferencesList() {
	const { data: profile } = useQuery(orpc.career.profile.queryOptions());
	if (!profile)
		return (
			<li>
				<Spinner />
			</li>
		);
	const rows = [
		{ label: t`Roles`, value: profile.targetRoles.join(", ") },
		{ label: t`Locations`, value: profile.locations.join(", ") },
		{ label: t`What matters`, value: profile.priorities },
	].filter((row) => row.value);
	return (
		<>
			{rows.map((row) => (
				<li key={row.label} className="grid gap-0.5 text-[13px] leading-[19px]">
					<span className="text-xs text-ink-3">{row.label}</span>
					<span className="line-clamp-3">{row.value}</span>
				</li>
			))}
			<li>
				<Link
					to="/dashboard/career/knowledge/preferences"
					className="text-[13px] text-accent-text underline underline-offset-2"
				>
					<Trans>Open preferences</Trans>
				</Link>
			</li>
		</>
	);
}

function OffersList({ ids, className }: { ids: string[]; className: string }) {
	const { data } = useQuery(orpc.career.savedItems.queryOptions({ input: { kind: "offer" } }));
	if (!data)
		return (
			<li>
				<Spinner />
			</li>
		);
	return (
		<>
			{ids.map((id) => {
				const offer = data.find((item) => item.id === id);
				return (
					<li key={id}>
						<Link to="/dashboard/career/offers" className={className}>
							{offer?.application ? `${offer.application.company} · ${offer.application.role}` : t`A saved offer`}
						</Link>
					</li>
				);
			})}
		</>
	);
}

// ---- Memory: one proposal per answer; automatic saves can be undone ----

const dismissedKey = (toolCallId: string) => `career-memory-dismissed:${toolCallId}`;
const isDismissed = (toolCallId: string) => {
	try {
		return localStorage.getItem(dismissedKey(toolCallId)) === "1";
	} catch {
		return false;
	}
};

type MemoryNotesProps = { message: UIMessage; knowledge: Knowledge; company: string | undefined };

function MemoryNotes({ message, knowledge, company }: MemoryNotesProps) {
	const remembers = outputsOf(message, "remember_fact").flatMap((part): Remember[] => {
		const parsed = rememberSchema.safeParse(part.output);
		return parsed.success && part.toolCallId ? [{ ...parsed.data, toolCallId: part.toolCallId }] : [];
	});
	const proposed = remembers.filter((item) => item.status === "proposed");
	const saved = remembers.filter((item) => item.status === "saved" && item.id);
	// Nothing until the facts are known, so a remembered fact never flashes as a question.
	if (!knowledge.loaded || remembers.length === 0) return null;
	return (
		<>
			{proposed.length > 0 && <Proposal items={proposed} knowledge={knowledge} company={company} />}
			{saved.map((item) => (
				<AutoRemembered
					key={item.toolCallId}
					id={item.id ?? ""}
					text={item.fact.text}
					knowledge={knowledge}
					company={company}
				/>
			))}
		</>
	);
}

const addedAs = (category: FactCategory) =>
	({
		accomplishment: t`Added to Knowledge as an accomplishment.`,
		experience: t`Added to Knowledge as an experience.`,
		skill: t`Added to Knowledge as a skill.`,
		preference: t`Added to Knowledge as a preference.`,
	})[category];

type ProposalProps = { items: Remember[]; knowledge: Knowledge; company: string | undefined };

function Proposal({ items, knowledge, company }: ProposalProps) {
	const queryClient = useQueryClient();
	const [saved, setSaved] = useState<{ ids: string[]; category: FactCategory } | null>(null);
	const [dismissed, setDismissed] = useState(() => items.every((item) => isDismissed(item.toolCallId)));
	const [busy, setBusy] = useState(false);
	const [forgotten, setForgotten] = useState(false);

	// Remembered earlier (a reload): Knowledge has a fact quoted from the same message.
	const matched = knowledge.all.filter((fact) => {
		const messageId = "source" in fact ? (fact.source.kind === "user-message" ? fact.source.id : null) : fact.messageId;
		return items.some((item) => messageId === item.fact.source.id && fact.text === item.fact.text);
	});
	const remembered =
		saved ??
		(matched[0] ? { ids: matched.map((fact) => fact.id), category: items[0]?.fact.category ?? "preference" } : null);

	const remember = async (selected: number[]) => {
		setBusy(true);
		try {
			const chosen = selected.flatMap((index) => (items[index] ? [items[index]] : []));
			const rows = await Promise.all(chosen.map((item) => client.career.saveFact(item.fact)));
			const ids = rows.flatMap((row) => (row ? [row.id] : []));
			// Nothing saved: each fact's source was forgotten, and forgotten stays forgotten.
			if (ids.length === 0) setForgotten(true);
			else setSaved({ ids, category: chosen[0]?.fact.category ?? "preference" });
			void refreshFactSources(queryClient);
		} catch (error) {
			// The server's reason (the quote isn't in the message, it's gone) says more than "try again".
			toastError(error, t`Couldn't remember that. Try again.`, { allowServerMessage: true });
		} finally {
			setBusy(false);
		}
	};

	const dismiss = () => {
		try {
			for (const item of items) localStorage.setItem(dismissedKey(item.toolCallId), "1");
		} catch {
			// Not now still applies until the page reloads.
		}
		setDismissed(true);
	};

	const first = remembered?.ids[0];
	if (forgotten)
		return (
			<p className="flex items-center gap-1.5 text-sm text-ink-3">
				<Icon name="info" size={18} />
				<Trans>Not saved — this fact was forgotten before.</Trans>
			</p>
		);
	return (
		<MemoryProposal
			question={
				company
					? t`Remember for ${company} only?`
					: items.length > 1
						? plural(items.length, { one: "Remember # fact?", other: "Remember # facts?" })
						: t`Remember this for future coaching?`
			}
			facts={items.map((item) => item.fact.text)}
			state={remembered ? "remembered" : dismissed ? "dismissed" : "pending"}
			busy={busy}
			remembered={
				<>
					{company
						? t`Saved to Knowledge, private to this application.`
						: remembered && remembered.ids.length > 1
							? plural(remembered.ids.length, {
									one: "Added # fact to Knowledge.",
									other: "Added # facts to Knowledge.",
								})
							: addedAs(remembered?.category ?? "preference")}
					{first && (
						<Link
							to="/dashboard/career/knowledge/facts"
							search={{ highlight: first }}
							className="underline underline-offset-2"
						>
							<Trans>View</Trans>
						</Link>
					)}
				</>
			}
			onRemember={(selected) => void remember(selected)}
			onDismiss={dismiss}
			note={company ? t`Private to this application` : undefined}
		/>
	);
}

type AutoRememberedProps = { id: string; text: string; knowledge: Knowledge; company: string | undefined };

/**
 * Memory mode Automatically: the fact is already saved, with Undo. A fact remembered in a job's workspace is private
 * to that job until the user chooses to use it for all applications. Hidden once it's forgotten.
 */
function AutoRemembered({ id, text, knowledge, company }: AutoRememberedProps) {
	const queryClient = useQueryClient();
	const [undone, setUndone] = useState(false);
	const [sharing, setSharing] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const fact = knowledge.all.find((item) => item.id === id);
	if (undone || !fact) return null;

	const undo = async () => {
		setUndone(true);
		try {
			await client.career.forgetFact({ id });
			void refreshFactSources(queryClient);
		} catch (error) {
			setUndone(false);
			toastError(error, t`Couldn't undo that. Try again.`);
		}
	};

	const share = async () => {
		setSharing(true);
		try {
			await client.career.updateFact({ id, share: true });
			await refreshFactSources(queryClient);
		} catch (error) {
			toastError(error, t`Couldn't share that fact. Try again.`, { allowServerMessage: true });
		} finally {
			setSharing(false);
		}
	};

	const name = company ?? fact.company;
	// Icon in its own column, the quote beside it (two lines until Show all) with its actions inline after it.
	const long = text.length > 160;
	return (
		<div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-1.5 text-sm text-ink-2">
			<Icon name="check-circle" size={18} className="mt-0.5 text-accent-text" />
			<p dir="auto">
				<span className={cn(long && !expanded && "line-clamp-2 block")}>
					{fact.applicationId !== null && name ? (
						<Trans>
							Remembered for {name} only: “{text}”
						</Trans>
					) : (
						<Trans>Remembered: “{text}”</Trans>
					)}
				</span>{" "}
				{long && (
					<>
						<button
							type="button"
							aria-expanded={expanded}
							className="font-medium text-ink underline underline-offset-2"
							onClick={() => setExpanded((current) => !current)}
						>
							{expanded ? <Trans>Show less</Trans> : <Trans>Show all</Trans>}
						</button>{" "}
						<span aria-hidden="true">·</span>{" "}
					</>
				)}
				{fact.applicationId !== null && (
					<>
						<button
							type="button"
							disabled={sharing}
							className="font-medium text-ink underline underline-offset-2 disabled:opacity-60"
							onClick={() => void share()}
						>
							<Trans>Use for all applications</Trans>
						</button>{" "}
						<span aria-hidden="true">·</span>{" "}
					</>
				)}
				<button type="button" className="font-medium text-ink underline underline-offset-2" onClick={() => void undo()}>
					<Trans>Undo</Trans>
				</button>
			</p>
		</div>
	);
}

// ---- Remember a message on demand, in any memory mode: the user reviews the words, kind and scope first ----

// ---- Hand an answer to a resume's assistant: it proposes the edits there, for review ----

type ResumeActionsProps = {
	hasEditableResume: boolean | undefined;
	applicationId: string | null;
	company: string | undefined;
	enabled: boolean;
	children: ReactNode;
};

type AnswerMenu = { handle: ReturnType<typeof createDropdownMenuHandle<string>>; preload: () => void };
const ResumeMenu = createContext<AnswerMenu | null>(null);

function AddToResume({ text, iconOnly }: { text: string; iconOnly: boolean }) {
	const menu = useContext(ResumeMenu);
	if (!menu) return null;
	return (
		<DropdownMenuTrigger
			handle={menu.handle}
			onFocus={menu.preload}
			onMouseDown={(event) => {
				if (event.button === 0) menu.preload();
			}}
			payload={text}
			render={
				iconOnly ? (
					<Button size="icon-sm" variant="ghost" className="text-ink-2" aria-label={t`Add to resume`} />
				) : (
					<Button size="sm" variant="ghost" className="text-ink-2" />
				)
			}
		>
			<Icon name="file-plus" size={16} />
			{!iconOnly && <Trans>Add to resume</Trans>}
		</DropdownMenuTrigger>
	);
}

// One subscription and one popup for all answers. The selected answer travels
// with its trigger and is handed to the new composer only on explicit selection.
function ResumeActions({ applicationId, company, enabled, hasEditableResume, children }: ResumeActionsProps) {
	const [handle] = useState(() => createDropdownMenuHandle<string>());
	const queryClient = useQueryClient();
	const menu = { handle, preload: () => void queryClient.prefetchQuery(orpc.documents.choices.queryOptions()) };
	const { session } = useRouteContext({ strict: false });
	const userId = session?.user.id;
	// The source summary already knows whether to show the trigger. Load names on demand,
	// falling back to the full list if the summary failed.
	const [open, setOpen] = useState(false);
	const load = enabled && (open || hasEditableResume === undefined);
	const { data, isError, refetch } = useQuery({
		...orpc.documents.choices.queryOptions(),
		enabled: load,
		// Keep one observer while chat is visible. Closing and reopening during a slow read
		// can reuse that request without fetching on background invalidations.
		subscribed: enabled && hasEditableResume !== false,
	});
	const resumes = (data ?? []).filter((document) => document.type === "resume" && !document.isLocked);
	const available = enabled && (hasEditableResume ?? resumes.length > 0) && !!userId;
	return (
		<>
			<ResumeMenu value={available ? menu : null}>{children}</ResumeMenu>
			{available && userId && (
				<DropdownMenu handle={handle} onOpenChange={setOpen}>
					{({ payload }) =>
						!payload ? null : !data || !resumes.length ? (
							<DropdownMenuContent align="start" className="w-64">
								{isError ? (
									<DropdownMenuItem closeOnClick={false} onClick={() => void refetch()}>
										<Trans>Try again</Trans>
									</DropdownMenuItem>
								) : (
									<p role="status" className="px-2 py-1.5 text-sm text-ink-2">
										{data ? t`No results found.` : t`Loading…`}
									</p>
								)}
							</DropdownMenuContent>
						) : (
							<ResumeOptions
								text={payload}
								userId={userId}
								applicationId={applicationId}
								company={company}
								resumes={resumes}
							/>
						)
					}
				</DropdownMenu>
			)}
		</>
	);
}

type ResumeOptionsProps = Pick<ResumeActionsProps, "applicationId" | "company"> & {
	text: string;
	userId: string;
	resumes: DocumentChoice[];
};

function ResumeOptions({ text, userId, applicationId, company, resumes }: ResumeOptionsProps) {
	const navigate = useNavigate();
	const forJob = applicationId ? resumes.filter((resume) => resume.application?.id === applicationId) : [];
	const others = applicationId ? resumes.filter((resume) => resume.application?.id !== applicationId) : resumes;
	const open = (resumeId: string) => {
		const ask = t`Add this to my resume where it fits. Propose the edits for me to review:\n\n${text}`.slice(0, 2000);

		handToAssistant(userId, resumeId, ask);
		void navigate({ to: "/builder/$resumeId", params: { resumeId } });
	};
	const item = (resume: (typeof resumes)[number]) => (
		<DropdownMenuItem key={resume.id} onClick={() => open(resume.id)}>
			<span className="truncate">{resume.name}</span>
		</DropdownMenuItem>
	);

	return (
		<DropdownMenuContent align="start" className="w-64">
			{forJob.length > 0 && (
				<DropdownMenuGroup>
					<DropdownMenuLabel>{company ? t`Copies for ${company}` : t`Copies for this job`}</DropdownMenuLabel>
					{forJob.map(item)}
				</DropdownMenuGroup>
			)}
			{others.length > 0 && (
				<DropdownMenuGroup>
					<DropdownMenuLabel>
						<Trans>Open in the resume's assistant</Trans>
					</DropdownMenuLabel>
					{others.map(item)}
				</DropdownMenuGroup>
			)}
		</DropdownMenuContent>
	);
}

// ---- Knowledge changed: earlier messages no longer go to the AI ----

function HistoryCutoff({ cutoffAt }: { cutoffAt: Date | null }) {
	const { when } = useCareerTime();
	return (
		<TraceLine className="mt-6 text-[13px] text-ink-2">
			<TraceIcon>
				<Icon name="eye-slash" size={14} />
			</TraceIcon>
			<TraceTitle>
				{cutoffAt
					? t`Knowledge changed on ${when(cutoffAt)}. Messages above aren't sent to the AI anymore, so it won't remember them. Start a new conversation to keep context together.`
					: t`Messages above aren't sent to the AI anymore, so it won't remember them. Start a new conversation to keep context together.`}
			</TraceTitle>
		</TraceLine>
	);
}
