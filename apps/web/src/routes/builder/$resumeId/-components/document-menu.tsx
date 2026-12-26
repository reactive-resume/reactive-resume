import { ph, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Button } from "@reactive-resume/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@reactive-resume/ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@reactive-resume/ui/components/dropdown-menu";
import { Icon } from "@reactive-resume/ui/components/icon";
import { toast } from "@reactive-resume/ui/components/toast";
import { isolate } from "@reactive-resume/utils/string";
import { NotesSectionBuilder } from "../-sidebar/right/sections/notes";
import { DocumentDetails } from "./document-details";
import { ChipInput } from "@/components/input/chip-input";
import { useDialogStore } from "@/dialogs/store";
import { TranslateResume } from "@/features/assistant/translate-resume";
import { InlineNameInput } from "@/features/documents/inline-name-input";
import { useExistingTags } from "@/features/documents/tag-suggestions";
import { showKeyboardShortcuts } from "@/features/keyboard-shortcuts/store";
import { savePendingChanges, saveResumeMetadata } from "@/features/resume/builder/draft";
import {
	useCurrentBuilderResumeSelector,
	useCurrentResume,
	useCurrentResumeReader,
	usePatchResume,
	useResumeStore,
} from "@/features/resume/builder/draft";
import { setResumeLocked } from "@/features/resume/builder/lock";
import { DocumentMenuTrigger } from "@/features/resume/editor/chrome";
import { SaveStatus } from "@/features/resume/editor/save-status";
import { useEditorStore } from "@/features/resume/editor/store";
import { useResumeExport } from "@/features/resume/export/use-resume-export";
import { getResumeErrorMessage } from "@/libs/error-message";
import { orpc } from "@/libs/orpc/client";

type DocumentDialog = "rename" | "tags" | "notes" | "details" | "translate" | null;

/**
 * The document name in the editor bar opens the document menu: rename, duplicate, lock, notes,
 * details, print and delete.
 */
export function DocumentMenu() {
	const helpRequested = useRef(false);
	const renameRequested = useRef(false);
	const menuTrigger = useRef<HTMLButtonElement>(null);
	const id = useCurrentBuilderResumeSelector((resume) => resume.id);
	const name = useCurrentBuilderResumeSelector((resume) => resume.name);
	const isLocked = useCurrentBuilderResumeSelector((resume) => resume.isLocked);
	const tags = useCurrentBuilderResumeSelector((resume) => resume.tags);
	const [dialog, setDialog] = useState<DocumentDialog>(null);
	const saveMetadata = (values: { name?: string; tags?: string[] }) =>
		saveResumeMetadata(id, (expectedUpdatedAt, options) =>
			orpc.resume.update.call({ id, ...values, expectedUpdatedAt }, options),
		);

	return (
		<>
			{dialog === "rename" && !isLocked ? (
				<>
					<h1 className="sr-only" dir="auto">
						{name}
					</h1>
					<InlineNameInput
						key={id}
						name={name}
						disabled={isLocked}
						onSave={(next) => saveMetadata({ name: next })}
						onDone={() => setDialog(null)}
					/>
				</>
			) : (
				<DropdownMenu
					onOpenChangeComplete={(open) => {
						if (open) return;
						// Both wait for the menu to finish closing, so its focus return can't land after them.
						if (helpRequested.current) {
							helpRequested.current = false;
							showKeyboardShortcuts(menuTrigger.current);
						}
						if (renameRequested.current) {
							renameRequested.current = false;
							setDialog("rename");
						}
					}}
				>
					<DropdownMenuTrigger ref={menuTrigger} render={<DocumentMenuTrigger name={name} isLocked={isLocked} />} />
					<DropdownMenuContent align="start" className="w-[248px]">
						<DocumentMenuItems
							onOpenDialog={(next) => {
								if (next === "rename") renameRequested.current = true;
								else setDialog(next);
							}}
							onHelp={() => {
								helpRequested.current = true;
							}}
						/>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			<SaveStatus />
			{dialog === "translate" && <TranslateResume resumeId={id} onClose={() => setDialog(null)} />}
			{dialog === "tags" && (
				<BuilderTagsDialog
					key={id}
					tags={tags}
					locked={isLocked}
					onSave={(tags) => saveMetadata({ tags })}
					onClose={() => setDialog(null)}
				/>
			)}

			<Dialog open={dialog === "notes"} onOpenChange={(open) => !open && setDialog(null)}>
				<DialogContent closeLabel={t`Close`}>
					<DialogHeader>
						<DialogTitle>
							<Trans>Notes</Trans>
						</DialogTitle>
					</DialogHeader>
					{/* The notes section says what they are for itself. */}
					<NotesSectionBuilder />
					{/* Notes save as you type, so the dialog ends with Done, not an accent (X3). */}
					<DialogFooter className="items-center">
						<NotesSaveState />
						<Button variant="secondary" onClick={() => setDialog(null)}>
							<Trans>Done</Trans>
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<Dialog open={dialog === "details"} onOpenChange={(open) => !open && setDialog(null)}>
				<DialogContent closeLabel={t`Close`}>
					<DocumentDetails />
				</DialogContent>
			</Dialog>
		</>
	);
}

/** Whether the notes have reached the server: the resume's own save state, in a word. */
function NotesSaveState() {
	const status = useResumeStore((state) => state.saveStatus);
	return (
		<p role="status" className="me-auto flex items-center gap-1.5 t-small text-ink-3">
			{status === "saving" ? (
				<Trans>Saving…</Trans>
			) : status === "saved" || status === "idle" ? (
				<>
					<Icon name="check" size={16} />
					<Trans>Saved</Trans>
				</>
			) : null}
		</p>
	);
}

type BuilderTagsDialogProps = {
	tags: string[];
	locked: boolean;
	onSave: (tags: string[]) => Promise<unknown>;
	onClose: () => void;
};

function BuilderTagsDialog({ tags: current, locked, onSave, onClose }: BuilderTagsDialogProps) {
	const [tags, setTags] = useState(current);
	const commitTags = useRef<(() => string[]) | null>(null);
	const suggestions = useExistingTags(["resume"]);
	const save = useMutation({ mutationFn: onSave });
	const invalid = tags.length > 20 || tags.some((tag) => !tag.trim() || tag.length > 40);
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent closeLabel={t`Close`}>
				<DialogHeader>
					<DialogTitle>
						<Trans>Tags</Trans>
					</DialogTitle>
					<DialogDescription>
						<Trans>Tags group documents in the library; pick one above the grid to filter by it.</Trans>
					</DialogDescription>
				</DialogHeader>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						if (locked || save.isPending) return;
						const next = commitTags.current?.() ?? tags;
						if (next.length > 20 || next.some((tag) => !tag.trim() || tag.length > 40)) return;
						save.mutate(next, {
							onSuccess: onClose,
							onError: (error) => toast.add({ type: "error", description: getResumeErrorMessage(error) }),
						});
					}}
				>
					<fieldset disabled={locked || save.isPending} className="grid gap-3">
						<ChipInput
							commitRef={commitTags}
							value={tags}
							onChange={setTags}
							placeholder={t`Add a tag…`}
							suggestions={suggestions}
							suggestionsLabel={t`Your tags`}
						/>
						<p className="text-xs text-ink-3">
							<Trans>Up to 20 tags per document, 40 characters per tag.</Trans>
						</p>
						<DialogFooter>
							<Button type="submit" disabled={invalid}>
								<Trans>Save tags</Trans>
							</Button>
						</DialogFooter>
					</fieldset>
				</form>
			</DialogContent>
		</Dialog>
	);
}

type DocumentMenuItemsProps = {
	onOpenDialog: (dialog: DocumentDialog) => void;
	onHelp: () => void;
};

function DocumentMenuItems({ onOpenDialog, onHelp }: DocumentMenuItemsProps) {
	const navigate = useNavigate();
	const { openDialog } = useDialogStore();
	const resume = useCurrentResume();
	const patchResume = usePatchResume();
	const readResume = useCurrentResumeReader();
	const { onPrint } = useResumeExport(readResume);
	const { id, name, slug, tags, isLocked } = resume;
	const setSheetTab = useEditorStore((state) => state.setSheetTab);
	// Downloads need a connection, as in the bar.
	const offline = useResumeStore((state) => state.saveStatus === "offline");

	const { mutate: trashResume } = useMutation(orpc.documents.trash.mutationOptions());
	const { mutateAsync: restoreResume } = useMutation(orpc.documents.restore.mutationOptions());
	const { mutate: setLockedResume } = useMutation({
		// Through the autosave owner, so the next autosave builds on this revision.
		mutationFn: (next: boolean) => setResumeLocked(id, next),
	});

	// Locking is reversible, so it doesn't ask for confirmation.
	const handleToggleLock = () => {
		setLockedResume(!isLocked, {
			onSuccess: () => {
				patchResume((draft) => {
					draft.isLocked = !isLocked;
				});
			},
			onError: (error) => {
				toast.add({ type: "error", description: getResumeErrorMessage(error) });
			},
		});
	};

	// Undoable, so it doesn't ask first: the resume waits in Trash for 30 days.
	const handleTrash = () => {
		trashResume(
			{ type: "resume", id },
			{
				onSuccess: () => {
					void navigate({ to: "/dashboard/documents" });
					toast.add({
						description: t`“${ph({ name: isolate(name) })}” moved to Trash`,
						actionProps: {
							children: t`Undo`,
							// By now the editor has gone, and a mutation's own callbacks go with it: catch the promise.
							onClick: () =>
								void restoreResume({ type: "resume", id }).catch((error: unknown) =>
									toast.add({ type: "error", description: getResumeErrorMessage(error) }),
								),
						},
					});
				},
				onError: (error) => {
					toast.add({ type: "error", description: getResumeErrorMessage(error) });
				},
			},
		);
	};

	return (
		<>
			{/* X5: three groups. History, the formats and shortcuts appear only where the bar lacks them. */}
			<DropdownMenuGroup>
				<DropdownMenuLabel>
					<Trans>This resume</Trans>
				</DropdownMenuLabel>
				<DropdownMenuItem disabled={isLocked} onClick={() => onOpenDialog("rename")}>
					<Icon name="pencil-simple" />
					<Trans>Rename…</Trans>
				</DropdownMenuItem>
				<DropdownMenuItem
					onClick={() =>
						void orpc.documents.suggestDuplicateName
							.call({ type: "resume", id })
							.then((suggested) => openDialog("resume.duplicate", { id, name: suggested, slug, tags }))
							.catch((error: unknown) => toast.add({ type: "error", description: getResumeErrorMessage(error) }))
					}
				>
					<Icon name="copy" />
					<Trans>Duplicate</Trans>
				</DropdownMenuItem>
				<DropdownMenuItem disabled={isLocked} onClick={() => onOpenDialog("tags")}>
					<Icon name="tag" />
					<Trans>Tags…</Trans>
				</DropdownMenuItem>
				<DropdownMenuItem onClick={handleToggleLock}>
					<Icon name={isLocked ? "lock-open" : "lock"} />
					{isLocked ? <Trans>Unlock editing</Trans> : <Trans>Lock editing</Trans>}
				</DropdownMenuItem>
			</DropdownMenuGroup>
			<DropdownMenuGroup>
				<DropdownMenuLabel>
					<Trans>Make another</Trans>
				</DropdownMenuLabel>
				{/* The library card's job copy, from inside the editor: a copy of this resume linked to a job. */}
				<DropdownMenuItem
					onClick={async () => {
						// The copy is made from the saved resume: save what's on screen first, as History does.
						if (!(await savePendingChanges(id))) {
							toast.add({ type: "error", description: t`Save this resume's changes before copying it.` });
							return;
						}
						openDialog("document.new", { step: "copy", sourceResumeId: id });
					}}
				>
					<Icon name="briefcase" />
					<Trans>Copy for a job…</Trans>
				</DropdownMenuItem>
				<DropdownMenuItem onClick={() => onOpenDialog("translate")}>
					<Icon name="translate" />
					<Trans>Translate into…</Trans>
				</DropdownMenuItem>
			</DropdownMenuGroup>
			<DropdownMenuGroup>
				<DropdownMenuLabel>
					<Trans>Keep with it</Trans>
				</DropdownMenuLabel>
				<DropdownMenuItem onClick={() => onOpenDialog("notes")}>
					<Icon name="note" />
					<Trans>Notes</Trans>
				</DropdownMenuItem>
				<DropdownMenuItem onClick={() => onOpenDialog("details")}>
					<Icon name="info" />
					<Trans>Details</Trans>
				</DropdownMenuItem>
				<DropdownMenuItem onClick={() => void onPrint()}>
					<Icon name="printer" />
					<Trans>Print</Trans>
				</DropdownMenuItem>
				{/* The bar's clock shows from 1280 (B15). */}
				<DropdownMenuItem
					className="xl:hidden"
					onClick={() =>
						// The slot takes History from 1024 (B15); narrower layouts keep the sheet's History tab.
						window.matchMedia("(min-width: 1024px)").matches
							? useEditorStore.getState().setHistoryOpen(true)
							: setSheetTab("history")
					}
				>
					<Icon name="clock-counter-clockwise" />
					<Trans>Version history</Trans>
				</DropdownMenuItem>
				{/* Phones have no ▾ beside Download PDF. */}
				<DropdownMenuItem className="sm:hidden" disabled={offline} onClick={() => setSheetTab("download")}>
					<Icon name="download-simple" />
					<Trans>More download formats</Trans>
				</DropdownMenuItem>
				{/* Tablet keeps help here; desktop uses the question control in the bar. */}
				<DropdownMenuItem className="lg:hidden pointer-coarse:hidden" onClick={onHelp}>
					<Icon name="keyboard" />
					<Trans>Keyboard shortcuts</Trans>
				</DropdownMenuItem>
			</DropdownMenuGroup>
			<DropdownMenuSeparator />
			<DropdownMenuItem variant="destructive" disabled={isLocked} onClick={handleTrash}>
				<Icon name="trash" />
				<Trans>Move to Trash</Trans>
			</DropdownMenuItem>
		</>
	);
}
