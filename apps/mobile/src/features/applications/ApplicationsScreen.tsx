// J1 List, J2 Board and J3 Calendar: the Applications tab, one view at a time under a three-option segmented
// control. The content crossfades (d2) when the view changes; Segmented plays `selection`.
import type { ApplicationStatus } from "@reactive-resume/schema/applications/data";
import { t } from "@lingui/core/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { nextStage, useApplicationActions } from "./actions";
import { useCsvImport } from "./import-csv";
import {
	addDays,
	agendaItems,
	applicationHeroId,
	type ApplicationRow,
	BOARD_ORDER,
	cardLine,
	CLOSED_REASONS,
	clockTime,
	dayDate,
	groupByStage,
	isoDay,
	type ListContext,
	LIST_ORDER,
	longDay,
	monogram,
	monthGrid,
	offerHints,
	outcomeLabel,
	PIPELINE,
	rowLine,
	stageDate,
	rowTitles,
	stageLabel,
	weekOf,
	weekRange,
	zoneCity,
} from "./model";
import { ApplicationsActions, ChoiceSheet, FadeIn, LoadError, RowPlaceholders, SettingsAvatar } from "./parts";
import { storyboard } from "./storyboard";
import { useApplications, useApplicationTags, useCareerOffers, useSettings } from "@/data";
import { now, timeZone } from "@/data/clock";
import {
	type as typeScale,
	prepareHero,
	FooterBar,
	BoardCard,
	BoardDrag,
	BoardDragCard,
	Box,
	BottomSheet,
	Button,
	Checkbox,
	ExpandingStrip,
	haptic,
	HeroCard,
	Icon,
	IconButton,
	layout,
	ListRow,
	Monogram,
	radius,
	Ring,
	SectionHeading,
	Segmented,
	SnapCarousel,
	type SnapCarouselHandle,
	StageButton,
	StageDot,
	SwipeRow,
	type SwipeAction,
	type IconName,
	TabScreen,
	Text,
	TextField,
	TextLink,
	Touch,
	showToast,
	useTheme,
} from "@/ui";

export type ApplicationsView = "list" | "board" | "calendar";
// ponytail: the view choice lives for the session; persisting it across launches needs a settings field (requested).
let rememberedView: ApplicationsView = "list";

export function ApplicationsScreen() {
	const params = useLocalSearchParams<{ view?: string; day?: string; stage?: string }>();
	const requested =
		params.view === "board" || params.view === "calendar" || params.view === "list" ? params.view : null;
	// A link may ask for a view (J4's funnel, storyboard scenarios); the tab otherwise keeps the one last chosen. The param stays as
	// the link set it, so coming back to the tab doesn't undo a later choice.
	const [view, setView] = useState<ApplicationsView>(requested ?? rememberedView);
	const [linked, setLinked] = useState(requested);
	if (requested !== linked) {
		setLinked(requested);
		if (requested) setView(requested);
	}
	const applications = useApplications();
	const offers = useCareerOffers();
	const context = useMemo<ListContext>(
		() => ({ now: now(), zone: timeZone(), offers: offerHints(offers.data) }),
		[offers.data],
	);
	const rows = applications.data ?? [];
	// Select mode's bar (J1), pinned above the dock while the list is in Select mode.
	const [selectBar, setSelectBar] = useState<ReactNode>(null);
	// Sheets the list and board open in place, drawn over the whole tab (not inside the scrolling content).
	const [overlay, setOverlay] = useState<ReactNode>(null);

	const choose = (next: ApplicationsView) => {
		rememberedView = next;
		setView(next);
	};

	return (
		<TabScreen
			title={t`Applications`}
			actions={<ApplicationsActions />}
			avatar={<SettingsAvatar />}
			refreshing={applications.isRefetching && !applications.isPlaceholderData}
			onRefresh={() => void applications.refetch()}
			footer={view === "list" ? selectBar : null}
			overlay={overlay}
		>
			<View style={{ paddingTop: 16, paddingHorizontal: layout.screenMargin }}>
				<Segmented
					accessibilityLabel={t`View`}
					value={view}
					onChange={choose}
					options={[
						{ key: "list", label: t`List` },
						{ key: "board", label: t`Board` },
						{ key: "calendar", label: t`Calendar` },
					]}
				/>
			</View>
			<FadeIn key={view}>
				{applications.isError ? (
					<View style={{ paddingTop: 4 }}>
						<LoadError onRetry={() => void applications.refetch()} />
					</View>
				) : applications.isPending ? (
					<View style={{ paddingTop: 20 }}>
						<RowPlaceholders count={5} />
					</View>
				) : view === "list" ? (
					<ListView
						rows={rows}
						context={context}
						onSelectBar={setSelectBar}
						onOverlay={setOverlay}
						onStages={() => choose("board")}
						stage={PIPELINE.find((status) => status === params.stage)}
					/>
				) : view === "board" ? (
					<BoardView rows={rows} context={context} initialStage={params.stage} onOverlay={setOverlay} />
				) : (
					<CalendarView rows={rows} context={context} initialDay={params.day} />
				)}
			</FadeIn>
		</TabScreen>
	);
}

// ---------------------------------------------------------------------------------------------------------------
// J1 · List
// ---------------------------------------------------------------------------------------------------------------

type Sheet =
	| { kind: "actions"; app: ApplicationRow }
	| { kind: "move"; apps: ApplicationRow[] }
	| { kind: "close"; apps: ApplicationRow[] }
	| { kind: "tags"; apps: ApplicationRow[] }
	| null;

function ListView({
	rows,
	context,
	onSelectBar,
	onOverlay,
	onStages,
	stage,
}: {
	rows: ApplicationRow[];
	context: ListContext;
	onSelectBar: (bar: ReactNode) => void;
	onOverlay: (sheet: ReactNode) => void;
	onStages: () => void;
	/** J4's funnel: only this stage's group, with a way back to all of them. */
	stage?: ApplicationStatus | undefined;
}) {
	const router = useRouter();
	const actions = useApplicationActions();
	const [selecting, setSelecting] = useState(false);
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [showClosed, setShowClosed] = useState(false);
	const [sheet, setSheet] = useState<Sheet>(null);
	const importCsv = useCsvImport();
	const settings = useSettings();
	const showSalary = settings.data?.showApplicationSalary ?? false;
	const grouped = groupByStage(rows, context);
	const groups = stage ? grouped.groups.filter((group) => group.status === stage) : grouped.groups;
	const closed = stage ? [] : grouped.closed;
	// Older applications that went quiet: sent 30 or more days ago and still at Applied.
	const quiet = rows.filter((row) => {
		const sent = row.status === "applied" ? (stageDate(row, "applied") ?? new Date(row.appliedAt)) : null;
		return sent !== null && context.now.getTime() - sent.getTime() >= 30 * 86_400_000;
	});
	if (storyboard) for (const group of groups) group.rows.sort((a, b) => order(a.id) - order(b.id));
	const titles = rowTitles(rows.filter((row) => row.status !== "closed"));
	const picked = rows.filter((row) => selected.has(row.id));

	const toggle = (id: string) =>
		setSelected((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	const enterSelect = (id?: string) => {
		haptic("light");
		setSelecting(true);
		setSelected(new Set(id ? [id] : []));
	};
	const leaveSelect = () => {
		setSelecting(false);
		setSelected(new Set());
	};
	const selectBar = selecting ? (
		<FooterBar inset={false}>
			<View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", columnGap: 24 }}>
				<ToolLink label={t`Done`} icon="check" onPress={leaveSelect} />
				<ToolLink
					label={t`Move…`}
					icon="arrows-left-right"
					onPress={() => picked.length && setSheet({ kind: "move", apps: picked })}
				/>
				<ToolLink
					label={t`Tags…`}
					icon="tag"
					onPress={() => picked.length && setSheet({ kind: "tags", apps: picked })}
				/>
				<ToolLink
					label={t`Close…`}
					icon="check-circle"
					onPress={() => picked.length && setSheet({ kind: "close", apps: picked })}
				/>
				<ToolLink
					label={t`Move to Trash`}
					icon="trash"
					onPress={() => {
						if (!picked.length) return;
						void actions.moveToTrash(picked.map((app) => app.id));
						leaveSelect();
					}}
				/>
			</View>
		</FooterBar>
	) : null;
	// The bar lives in the tab's footer slot: it follows the selection and goes with the list. Its handlers only
	// read the selection and the rows, so those are what it changes with.
	// eslint-disable-next-line react-hooks/exhaustive-deps -- the handlers are rebuilt every render; see above
	useEffect(() => onSelectBar(selectBar), [selecting, selected, rows]);
	useEffect(() => () => onSelectBar(null), [onSelectBar]);
	const sheets = (
		<>
			{sheet?.kind === "actions" ? (
				<ActionsSheet
					app={sheet.app}
					onClose={() => setSheet(null)}
					onSelect={() => {
						setSheet(null);
						enterSelect(sheet.app.id);
					}}
					onMove={() => setSheet({ kind: "move", apps: [sheet.app] })}
					onCloseApp={() => {
						setSheet(null);
						router.push(`/applications/${sheet.app.id}/stage?step=close`);
					}}
					onTrash={() => {
						setSheet(null);
						void actions.moveToTrash([sheet.app.id]);
					}}
				/>
			) : null}
			{sheet?.kind === "move" ? (
				<ChoiceSheet<ApplicationStatus>
					title={t`Move to…`}
					height={480}
					choices={PIPELINE.map((status) => ({
						key: status,
						title: stageLabel(status),
						trailing: <StageDot stage={status} />,
					}))}
					value={sheet.apps.length === 1 ? sheet.apps[0]?.status : undefined}
					onClose={() => setSheet(null)}
					onChoose={(status) => {
						const apps = sheet.apps;
						setSheet(null);
						leaveSelect();
						void actions.moveMany(apps, status);
					}}
				/>
			) : null}
			{sheet?.kind === "tags" ? (
				<TagsSheet
					apps={sheet.apps}
					known={[...new Set(rows.flatMap((row) => row.tags))].sort()}
					onClose={() => setSheet(null)}
					onDone={() => {
						setSheet(null);
						leaveSelect();
					}}
				/>
			) : null}
			{sheet?.kind === "close" ? (
				<ChoiceSheet
					title={t`How did it end?`}
					height={480}
					choices={CLOSED_REASONS.map((reason) => ({ key: reason, title: outcomeLabel(reason) }))}
					onClose={() => setSheet(null)}
					onChoose={(reason) => {
						const apps = sheet.apps;
						setSheet(null);
						leaveSelect();
						void (async () => {
							for (const app of apps) await actions.close(app.id, reason, undefined, app.status);
						})();
					}}
				/>
			) : null}
		</>
	);
	// eslint-disable-next-line react-hooks/exhaustive-deps -- as the bar above: the sheets change with these
	useEffect(() => onOverlay(sheets), [sheet, rows, selected]);
	useEffect(() => () => onOverlay(null), [onOverlay]);

	if (rows.length === 0)
		return (
			<HeroCard
				title={t`Track your first job`}
				body={t`Paste a job link. We'll save the posting so Check, the assistant and your letter can use it.`}
			>
				<Button label={t`Save job`} tone="primary" size="lg" block onPress={() => router.push("/applications/new")} />
				<Button label={t`Import from CSV`} tone="ghost" size="lg" block onPress={() => void importCsv()} />
			</HeroCard>
		);

	// The company name travels into J6's title: both styles, crossfading.
	const open = async (app: ApplicationRow, rowTitle: string) => {
		await prepareHero(
			applicationHeroId(app.id),
			() => (
				<Text variant="pageTitle" numberOfLines={1}>
					{app.company}
				</Text>
			),
			() => (
				// Drawn at the title's size and scaled down to the row's line box at the start of the flight.
				<Text
					variant="rowTitle"
					numberOfLines={1}
					style={{
						fontSize: (typeScale.rowTitle.fontSize * typeScale.pageTitle.lineHeight) / typeScale.rowTitle.lineHeight,
						lineHeight: typeScale.pageTitle.lineHeight,
					}}
				>
					{rowTitle}
				</Text>
			),
		);
		router.push(`/applications/${app.id}`);
	};

	const renderRow = (app: ApplicationRow, last: boolean) => {
		const next = nextStage(app.status);
		const salary = showSalary ? app.salary?.trim() : undefined;
		const row = (
			<ListRow
				title={titles.get(app.id) ?? app.company}
				secondary={storyboard?.rowLines[app.id] ?? rowLine(app, context)}
				leading={
					selecting ? (
						<Checkbox value={selected.has(app.id)} interactive={false} saves={false} />
					) : (
						<Monogram letters={storyboard?.monograms[app.id] ?? monogram(app.company)} />
					)
				}
				trailing={selecting ? undefined : "caret"}
				last={last}
				accessibilityRole={selecting ? "checkbox" : "button"}
				{...(selecting ? { accessibilityState: { checked: selected.has(app.id) } } : {})}
				titleHeroId={applicationHeroId(app.id)}
				onPress={() => (selecting ? toggle(app.id) : void open(app, titles.get(app.id) ?? app.company))}
				onLongPress={() => (selecting ? toggle(app.id) : setSheet({ kind: "actions", app }))}
				testID={`application-row-${app.id}`}
				{...(salary ? { accessibilityValue: `${t`Salary`}, ${salary}` } : {})}
			>
				{salary ? (
					<Text variant="ui" color="ink3" numberOfLines={1}>
						{salary}
					</Text>
				) : null}
			</ListRow>
		);
		if (selecting) return <View key={app.id}>{row}</View>;
		const trash: SwipeAction = {
			key: "trash",
			label: t`Move to Trash`,
			icon: "trash",
			tone: "danger",
			onCommit: () => void actions.moveToTrash([app.id]),
		};
		const forward: SwipeAction | null = next
			? {
					key: "next",
					label: t`Move to ${stageLabel(next)}`,
					icon: "arrows-left-right",
					tone: "accent",
					// Applied asks what you sent first: the row stays until that is confirmed.
					slides: next !== "applied",
					onCommit: () => void actions.moveTo(app, next),
				}
			: null;
		return forward ? (
			<SwipeRow key={app.id} start={trash} end={forward}>
				{row}
			</SwipeRow>
		) : (
			<SwipeRow key={app.id} start={trash}>
				{row}
			</SwipeRow>
		);
	};

	return (
		<View>
			{quiet.length > 0 && !stage && !selecting ? (
				<View
					style={{ paddingTop: 16, paddingHorizontal: layout.screenMargin, gap: 4 }}
					accessibilityRole="alert"
					testID="prior-no-response"
				>
					<View style={{ flexDirection: "row", gap: 6 }}>
						<Icon name="warning-circle" size={16} color="warnText" style={{ height: 18, justifyContent: "center" }} />
						<Text variant="small" color="warnText" style={{ flexShrink: 1 }}>
							{quiet.length === 1
								? t`${quiet[0]?.company ?? ""} hasn't replied in 30 days.`
								: t`${quiet.length} applications haven't had a reply in 30 days.`}
						</Text>
					</View>
					<TextLink
						label={t`Close as No response…`}
						color="ink3"
						onPress={() => setSheet({ kind: "close", apps: quiet })}
					/>
				</View>
			) : null}
			{stage ? (
				<View style={{ paddingTop: 8, paddingHorizontal: layout.screenMargin }}>
					<TextLink
						label={t`Show all stages`}
						icon="x"
						color="ink3"
						onPress={() => router.setParams({ stage: undefined })}
					/>
				</View>
			) : null}
			{groups.length === 0 && !stage ? (
				<HeroCard title={t`All your applications are closed`}>
					<Button
						label={t`Show closed applications`}
						tone="secondary"
						size="lg"
						block
						onPress={() => setShowClosed(true)}
					/>
				</HeroCard>
			) : null}
			{groups.map((group, index) => (
				<View key={group.status}>
					<SectionHeading
						title={stageLabel(group.status)}
						count={String(storyboard?.groupCounts[group.status] ?? group.rows.length)}
						first={index === 0}
					/>
					{group.rows.map((app, i) => renderRow(app, i === group.rows.length - 1))}
				</View>
			))}
			{closed.length > 0 ? (
				showClosed ? (
					<View>
						<SectionHeading title={stageLabel("closed")} count={String(closed.length)} />
						{closed.map((app, i) => renderRow(app, i === closed.length - 1))}
					</View>
				) : (
					<View style={{ paddingTop: 8 }}>
						<ListRow
							top
							last
							title={t`Closed · ${closed.length}`}
							trailing="caret"
							onPress={() => setShowClosed(true)}
						/>
					</View>
				)
			) : null}
			<View
				style={{
					paddingTop: 12,
					paddingHorizontal: layout.screenMargin,
					flexDirection: "row",
					flexWrap: "wrap",
					columnGap: 28,
				}}
			>
				{selecting ? null : (
					<>
						<ToolLink label={t`Select`} icon="check-square" onPress={() => enterSelect()} />
						<ToolLink label={t`Stages`} icon="kanban" onPress={onStages} />
						<ToolLink label={t`Import`} icon="file-csv" onPress={() => void importCsv()} />
						<ToolLink
							label={showSalary ? t`Hide salary` : t`Show salary`}
							icon={showSalary ? "eye-slash" : "eye"}
							onPress={() => void settings.save({ showApplicationSalary: !showSalary })}
						/>
					</>
				)}
			</View>
		</View>
	);
}

/** Storyboard order inside a group; unlisted rows keep the app's order after the listed ones. */
const order = (id: string) => {
	const i = storyboard?.listOrder.indexOf(id) ?? -1;
	return i < 0 ? Number.MAX_SAFE_INTEGER : i;
};

function ToolLink({ label, icon, onPress }: { label: string; icon: IconName; onPress?: () => void }) {
	return (
		<View style={{ paddingVertical: 12 }}>
			<TextLink label={label} icon={icon} color="ink3" onPress={onPress} />
		</View>
	);
}

/** Long-press on a row: its actions (the same as the row's swipes, plus Select). */
function ActionsSheet({
	app,
	onClose,
	onSelect,
	onMove,
	onCloseApp,
	onTrash,
}: {
	app: ApplicationRow;
	onClose: () => void;
	onSelect: () => void;
	onMove: () => void;
	onCloseApp: () => void;
	onTrash: () => void;
}) {
	return (
		<BottomSheet title={app.company} height={360} onClose={onClose}>
			<View style={{ paddingTop: 8 }}>
				<ListRow title={t`Move to…`} trailing="caret" onPress={onMove} />
				<ListRow title={t`Select`} onPress={onSelect} />
				<ListRow title={t`Close…`} onPress={onCloseApp} />
				<ListRow title={t`Move to Trash`} danger last onPress={onTrash} />
			</View>
		</BottomSheet>
	);
}

/** Select › Tags…: add a tag to every selected application, one you've used or a new one. */
function TagsSheet({
	apps,
	known,
	onClose,
	onDone,
}: {
	apps: ApplicationRow[];
	known: string[];
	onClose: () => void;
	onDone: () => void;
}) {
	const tags = useApplicationTags();
	const queryClient = useQueryClient();
	const [draft, setDraft] = useState("");
	const add = async (tag: string) => {
		const name = tag.trim();
		if (!name) return;
		try {
			await tags.set(
				apps.map((app) => app.id),
				[name],
			);
			await queryClient.invalidateQueries();
		} catch {
			showToast({ message: t`Couldn't update the application. Try again.` });
			return;
		}
		onDone();
		showToast({ message: apps.length === 1 ? t`Tagged “${name}”` : t`Tagged ${apps.length} applications “${name}”` });
	};
	return (
		<BottomSheet title={t`Tags`} height={480} onClose={onClose} keyboard dirty={draft.trim().length > 0}>
			<View style={{ paddingTop: 8 }}>
				{known.map((tag) => (
					<ListRow
						key={tag}
						title={tag}
						leading={<Icon name="tag" size={20} color="ink2" />}
						onPress={() => void add(tag)}
					/>
				))}
				<View style={{ paddingHorizontal: layout.screenMargin, paddingTop: 12, gap: 12 }}>
					<TextField
						label={t`New tag`}
						value={draft}
						onChangeText={setDraft}
						returnKeyType="done"
						onSubmitEditing={() => void add(draft)}
						testID="tag-new"
					/>
					<Button
						label={t`Add tag`}
						tone="primary"
						size="lg"
						block
						disabled={!draft.trim()}
						onPress={() => void add(draft)}
					/>
				</View>
			</View>
		</BottomSheet>
	);
}

// ---------------------------------------------------------------------------------------------------------------
// J2 · Board
// ---------------------------------------------------------------------------------------------------------------

const COLUMN = 300;
const COLUMN_GAP = 16;

function BoardView({
	rows,
	context,
	initialStage,
	onOverlay,
}: {
	rows: ApplicationRow[];
	context: ListContext;
	initialStage?: string | undefined;
	onOverlay: (sheet: ReactNode) => void;
}) {
	const router = useRouter();
	const actions = useApplicationActions();
	const carousel = useRef<SnapCarouselHandle>(null);
	const busiest = LIST_ORDER.find((status) => rows.some((row) => row.status === status)) ?? "saved";
	const firstBusy = BOARD_ORDER.indexOf(busiest);
	const start = BOARD_ORDER.findIndex((status) => status === initialStage);
	const [index, setIndex] = useState(start >= 0 ? start : Math.max(0, firstBusy));
	const [choosing, setChoosing] = useState(false);
	const columns = BOARD_ORDER.map((status) => ({ status, rows: rows.filter((row) => row.status === status) }));
	const current = columns[index] ?? columns[0];
	const sheets = current ? (
		<>
			{choosing ? (
				<ChoiceSheet<ApplicationStatus>
					title={t`Stages`}
					height={540}
					value={current.status}
					choices={columns.map((column) => ({
						key: column.status,
						title: stageLabel(column.status),
						secondary: String(column.rows.length),
						trailing: <StageDot stage={column.status} />,
					}))}
					onClose={() => setChoosing(false)}
					onChoose={(status) => {
						setChoosing(false);
						carousel.current?.scrollToIndex(Math.max(0, BOARD_ORDER.indexOf(status)));
					}}
				/>
			) : null}
		</>
	) : null;
	// eslint-disable-next-line react-hooks/exhaustive-deps -- the sheet changes with these
	useEffect(() => onOverlay(sheets), [choosing, index, rows]);
	useEffect(() => () => onOverlay(null), [onOverlay]);
	if (!current) return null;
	const columnOf = (id: string) => BOARD_ORDER.indexOf(rows.find((row) => row.id === id)?.status ?? "saved");
	const onDrop = (id: string, _from: number, to: number) => {
		const app = rows.find((row) => row.id === id);
		const status = BOARD_ORDER[to];
		return app && status ? actions.moveTo(app, status) : false;
	};
	return (
		<View>
			<View style={{ paddingTop: 8, paddingHorizontal: layout.screenMargin }}>
				<StageButton
					stage={stageLabel(current.status)}
					dot={current.status}
					count={t`${index + 1} of ${columns.length}`}
					onPress={() => setChoosing(true)}
				/>
			</View>
			<BoardDrag carousel={carousel} columnOf={columnOf} onDrop={onDrop}>
				<SnapCarousel
					ref={carousel}
					data={columns}
					keyOf={(column) => column.status}
					itemWidth={COLUMN}
					gap={COLUMN_GAP}
					inset={layout.screenMargin}
					index={index}
					onIndexChange={setIndex}
					style={{ paddingTop: 20 }}
					renderItem={(column, { index: at }) => (
						<View>
							<View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
								<Text variant="sheetTitle" accessibilityRole="header">
									{stageLabel(column.status)}
								</Text>
								<Text variant="ui" color="ink3">
									{String(column.rows.length)}
								</Text>
							</View>
							<View style={{ paddingTop: 16, gap: 12 }}>
								{column.rows.length === 0 ? (
									// The boards start at the current column: an empty one before it would peek 8 dp at
									// the edge, so its placeholder appears once it is reached.
									at < index ? null : (
										<Box radius={radius.xl} style={{ padding: 16, alignItems: "center" }}>
											<Ring color="line2" radius={radius.xl} dashed />
											<Text variant="ui" color="ink3">
												{t`Drag an application here`}
											</Text>
										</Box>
									)
								) : (
									column.rows.map((app) => (
										<BoardDragCard key={app.id} id={app.id}>
											<BoardCard
												company={app.company}
												role={app.role}
												next={cardLine(app, context)}
												onPress={() => router.push(`/applications/${app.id}`)}
											/>
										</BoardDragCard>
									))
								)}
							</View>
						</View>
					)}
				/>
			</BoardDrag>
		</View>
	);
}

// ---------------------------------------------------------------------------------------------------------------
// J3 · Calendar
// ---------------------------------------------------------------------------------------------------------------

function CalendarView({
	rows,
	context,
	initialDay,
}: {
	rows: ApplicationRow[];
	context: ListContext;
	initialDay?: string | undefined;
}) {
	const router = useRouter();
	const today = isoDay(context.now, context.zone);
	const [day, setDay] = useState(initialDay && /^\d{4}-\d{2}-\d{2}$/.test(initialDay) ? initialDay : today);
	const [month, setMonth] = useState(false);
	const items = agendaItems(rows, context);
	const marked = new Set(items.map((item) => item.day));
	const { width } = useWindowDimensions();
	const weeks = useRef<SnapCarouselHandle>(null);
	// Weeks page around the week first shown; the arrows page the same carousel (same motion and haptic).
	const [anchor] = useState(() => weekOf(day)[0] ?? day);
	const weekIndex =
		WEEK_SPAN + Math.round((dayDate(weekOf(day)[0] ?? day).getTime() - dayDate(anchor).getTime()) / (7 * 86_400_000));
	const agenda = items.filter((item) => item.day >= day);
	const byDay = [...new Set(agenda.map((item) => item.day))];

	const pick = (next: string) => {
		if (next === day) return;
		haptic("selection");
		setDay(next);
	};
	const page = (step: number) => {
		if (month) {
			haptic("selection");
			setDay(addDays(day, step * 7));
		} else weeks.current?.scrollToIndex(weekIndex + step);
	};

	return (
		<View>
			<View
				style={{
					paddingTop: 12,
					paddingStart: layout.screenMargin,
					paddingEnd: 16,
					flexDirection: "row",
					alignItems: "center",
				}}
			>
				<View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 4 }}>
					<Text
						variant="textLink"
						weight={600}
						after={
							<Text variant="textLink" weight={400} color="ink3">
								{t`· ${zoneCity(context.zone)} time`}
							</Text>
						}
					>
						{`${month ? monthLabel(day) : weekRange(weekOf(day))} `}
					</Text>
				</View>
				<IconButton
					icon="caret-left"
					label={month ? t`Previous month` : t`Previous week`}
					onPress={() => page(month ? -4 : -1)}
				/>
				<IconButton
					icon="caret-right"
					label={month ? t`Next month` : t`Next week`}
					onPress={() => page(month ? 4 : 1)}
					style={{ marginStart: 8 }}
				/>
				<Button
					label={month ? t`Week` : t`Month`}
					tone="ghost"
					size="sm"
					onPress={() => setMonth((m) => !m)}
					style={{ marginStart: 12, alignSelf: "center" }}
				/>
			</View>
			<View style={{ paddingTop: 20, paddingHorizontal: 16 }}>
				<ExpandingStrip
					collapsedHeight={DAY_CELL}
					expandedHeight={(monthGrid(day).length / 7) * DAY_CELL}
					expanded={month}
					onExpandedChange={setMonth}
				>
					{() =>
						month ? (
							<View style={{ flexDirection: "row", flexWrap: "wrap" }}>
								{monthGrid(day).map((d) => (
									<DayCell key={d} day={d} selected={d === day} marked={marked.has(d)} onPress={() => pick(d)} />
								))}
							</View>
						) : (
							<SnapCarousel
								ref={weeks}
								data={WEEKS}
								keyOf={(offset) => String(offset)}
								itemWidth={width - 32}
								index={weekIndex}
								onIndexChange={(i) => setDay(addDays(anchor, (i - WEEK_SPAN) * 7 + dayOfWeek(day)))}
								renderItem={(offset) =>
									// Only the shown week and its neighbours draw; the neighbours sit off screen until paged.
									Math.abs(offset - weekIndex) > 1 ? (
										<View style={{ height: DAY_CELL }} />
									) : (
										<View style={{ flexDirection: "row" }}>
											{weekOf(addDays(anchor, (offset - WEEK_SPAN) * 7)).map((d) => (
												<DayCell key={d} day={d} selected={d === day} marked={marked.has(d)} onPress={() => pick(d)} />
											))}
										</View>
									)
								}
							/>
						)
					}
				</ExpandingStrip>
			</View>
			{items.length === 0 ? (
				<HeroCard
					title={t`Nothing scheduled yet`}
					body={t`Nothing scheduled yet. Add screening calls and technical interviews to see them here and on the calendar.`}
				/>
			) : (
				byDay.map((d, index) => {
					const dayItems = agenda.filter((item) => item.day === d);
					return (
						<View key={d}>
							<SectionHeading title={longDay(dayDate(d), "UTC")} first={index === 0} />
							{dayItems.map((item, i) => (
								<ListRow
									key={item.key}
									title={item.title}
									secondary={item.line}
									leading={
										<Text variant="monoUi" color="ink2" weight={500} style={{ width: 60 }}>
											{item.at ? clockTime(item.at, context.zone) : t`All day`}
										</Text>
									}
									trailing="caret"
									last={i === dayItems.length - 1}
									onPress={() =>
										router.push(
											item.kind === "interview"
												? `/applications/${item.applicationId}`
												: item.kind === "follow-up"
													? `/applications/${item.applicationId}/messages`
													: "/career/offers",
										)
									}
								/>
							))}
						</View>
					);
				})
			)}
		</View>
	);
}

const DAY_CELL = 71;
/** Weeks either side of the first one shown. */
const WEEK_SPAN = 26;
const WEEKS = Array.from({ length: WEEK_SPAN * 2 + 1 }, (_, i) => i);
const dayOfWeek = (day: string) => (dayDate(day).getUTCDay() + 6) % 7;

const monthLabel = (day: string) =>
	new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(dayDate(day));

function DayCell({
	day,
	selected,
	marked,
	onPress,
}: {
	day: string;
	selected: boolean;
	marked: boolean;
	onPress: () => void;
}) {
	const { colors } = useTheme();
	const date = dayDate(day);
	const label = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" }).format(date);
	return (
		<Touch
			onPress={onPress}
			feedback="none"
			accessibilityRole="button"
			accessibilityLabel={longDay(date, "UTC")}
			accessibilityState={{ selected }}
			style={{ width: `${100 / 7}%` }}
		>
			<View
				style={{
					height: DAY_CELL,
					paddingVertical: 8,
					alignItems: "center",
					borderRadius: radius.lg,
					backgroundColor: selected ? colors.accent : undefined,
				}}
			>
				<Text variant="caption" color={selected ? "onAccent" : "ink3"}>
					{label}
				</Text>
				<Text variant="sheetTitle" color={selected ? "onAccent" : "ink"} style={{ lineHeight: 26, marginTop: 4 }}>
					{String(date.getUTCDate())}
				</Text>
				{marked ? (
					<View
						style={{
							width: 5,
							height: 5,
							marginTop: 4,
							borderRadius: radius.full,
							backgroundColor: selected ? colors.onAccent : colors.accent,
						}}
					/>
				) : null}
			</View>
		</Touch>
	);
}
