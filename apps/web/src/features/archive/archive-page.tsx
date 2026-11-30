import type { DocumentSummary } from "@/features/documents/filter";
import { i18n } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@reactive-resume/ui/components/alert";
import { Button } from "@reactive-resume/ui/components/button";
import { Checkbox } from "@reactive-resume/ui/components/checkbox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@reactive-resume/ui/components/dropdown-menu";
import { EmptyState } from "@reactive-resume/ui/components/empty-state";
import { Icon } from "@reactive-resume/ui/components/icon";
import { IconButton } from "@reactive-resume/ui/components/icon-button";
import { Skeleton } from "@reactive-resume/ui/components/skeleton";
import { cn } from "@reactive-resume/utils/style";
import { DocumentThumb } from "@/components/calm/document-thumb";
import { List, ListRow, revealOnRowClassName } from "@/components/calm/list-row";
import { Page, PageBody, RootHeader } from "@/components/calm/page";
import { SelectionBar } from "@/components/calm/selection-bar";
import { PhoneHeaderActions } from "@/components/layout/phone-header-actions";
import { useBatchActions } from "@/features/documents/document-actions";
import { documentKey } from "@/features/documents/filter";
import { useDocumentHistory } from "@/features/documents/library-session";
import { PageNavigation } from "@/features/documents/page-navigation";
import { useDocumentRemovalMotion } from "@/features/documents/removal-motion";
import { useShortcutsPage } from "@/features/keyboard-shortcuts/store";
import { orpc } from "@/libs/orpc/client";

/** How many archived documents load at a time (the server's page size). */
const ARCHIVE_PAGE = 100;

/** The company a letter was written for: its job's, else its recipient. */
const writtenFor = (letter: DocumentSummary) => letter.application?.company ?? letter.recipient;

/**
 * Archived resumes and letters, newest in Archive first. Unlike Trash nothing here expires: documents stay until they
 * are unarchived or moved to Trash. They are hidden everywhere else, and an archived resume isn't shared, so they don't
 * open from here; Unarchive brings one back to the library at once.
 */
export function ArchivePage() {
	const { t } = useLingui();
	useShortcutsPage(t`Archive`);
	const batch = useBatchActions();
	const [offset, setOffset] = useState(0);
	const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
	const [busy, setBusy] = useState(false);

	const documents = useQuery({
		...orpc.documents.page.queryOptions({ input: { archived: true, sort: "archived", limit: ARCHIVE_PAGE, offset } }),
		gcTime: 0,
		placeholderData: (previous) => previous,
	});
	const total = documents.data?.total ?? 0;
	useDocumentHistory(total > 0);

	const listRef = useRef<HTMLDivElement>(null);
	useDocumentRemovalMotion({
		container: listRef,
		scope: `archive:${offset}`,
		view: "archive",
		data: documents.data,
		fetching: documents.isFetching,
		failed: documents.isError,
	});

	// The server orders Archive newest first across pages.
	const items = documents.data?.items ?? [];
	const selection = items.filter((item) => selected.has(documentKey(item)));
	if (documents.data && offset > 0 && offset >= total) {
		setOffset(Math.max(0, Math.floor((total - 1) / ARCHIVE_PAGE) * ARCHIVE_PAGE));
		setSelected(new Set());
	}

	const clearSelection = () => setSelected(new Set());
	const select = (item: DocumentSummary, on: boolean) =>
		setSelected((current) => {
			const next = new Set(current);
			if (on) next.add(documentKey(item));
			else next.delete(documentKey(item));
			return next;
		});

	/** A partial or failed run keeps the selection for a retry. */
	const run = async (action: () => Promise<boolean | void>) => {
		if (busy || documents.isFetching) return;
		setBusy(true);
		try {
			if ((await action()) !== false) clearSelection();
		} catch {
			// Each action reports its own error.
		} finally {
			setBusy(false);
		}
	};
	const unarchive = (rows: readonly DocumentSummary[]) => run(() => batch.unarchive(rows));
	// Undoable from its toast; locked documents are skipped and say so.
	const trash = (rows: readonly DocumentSummary[]) =>
		run(async () => {
			await batch.trash(rows);
		});

	const loaded = Boolean(documents.data);
	const disabled = busy || documents.isFetching;
	const empty = loaded && !documents.isError && total === 0;
	const selecting = selection.length > 0;
	// "Archived today" follows the last load, so a page left open past midnight catches up when it refetches.
	const archivedToday = new Date(documents.dataUpdatedAt).toDateString();

	return (
		<Page>
			<PageBody>
				<RootHeader
					title={<Trans>Archive</Trans>}
					subtitle={
						empty ? undefined : (
							<Trans>Archived documents are hidden and not shared. They stay here until you unarchive them.</Trans>
						)
					}
					actions={<PhoneHeaderActions />}
				/>

				{documents.isError ? (
					<Alert variant="error" className="mt-4">
						<Icon name="warning-circle" />
						<AlertTitle>
							<Trans>Couldn't load Archive</Trans>
						</AlertTitle>
						<AlertDescription>
							<p>
								<Trans>Check your connection and try again.</Trans>
							</p>
							<Button
								variant="secondary"
								className="mt-2"
								loading={documents.isFetching}
								onClick={() => void documents.refetch()}
							>
								<Trans>Try again</Trans>
							</Button>
						</AlertDescription>
					</Alert>
				) : !loaded ? (
					<div className="mt-2 grid" aria-busy="true">
						{[0, 1, 2].map((row) => (
							<div key={row} className="flex min-h-(--row) items-center gap-3.5 border-b border-line">
								<Skeleton className="h-11 w-8 rounded-paper" />
								<Skeleton className="h-4 w-56" />
							</div>
						))}
					</div>
				) : items.length === 0 ? (
					<EmptyState
						className="mt-5"
						title={<Trans>Archive is empty</Trans>}
						description={
							<Trans>
								Archive a resume or cover letter to put it away without deleting it. It stays here until you unarchive
								it.
							</Trans>
						}
					/>
				) : (
					<List ref={listRef} className="mt-5" aria-label={t`Archive`} role="list">
						{items.map((item) => {
							const key = documentKey(item);
							return (
								<ListRow
									key={key}
									role="listitem"
									className="max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:gap-y-1 max-sm:[&>span:nth-child(2)]:col-span-2 max-sm:[&>span:nth-child(3)]:col-start-2"
									data-document-key={key}
									interactive
									selected={selected.has(key)}
									leading={
										// The checkbox takes the picture's place on hover and focus, and on every row while selecting.
										<span className="relative flex w-8 shrink-0 items-center justify-center pointer-coarse:w-auto pointer-coarse:gap-3.5">
											<Checkbox
												disabled={disabled}
												checked={selected.has(key)}
												onCheckedChange={(on) => select(item, on)}
												aria-label={t`Select ${item.name}`}
												className={cn(
													"absolute z-10 pointer-coarse:static",
													!selecting &&
														"opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100",
												)}
											/>
											<span
												className={cn(
													"flex pointer-coarse:visible",
													selecting ? "invisible" : "group-focus-within/row:invisible group-hover/row:invisible",
												)}
											>
												<DocumentThumb kind={item.type} />
											</span>
										</span>
									}
									title={item.name}
									subtitle={
										item.type === "resume"
											? t`Resume · last edited ${i18n.date(item.editedAt, { day: "numeric", month: "short" })}`
											: writtenFor(item)
												? t`Cover letter · written for ${writtenFor(item)}`
												: t`Cover letter · last edited ${i18n.date(item.editedAt, { day: "numeric", month: "short" })}`
									}
									value={
										item.archivedAt ? (
											<span className="w-[140px] max-md:hidden">
												{item.archivedAt.toDateString() === archivedToday
													? t`Archived today`
													: t`Archived ${i18n.date(item.archivedAt, { day: "numeric", month: "short" })}`}
											</span>
										) : undefined
									}
									trailing={
										<>
											<Button variant="link" disabled={disabled} onClick={() => void unarchive([item])}>
												<Trans>Unarchive</Trans>
											</Button>
											<DropdownMenu>
												<DropdownMenuTrigger
													render={
														<IconButton
															icon="dots-three"
															size="icon-sm"
															label={t`More for ${item.name}`}
															className={cn(
																"ms-5 text-ink-2 aria-expanded:opacity-100 max-sm:ms-1",
																revealOnRowClassName,
																selecting && "invisible",
															)}
														/>
													}
												/>
												<DropdownMenuContent align="end" className="w-62">
													<DropdownMenuItem disabled={disabled} onClick={() => void unarchive([item])}>
														<Icon name="arrow-counter-clockwise" />
														<Trans>Unarchive</Trans>
													</DropdownMenuItem>
													<DropdownMenuSeparator />
													<DropdownMenuItem
														variant="destructive"
														disabled={disabled || item.isLocked}
														onClick={() => void trash([item])}
													>
														<Icon name="trash" />
														<Trans>Move to Trash</Trans>
													</DropdownMenuItem>
												</DropdownMenuContent>
											</DropdownMenu>
										</>
									}
								/>
							);
						})}
					</List>
				)}

				<PageNavigation
					offset={offset}
					total={total}
					busy={disabled}
					onChange={(next) => {
						clearSelection();
						setOffset(next);
					}}
				/>
				{selecting && (
					<SelectionBar
						label={t`Selected in Archive`}
						count={selection.length}
						total={items.length}
						onSelectAll={() => setSelected(new Set(items.map(documentKey)))}
						onClear={clearSelection}
						className="fixed max-sm:bottom-[calc(var(--app-tabbar,0px)+16px)]"
					>
						<Button variant="ghost" size="sm" disabled={disabled} onClick={() => void unarchive(selection)}>
							<Icon name="arrow-counter-clockwise" />
							<Trans>Unarchive</Trans>
						</Button>
						<Button variant="danger-text" size="sm" disabled={disabled} onClick={() => void trash(selection)}>
							<Icon name="trash" />
							<Trans>Move to Trash</Trans>
						</Button>
					</SelectionBar>
				)}
			</PageBody>
		</Page>
	);
}
