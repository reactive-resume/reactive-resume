// Debrief (W5's layout with W4's recorder): say what happened right after the interview; the coach proposes facts to
// remember as Remember / Not now rows. Library (W5's layout): earlier results kept for this job, newest first,
// opened read-only.
import { t } from "@lingui/core/macro";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Keyboard, View } from "react-native";
import { MAX_BYTES, Recorder, type Take } from "./Recorder";
import { STEPS, useAIRun, useWorkspace, Working } from "./shared";
import { useDataActions } from "@/data";
import { dayMonth, interviewTitle, type SavedItem } from "@/features/applications/model";
import {
	BottomSheet,
	Button,
	layout,
	ListRow,
	PageSubtitle,
	PushScreen,
	RowLink,
	SectionHeading,
	SheetScrollView,
	showToast,
	Text,
	TextField,
	TextLink,
} from "@/ui";

export function DebriefScreen() {
	const { id = "" } = useLocalSearchParams<{ id: string }>();
	const router = useRouter();
	const ws = useWorkspace(id);
	const ai = useAIRun(ws.connection);
	// Reviewing what a connected app saved runs apart from the recorder, whose notice is about what it heard.
	const savedReview = useAIRun(ws.connection);
	const { write } = useDataActions();
	const [typing, setTyping] = useState(false);
	const [answer, setAnswer] = useState("");
	const [notice, setNotice] = useState<string | undefined>();
	const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
	const app = ws.app;
	const debrief = ws.latest("debrief")[0];
	const past = (app?.activity ?? [])
		.flatMap((entry) => (entry.type === "interview" && new Date(entry.at).getTime() < ws.at.getTime() ? [entry] : []))
		.at(-1);
	const unreviewed = debrief?.data.origin === "external" ? debrief.data : undefined;
	const proposals = (debrief?.data.verdicts ?? []).filter((v) => v.tag === "supported" && !dismissed.has(v.text));

	const send = (take: Take) => {
		if (take.bytes === 0 || take.bytes > MAX_BYTES)
			return setNotice(t`That recording was empty or over 2 MB. Try a shorter answer.`);
		setNotice(undefined);
		void ai.run("audio", async (signal) => {
			const transcript = await ws.transcribe(take.uri, signal);
			await review(transcript.text, signal);
		});
	};
	const review = (text: string, signal: AbortSignal) =>
		ws.actions.generate(
			{
				task: "debrief",
				interviewId: past?.id ?? null,
				question: t`What happened?`,
				answer: text,
				landed: "mixed",
			},
			undefined,
			signal,
		);
	const remember = async (text: string) => {
		try {
			await write("stories-and-facts", "career.saveFact", {
				text,
				category: "experience",
				applicationId: id,
				source: { kind: "debrief", id: debrief?.id ?? "", quote: text },
			});
			setDismissed((d) => new Set(d).add(text));
			showToast({ message: t`Saved to Knowledge as a fact` });
		} catch {
			showToast({ message: t`Couldn't save the fact. Try again.` });
		}
	};

	return (
		<PushScreen
			title={t`Debrief`}
			subtitle={
				app ? (
					<PageSubtitle status>
						{[app.company, past ? interviewTitle(past.kind) : ""].filter(Boolean).join(" · ")}
					</PageSubtitle>
				) : undefined
			}
		>
			<View style={{ paddingTop: 24, paddingHorizontal: layout.screenMargin }}>
				<Text variant="title" accessibilityRole="header">
					{t`What happened?`}
				</Text>
			</View>
			<View style={{ paddingTop: 8, paddingHorizontal: layout.screenMargin }}>
				<Text variant="ui" color="ink3">
					{t`Questions they asked, people you met, anything to remember for the next round.`}
				</Text>
			</View>
			<View style={{ paddingTop: 32 }}>
				{ai.running ? <Working steps={STEPS.feedback()} onStop={ai.stop} /> : null}
				{typing ? (
					<View style={{ paddingHorizontal: layout.screenMargin, gap: 12 }}>
						<TextField
							label={t`What happened`}
							value={answer}
							onChangeText={setAnswer}
							multiline
							minHeight={160}
							autoFocus
						/>
						{OFFER.test(answer) && /\d/.test(answer) ? (
							// An offer message pasted in: its terms belong in Career → Offers.
							<TextLink
								label={t`Save these offer terms to compare. Opens in Career → Offers.`}
								icon="receipt"
								onPress={() => router.push("/career/offers")}
							/>
						) : null}
						<Button
							label={t`Review it`}
							tone="primary"
							size="lg"
							block
							disabled={!answer.trim() || ai.running}
							onPress={() => {
								Keyboard.dismiss();
								void ai.run("chat", (signal) => review(answer, signal));
							}}
						/>
					</View>
				) : (
					<Recorder
						recorded={!!debrief && !unreviewed}
						busy={ai.running}
						onFinish={send}
						onTypeInstead={() => setTyping(true)}
						notice={ai.failed ? t`Nothing was heard. Try again, or type your answer.` : notice}
					/>
				)}
			</View>
			{unreviewed ? (
				<>
					<SectionHeading title={t`Debrief`} />
					<View style={{ paddingHorizontal: layout.screenMargin, gap: 12 }}>
						<Text variant="ui" color="ink3">
							{unreviewedNotice()}
						</Text>
						<Text variant="prose">{unreviewedBody(unreviewed)}</Text>
						{savedReview.failed ? (
							<Text variant="ui" color="dangerText">
								{t`Couldn't finish this. Try again.`}
							</Text>
						) : null}
						{ws.connection && !savedReview.running ? (
							<Button
								label={t`Review it`}
								size="lg"
								block
								disabled={ai.running}
								onPress={() =>
									void savedReview.run("chat", (signal) =>
										ws.actions.generate(
											{
												task: "debrief",
												interviewId: debrief?.interviewId ?? null,
												question: unreviewed.question,
												answer: unreviewed.answer,
												landed: unreviewed.landed,
											},
											undefined,
											signal,
										),
									)
								}
							/>
						) : null}
					</View>
					{savedReview.running ? (
						<Working steps={[t`Reading your answer`, t`Still working`]} onStop={savedReview.stop} />
					) : null}
				</>
			) : null}
			{proposals.length ? (
				<>
					<SectionHeading title={t`Worth remembering`} />
					{proposals.map((v, i) => (
						<ListRow
							key={v.text}
							title={v.text}
							wrapTitle
							last={i === proposals.length - 1}
							trailing={
								<View style={{ flexDirection: "row", gap: 16 }}>
									<RowLink label={t`Remember`} onPress={() => void remember(v.text)} />
									<RowLink label={t`Not now`} onPress={() => setDismissed((d) => new Set(d).add(v.text))} />
								</View>
							}
						/>
					))}
				</>
			) : null}
		</PushScreen>
	);
}

type Debrief = Extract<SavedItem["data"], { kind: "debrief" }>;

// A debrief a connected app saved: no coach compared it with Knowledge.
const unreviewedNotice = () =>
	t`Not reviewed. A connected app saved this, and nothing was checked against your Knowledge.`;
const unreviewedBody = (d: Debrief) =>
	[
		d.question,
		d.answer,
		{ well: t`Went well`, mixed: t`Mixed`, not: t`Didn't land` }[d.landed],
		d.nextRound,
		d.priority,
	]
		.filter(Boolean)
		.join("\n\n");

const itemTitle = (item: SavedItem) =>
	({
		fit: t`Fit check`,
		briefing: t`Briefing`,
		practice: t`Practice attempt`,
		debrief: t`Debrief`,
		answers: t`Form answers`,
		reply: t`Message draft`,
		offer: t`Offer terms`,
	})[item.data.kind];

const itemBody = (item: SavedItem): string => {
	const d = item.data;
	switch (d.kind) {
		case "fit":
			return [d.headline, d.summary].filter(Boolean).join("\n\n");
		case "briefing":
			return [d.headline, d.summary].filter(Boolean).join("\n\n");
		case "practice":
			return [d.question, d.answer, d.works, d.strengthen].filter(Boolean).join("\n\n");
		case "debrief":
			if (d.origin === "external") return [unreviewedNotice(), unreviewedBody(d)].join("\n\n");
			return [d.title, d.answer, d.priority].filter(Boolean).join("\n\n");
		case "answers":
			return d.answers.map((a) => `${a.question}\n${a.answer}`).join("\n\n");
		case "reply":
			return d.reply || d.message;
		case "offer":
			return d.location;
	}
};

export function LibraryScreen() {
	const { id = "" } = useLocalSearchParams<{ id: string }>();
	const ws = useWorkspace(id);
	const [open, setOpen] = useState<SavedItem | null>(null);
	const items = [...ws.items].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
	return (
		<>
			<PushScreen
				title={t`Library`}
				subtitle={<PageSubtitle status>{t`Saved briefings, fit results and drafts`}</PageSubtitle>}
			>
				<View style={{ paddingTop: 16 }}>
					{items.length === 0 ? (
						<View style={{ paddingHorizontal: layout.screenMargin }}>
							<Text variant="ui" color="ink3">
								{t`Fit checks, briefings, practice and drafts for this job are kept here.`}
							</Text>
						</View>
					) : (
						items.map((item, i) => (
							<ListRow
								key={item.id}
								top={i === 0}
								last={i === items.length - 1}
								title={itemTitle(item)}
								secondary={dayMonth(new Date(item.createdAt), ws.zone)}
								trailing="caret"
								onPress={() => setOpen(item)}
							/>
						))
					)}
				</View>
			</PushScreen>
			{open ? (
				<BottomSheet
					title={itemTitle(open)}
					height={640}
					onClose={() => setOpen(null)}
					footer={
						<View style={{ padding: layout.screenMargin, paddingTop: 12 }}>
							<Button label={t`Back to current`} tone="secondary" size="lg" block onPress={() => setOpen(null)} />
						</View>
					}
				>
					<SheetScrollView contentContainerStyle={{ paddingHorizontal: layout.screenMargin, paddingBottom: 24 }}>
						<Text variant="prose">{itemBody(open)}</Text>
					</SheetScrollView>
				</BottomSheet>
			) : null}
		</>
	);
}

/** An offer message: the word "offer" with a salary, base or equity term. */
const OFFER =
	/\boffer\b[\s\S]*\b(salary|base|equity|bonus|per year|a year|annual)\b|\b(salary|base|equity|bonus)\b[\s\S]*\boffer\b/i;
