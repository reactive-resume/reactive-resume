import type { RouterOutput } from "@/libs/orpc/client";
import type { AnswerEvidence } from "@reactive-resume/schema/application-answers";
import type { CareerWorkspace } from "@reactive-resume/schema/career";
import type { ReactNode } from "react";
import { plural, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useId, useMemo, useState } from "react";
import { answerRelevance, answerScopeAllows, selectAnswerEvidence } from "@reactive-resume/schema/application-answers";
import { Button } from "@reactive-resume/ui/components/button";
import { Checkbox } from "@reactive-resume/ui/components/checkbox";
import { Dialog, DialogContent, DialogTitle, DialogFooter } from "@reactive-resume/ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@reactive-resume/ui/components/dropdown-menu";
import { Icon } from "@reactive-resume/ui/components/icon";
import { Input } from "@reactive-resume/ui/components/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@reactive-resume/ui/components/input-group";
import { NativeSelect } from "@reactive-resume/ui/components/native-select";
import { Sheet, SheetContent, SheetTitle } from "@reactive-resume/ui/components/sheet";
import { Textarea } from "@reactive-resume/ui/components/textarea";
import { toast } from "@reactive-resume/ui/components/toast";
import { downloadWithAnchor } from "@reactive-resume/utils/file";
import { useClosingValue } from "@/hooks/use-closing-value";
import { toastError } from "@/libs/error-message";
import { orpc } from "@/libs/orpc/client";

type SavedAnswer = RouterOutput["career"]["answers"]["list"][number];
type Answer = CareerWorkspace["answers"][number];
type AnswerLibraryProps = {
	applicationId: string;
	company: string;
	current?: Answer | undefined;
	disabled: boolean;
	renderActions?: (open: (mode: "list" | "save") => void) => ReactNode;
	onUse: (answer: Pick<Answer, "question" | "answer" | "factIds" | "aiOperationIds">) => void;
};
type Mode = "list" | "save" | "edit" | "reuse" | "delete";
const scopeLabel = (scope: SavedAnswer["scope"]) =>
	scope === "reusable" ? t`All employers` : scope === "employer" ? t`This employer` : t`This application`;

function RelevantCount({ applicationId, question }: { applicationId: string; question: string }) {
	const { data } = useQuery(orpc.career.answers.list.queryOptions({ input: { applicationId } }));
	const relevant = data?.filter((row) => row.canReuse && answerRelevance(row.question, question) >= 0.3).length;
	if (!relevant) return null;
	return (
		<span className="self-center text-xs text-ink-2">
			{plural(relevant, { one: "# relevant reviewed answer", other: "# relevant reviewed answers" })}
		</span>
	);
}

/** Every form question has a trigger. Only the open library needs observers, drafts and evidence controls. */
export function AnswerLibrary(props: AnswerLibraryProps) {
	const { applicationId, current, disabled, renderActions } = props;
	const [mode, setMode] = useState<Mode | null>(null);
	const [shown, onClosingComplete] = useClosingValue(mode);
	return (
		<>
			{renderActions ? (
				renderActions(setMode)
			) : (
				<div className="flex flex-wrap gap-2">
					{current && (
						<Button
							size="sm"
							variant="ghost"
							disabled={disabled || !current.question.trim() || !current.answer.trim()}
							onClick={() => setMode("save")}
						>
							<Trans>Save for other applications</Trans>
						</Button>
					)}
					<Button
						variant="link"
						className="h-auto p-0 text-sm/5 text-accent-text"
						disabled={disabled}
						onClick={() => setMode("list")}
					>
						<Trans>Use a saved answer</Trans>
					</Button>
					{current?.question && <RelevantCount applicationId={applicationId} question={current.question} />}
				</div>
			)}
			{shown && (
				<AnswerDialogs
					{...props}
					mode={shown}
					setMode={setMode}
					visible={mode !== null}
					onClosingComplete={onClosingComplete}
				/>
			)}
		</>
	);
}

type AnswerDialogsProps = AnswerLibraryProps & {
	mode: Mode;
	setMode: (mode: Mode | null) => void;
	visible: boolean;
	onClosingComplete: (open: boolean) => void;
};

type EvidenceOptionProps = {
	fieldId: string;
	kind: AnswerEvidence["kind"];
	id: string;
	title: string;
	detail?: string;
	checked: boolean;
	onToggle: (kind: AnswerEvidence["kind"], id: string) => void;
};

// Typing in a long answer should not re-render hundreds of checkboxes.
const EvidenceOption = memo(function EvidenceOption({
	fieldId,
	kind,
	id,
	title,
	detail,
	checked,
	onToggle,
}: EvidenceOptionProps) {
	const control = `${fieldId}-${kind}-${id}`;
	return (
		<label htmlFor={control} className="flex gap-2">
			<Checkbox id={control} checked={checked} onCheckedChange={() => onToggle(kind, id)} />
			{title}
			{detail !== undefined && <span className="text-xs whitespace-pre-wrap">{detail}</span>}
		</label>
	);
});

function AnswerDialogs({
	applicationId,
	company,
	current,
	onUse,
	mode,
	setMode,
	visible,
	onClosingComplete,
}: AnswerDialogsProps) {
	const { i18n } = useLingui();
	const fieldId = useId();
	const queryClient = useQueryClient();
	const [selected, setSelected] = useState<SavedAnswer | null>(null);
	const editing = mode === "save" || mode === "edit";
	const library = useQuery({
		...orpc.career.answers.list.queryOptions({ input: { applicationId } }),
		enabled: mode === "list",
		staleTime: 0,
	});
	// Evidence also includes the facts behind a story, which are absent from the direct factIds list.
	const references =
		mode === "reuse" && selected
			? {
					factIds: selected.evidence.flatMap((ref) => (ref.kind === "fact" ? [ref.id] : [])),
					storyIds: selected.storyIds,
				}
			: undefined;
	const needsEvidence = editing || Boolean(references?.factIds.length || references?.storyIds.length);
	const evidence = useQuery({
		...orpc.career.answers.evidence.queryOptions({ input: { applicationId, selected: references } }),
		enabled: needsEvidence,
		staleTime: 0,
	});
	// The answer library owns its list. Reuse only returns a copy, and the workspace owns saving it.
	const meta = { noInvalidate: true };
	const save = useMutation({ ...orpc.career.answers.save.mutationOptions(), meta });
	const reuse = useMutation({ ...orpc.career.answers.reuse.mutationOptions(), meta });
	const remove = useMutation({ ...orpc.career.answers.delete.mutationOptions(), meta });
	const [query, setQuery] = useState(current?.question ?? "");
	const [question, setQuestion] = useState(current?.question ?? "");
	const [answer, setAnswer] = useState(current?.answer ?? "");
	const [scope, setScope] = useState<SavedAnswer["scope"]>("employer");
	const [source, setSource] = useState<SavedAnswer["source"]>("application");
	const [factIds, setFactIds] = useState<string[]>(current?.factIds ?? []);
	const [storyIds, setStoryIds] = useState<string[]>([]);
	const [reviewEvidence, setReviewEvidence] = useState<AnswerEvidence[]>([]);
	const [reviewed, setReviewed] = useState(false);
	const [noEmployerWording, setNoEmployerWording] = useState(false);
	const busy = save.isPending || reuse.isPending || remove.isPending;
	const change = useCallback((action: () => void) => {
		action();
		setReviewed(false);
		setNoEmployerWording(false);
	}, []);
	const toggle = useCallback(
		(kind: AnswerEvidence["kind"], id: string) => {
			const update = (ids: string[]) => (ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]);
			change(() => (kind === "fact" ? setFactIds(update) : setStoryIds(update)));
		},
		[change],
	);
	const open = (next: Mode, row: SavedAnswer) => {
		setSelected(row);
		setQuestion(row.question);
		setAnswer(row.answer);
		setFactIds(row.factIds);
		setStoryIds(row.storyIds);
		setScope(row.scope);
		setSource(row.source);
		setReviewed(false);
		setNoEmployerWording(false);
		setQuery(current?.question ?? "");
		setMode(next);
	};
	const run = async (action: () => Promise<void>) => {
		try {
			await action();
		} catch (error) {
			void refresh();
			if (mode !== "delete") {
				setReviewed(false);
				void queryClient.invalidateQueries({ queryKey: orpc.career.answers.evidence.key() });
			}
			toastError(error, t`Couldn't update saved answers. Try again.`, { allowServerMessage: true });
		}
	};
	const copy = async (text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			toast.add({ description: t`Answer copied` });
		} catch {
			toast.add({ type: "error", description: t`Couldn't copy to the clipboard. Try again.` });
		}
	};
	const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.career.answers.list.key() });
	const submit = () =>
		run(async () => {
			if (mode === "reuse" && selected) {
				const result = await reuse.mutateAsync({
					id: selected.id,
					expectedRevision: selected.revision,
					applicationId,
					answer,
					reviewed: true,
				});
				onUse({
					question: current?.question || selected.question,
					answer: result.text,
					factIds: result.factIds,
					aiOperationIds: result.aiOperationIds ?? [],
				});
			} else {
				await save.mutateAsync({
					...(mode === "edit" && selected ? { id: selected.id, expectedRevision: selected.revision } : {}),
					applicationId,
					question,
					answer,
					aiOperationIds: source === "manual" ? [] : (selected?.aiOperationIds ?? current?.aiOperationIds ?? []),
					scope,
					source,
					factIds,
					storyIds,
					expectedEvidence: reviewEvidence,
					reviewed: true,
					noEmployerWording,
				});
				await refresh();
				toast.add({ description: t`Reviewed answer saved` });
			}
			setMode(null);
		});
	const { options, missingFacts, missingStories } = useMemo(() => {
		if (!editing) return { options: null, missingFacts: [], missingStories: [] };
		const availableFacts = (evidence.data?.facts ?? []).filter(
			(fact) => scope === "application" || fact.applicationId === null,
		);
		const availableFactIds = new Set(availableFacts.map((fact) => fact.id));
		const availableStories = (evidence.data?.stories ?? []).filter(
			(story) =>
				(scope === "application" || story.applicationId === null) &&
				story.data.factIds.every((id) => availableFactIds.has(id)),
		);
		const options = (
			<>
				{availableFacts.map(({ id, text }) => (
					<EvidenceOption
						key={id}
						fieldId={fieldId}
						kind="fact"
						id={id}
						title={text}
						checked={factIds.includes(id)}
						onToggle={toggle}
					/>
				))}
				{availableStories.map(({ id, data }) => (
					<EvidenceOption
						key={id}
						fieldId={fieldId}
						kind="story"
						id={id}
						title={data.title}
						detail={[data.situation, data.task, data.action, data.result, data.reflection].filter(Boolean).join("\n")}
						checked={storyIds.includes(id)}
						onToggle={toggle}
					/>
				))}
			</>
		);
		return {
			options,
			missingFacts: factIds.filter((id) => !availableFactIds.has(id)),
			missingStories: storyIds.filter((id) => !availableStories.some((story) => story.id === id)),
		};
	}, [editing, evidence.data, scope, fieldId, factIds, storyIds, toggle]);
	const rows = (mode === "list" ? (library.data ?? []) : [])
		.map((row) => ({
			row,
			score: Math.max(
				answerRelevance(row.question, query),
				query && row.answer.toLocaleLowerCase().includes(query.toLocaleLowerCase()) ? 1 : 0,
			),
		}))
		.filter(({ score }) => score > 0)
		.sort((a, b) => b.score - a.score);
	const confirmReview = (checked: boolean) => {
		setReviewEvidence(
			selectAnswerEvidence(evidence.data?.facts ?? [], evidence.data?.stories ?? [], factIds, storyIds),
		);
		setReviewed(checked);
	};
	const title =
		mode === "list"
			? t`Use a saved answer`
			: mode === "reuse"
				? t`Review before you reuse it`
				: mode === "delete"
					? t`Delete saved answer`
					: t`Save for other applications`;

	return (
		<>
			<Sheet
				open={visible && mode === "list"}
				onOpenChange={(value) => !value && setMode(null)}
				onOpenChangeComplete={onClosingComplete}
			>
				<SheetContent closeLabel={t`Close`} className="w-[440px] max-w-[calc(100vw-16px)] gap-0 overflow-y-auto p-6">
					<header className="mb-4 flex items-center gap-3 pe-8">
						<SheetTitle className="flex-1">{title}</SheetTitle>
						<Button
							aria-label={t`Export saved answers`}
							variant="ghost"
							size="icon-sm"
							disabled={!library.data?.length}
							onClick={() =>
								downloadWithAnchor(
									new Blob([JSON.stringify(library.data, null, 2)], { type: "application/json" }),
									"reviewed-answers.json",
								)
							}
						>
							<Icon name="download-simple" />
						</Button>
					</header>
					<div className="grid gap-4">
						<InputGroup className="h-9 border-transparent bg-sunken shadow-none">
							<InputGroupAddon>
								<Icon name="magnifying-glass" />
							</InputGroupAddon>
							<InputGroupInput
								aria-label={t`Search saved answers`}
								placeholder={t`Search saved answers`}
								value={query}
								onChange={(event) => setQuery(event.target.value)}
							/>
						</InputGroup>
						{library.isPending && (
							<p role="status">
								<Trans>Loading saved answers…</Trans>
							</p>
						)}
						{library.isError && (
							<Button onClick={() => void library.refetch()}>
								<Trans>Retry</Trans>
							</Button>
						)}
						{!library.isPending && rows.length === 0 && (
							<p>
								<Trans>No matching saved answers. Clear the search to see all answers.</Trans>
							</p>
						)}
						{library.data && (
							<p className="t-small text-ink-3">
								{plural(rows.length, { one: "# saved", other: "# saved" })} · {t`for ${company}`}
							</p>
						)}
						{rows.map(({ row }) => (
							<section
								key={row.id}
								className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 border-b border-line py-3 [&>p]:col-span-full"
							>
								<h3 className="t-ui">{row.question}</h3>

								<p className="text-xs text-ink-2">
									{t`From ${row.employer}`} · {i18n.date(row.reviewedAt, { day: "numeric", month: "short" })} ·{" "}
									{plural(row.answer.trim().split(/\s+/).filter(Boolean).length, { one: "# word", other: "# words" })} ·{" "}
									{scopeLabel(row.scope)}
								</p>
								{row.stale ? (
									<p role="status" className="text-danger-text">
										<Trans>Evidence changed or was removed. Edit and review before reuse.</Trans>
									</p>
								) : (
									row.evidence.length > 0 &&
									!library.isFetching && (
										<p className="text-xs">
											<Trans>Linked evidence unchanged since review</Trans>
										</p>
									)
								)}
								{!answerScopeAllows(row, { id: applicationId, company }) && (
									<p>
										<Trans>Restricted to its employer or application.</Trans>
									</p>
								)}
								<div className="col-start-2 row-start-1 flex items-start gap-1">
									<Button
										size="sm"
										variant="secondary"
										disabled={!row.canReuse || library.isFetching}
										onClick={() => open("reuse", row)}
									>
										<Trans>Review and use</Trans>
									</Button>
									<Button
										size="sm"
										variant="ghost"
										disabled={!answerScopeAllows(row, { id: applicationId, company }) || library.isFetching}
										onClick={() => open("edit", row)}
									>
										<Trans>Edit</Trans>
									</Button>
									<DropdownMenu>
										<DropdownMenuTrigger
											render={<Button variant="ghost" size="icon-sm" aria-label={t`More saved answer actions`} />}
										>
											<Icon name="dots-three" />
										</DropdownMenuTrigger>
										<DropdownMenuContent>
											<DropdownMenuItem onClick={() => void copy(row.answer)}>
												<Trans>Copy</Trans>
											</DropdownMenuItem>
											<DropdownMenuItem onClick={() => open("delete", row)}>
												<Trans>Delete</Trans>
											</DropdownMenuItem>
										</DropdownMenuContent>
									</DropdownMenu>
								</div>
							</section>
						))}
					</div>
				</SheetContent>
			</Sheet>

			<Dialog
				open={visible && mode !== "list"}
				onOpenChangeComplete={onClosingComplete}
				onOpenChange={(value) => {
					if (!value && !busy) setMode(null);
				}}
			>
				<DialogContent aria-labelledby={`${fieldId}-title`} closeLabel={t`Close`} className="sm:max-w-[480px]">
					<DialogTitle id={`${fieldId}-title`}>{title}</DialogTitle>

					{mode === "delete" ? (
						<>
							<p>
								<Trans>Delete this library answer? Application drafts and submitted copies are kept.</Trans>
							</p>
							<Button
								loading={busy}
								onClick={() =>
									void run(async () => {
										if (!selected) return;
										await remove.mutateAsync({ id: selected.id, expectedRevision: selected.revision });
										await refresh();
										setMode("list");
									})
								}
							>
								<Trans>Delete saved answer</Trans>
							</Button>
						</>
					) : (
						<fieldset disabled={busy} className="grid gap-3">
							{mode !== "reuse" && (
								<>
									<p className="text-sm text-ink-2">
										<Trans>
											Review wording, employer context and every claim. Saving does not confirm Knowledge facts or send
											data to AI.
										</Trans>
									</p>
									{selected && (
										<p>
											{t`Source employer`}: {selected.employer}
										</p>
									)}
								</>
							)}
							{mode !== "reuse" ? (
								<label htmlFor={`${fieldId}-question`} className="grid gap-1">
									<Trans>Question</Trans>
									<Textarea
										id={`${fieldId}-question`}
										value={question}
										maxLength={2000}
										onChange={(event) => change(() => setQuestion(event.target.value))}
									/>
								</label>
							) : (
								<label htmlFor={`${fieldId}-question`} className="grid gap-1">
									<Trans>Question</Trans>
									<Input id={`${fieldId}-question`} value={current?.question || question} readOnly />
								</label>
							)}
							<div className="grid gap-1">
								<span className="flex items-baseline justify-between gap-2">
									<label htmlFor={`${fieldId}-answer`}>
										<Trans>Answer</Trans>
									</label>
									<span className="text-xs font-normal text-ink-3">{t`${i18n.number(answer.split(/\s+/).filter(Boolean).length)} words · ${i18n.number([...answer].length)} characters`}</span>
								</span>
								<Textarea
									id={`${fieldId}-answer`}
									className="resize-none"
									value={answer}
									maxLength={6000}
									onChange={(event) => change(() => setAnswer(event.target.value))}
								/>
							</div>
							{mode === "reuse" && (
								<div className="grid justify-items-start gap-1.5 text-sm text-ink-2">
									<p className="t-label">
										<Trans>Backed by</Trans>
									</p>
									{(evidence.data?.facts ?? []).map((fact) => (
										<span
											key={fact.id}
											className="inline-flex items-start gap-1.5 rounded-sm border border-line-2 px-2 py-1 text-xs/4 font-medium"
										>
											<Icon name="link-simple-horizontal" size={14} className="mt-px shrink-0" />
											{fact.text}
										</span>
									))}
									{(evidence.data?.stories ?? []).map((story) => (
										<p key={story.id}>
											{[
												story.data.title,
												story.data.situation,
												story.data.task,
												story.data.action,
												story.data.result,
												story.data.reflection,
											]
												.filter(Boolean)
												.join("\n")}
										</p>
									))}
									{selected && (
										<p className="text-xs/4 text-ink-3">{t`Written for ${selected.employer} on ${i18n.date(selected.createdAt, { day: "numeric", month: "short" })}. Saving sends nothing to AI and doesn't change Knowledge.`}</p>
									)}
								</div>
							)}
							{mode !== "reuse" && (
								<>
									<label htmlFor={`${fieldId}-scope`} className="grid gap-1">
										<Trans>Reuse scope</Trans>
										<NativeSelect
											id={`${fieldId}-scope`}
											value={scope}
											onChange={(event) => change(() => setScope(event.target.value as SavedAnswer["scope"]))}
										>
											{(["application", "employer", "reusable"] as const).map((value) => (
												<option key={value} value={value}>
													{scopeLabel(value)}
												</option>
											))}
										</NativeSelect>
									</label>
									<label htmlFor={`${fieldId}-source`} className="grid gap-1">
										<Trans>Answer source</Trans>
										<NativeSelect
											id={`${fieldId}-source`}
											value={source}
											onChange={(event) => change(() => setSource(event.target.value as SavedAnswer["source"]))}
										>
											<option value="manual">{t`Written manually`}</option>
											<option value="application">{t`Application answer`}</option>
											<option value="ai-assisted">{t`AI-assisted draft`}</option>
										</NativeSelect>
									</label>
									<p>
										<Trans>Supporting Knowledge facts and stories</Trans>
									</p>
									{options}
									{missingFacts.map((id) => (
										<Button
											key={id}
											variant="secondary"
											onClick={() => change(() => setFactIds(factIds.filter((value) => value !== id)))}
										>{t`Remove unavailable fact reference`}</Button>
									))}
									{missingStories.map((id) => (
										<Button
											key={id}
											variant="secondary"
											onClick={() => change(() => setStoryIds(storyIds.filter((value) => value !== id)))}
										>{t`Remove unavailable story reference`}</Button>
									))}
									{scope === "reusable" && (
										<label htmlFor={`${fieldId}-employer`} className="flex gap-2">
											<Checkbox
												id={`${fieldId}-employer`}
												checked={noEmployerWording}
												onCheckedChange={setNoEmployerWording}
											/>
											<Trans>I removed employer-specific wording and reviewed reuse across employers.</Trans>
										</label>
									)}
								</>
							)}
							<label htmlFor={`${fieldId}-review`} className="flex gap-2">
								<Checkbox id={`${fieldId}-review`} checked={reviewed} onCheckedChange={confirmReview} />
								{mode === "reuse" && selected ? (
									t`I removed wording about ${selected.employer} and checked every claim.`
								) : (
									<Trans>I reviewed this answer, its evidence and the application context.</Trans>
								)}
							</label>
							<DialogFooter>
								<Button variant="ghost" disabled={busy} onClick={() => setMode(null)}>
									<Trans>Cancel</Trans>
								</Button>
								<Button
									loading={busy}
									disabled={
										!reviewed ||
										!answer.trim() ||
										!question.trim() ||
										(needsEvidence && (evidence.isPending || evidence.isError)) ||
										(mode !== "reuse" &&
											(missingFacts.length > 0 ||
												missingStories.length > 0 ||
												(scope === "reusable" && !noEmployerWording)))
									}
									onClick={() => void submit()}
								>
									{mode === "reuse" ? t`Use reviewed answer` : t`Save reviewed answer`}
								</Button>
							</DialogFooter>
						</fieldset>
					)}
				</DialogContent>
			</Dialog>
		</>
	);
}
