import type { DbOrTx } from "@reactive-resume/db/client";
import type { CareerFactCorrection, CareerSource } from "@reactive-resume/schema/career";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type z from "zod";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ORPCError } from "@orpc/client";
import { and, desc, eq, exists, inArray, isNull, notLike, or, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { buildMarkdown, resumeFactProposals } from "@reactive-resume/resume/markdown";
import {
	careerProfileDataSchema,
	careerWorkspaceSchema,
	careerWorkspaceDataSchema,
	EMPTY_WORKSPACE,
	type CareerProfileData,
	type CareerProfileUpdate,
	type CareerWorkspace,
	type careerDebriefInputSchema,
	type careerFactInputSchema,
	type resumeFactsReviewSchema,
	type careerOfferInputSchema,
	type careerStoryInputSchema,
	offerTermsSchema,
	type OfferTerms,
	type SavedItemData,
} from "@reactive-resume/schema/career";
import { factListItem } from "@reactive-resume/schema/career-knowledge";
import { careerStoryFilter } from "@reactive-resume/schema/career-practice";
import { countryForTimeZone } from "@reactive-resume/utils/region";
import { generateId } from "@reactive-resume/utils/string";
import { requestRunCancellation } from "../agent/cancellation";
import { aiProvidersService } from "../ai-providers/service";
import { assertAiOperations, combineAiUsage, readAiUsages } from "../ai/usage";
import { availableApplicationContext } from "../applications/access";
import { activeApplications } from "../applications/access";
import { syncFollowUp } from "../applications/follow-up";
import { applicationLaneService, applicationTransitionValues, savedStageOf } from "../applications/lanes";
import { applicationService, assertApplicationVersion } from "../applications/service";
import { hasSubmitted, recordSentResume } from "../applications/submissions";
import { isLive } from "../documents/live";
import { assertSharedDocument, idInUse, isRetriedCreate, lockUser, recordCreateRequest } from "../documents/ownership";
import { parseStoredResumeData } from "../resume/resume-data-validation";
import { noticeText } from "./notices";
import { pendingRoles, trackOpportunities } from "./opportunities";

type Owned = { userId: string; applicationId?: string | null | undefined };
type FactInput = z.infer<typeof careerFactInputSchema>;
type StoryInput = z.infer<typeof careerStoryInputSchema>;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const retiredFactKey = "readded:";
const retiredFactSourceKey = (id: string) => `${retiredFactKey}${hash(id)}`;

/** Older clients omit provenance; their content edits must preserve the recorded request sources. */
function inheritAnswerUsage(answers: CareerWorkspace["answers"], current: CareerWorkspace["answers"]) {
	return answers.map((answer) => {
		const previous = current.find((entry) => entry.id === answer.id);
		return answer.aiOperationIds === undefined && previous?.aiOperationIds !== undefined
			? { ...answer, aiOperationIds: previous.aiOperationIds }
			: answer;
	});
}

const answerOperations = (answers: readonly { aiOperationIds?: string[] | undefined }[]) => [
	...new Set(answers.flatMap((answer) => answer.aiOperationIds ?? [])),
];

const savedItemOperations = (item: { aiOperationId: string | null; data: SavedItemData }) => [
	...new Set([
		...(item.aiOperationId ? [item.aiOperationId] : []),
		...(item.data.kind === "answers" ? answerOperations(item.data.answers) : []),
	]),
];
const visible = (
	column: typeof tables.careerFact.applicationId | typeof tables.careerStory.applicationId,
	applicationId?: string | null,
) => (applicationId ? or(isNull(column), eq(column, applicationId)) : isNull(column));
const ownedFact = (id: string, userId: string) =>
	and(
		eq(tables.careerFact.id, id),
		and(eq(tables.careerFact.userId, userId), availableApplicationContext(userId, tables.careerFact.applicationId)),
	);

/** Independent Facts and Preferences controls must not overwrite fields they don't own. */
export function mergeCareerProfile(stored: CareerProfileData, input: CareerProfileUpdate): CareerProfileData {
	const supplied = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
	return careerProfileDataSchema.parse({ ...stored, ...supplied });
}

export async function requireCareerApplication(input: Owned & { interviewId?: string | null | undefined }) {
	if (!input.applicationId) {
		if (input.interviewId) throw new ORPCError("BAD_REQUEST", { message: "Choose an application for this interview." });
		return null;
	}
	const application = await applicationService.getById({ id: input.applicationId, userId: input.userId });
	if (
		input.interviewId &&
		!application.activity.some((entry) => entry.type === "interview" && entry.id === input.interviewId)
	)
		throw new ORPCError("NOT_FOUND", {
			message: "This interview is no longer part of this application. Choose another interview.",
		});
	return application;
}

/** The saved item an earlier attempt of this same request created, if any. Another use of the ID is a conflict. */
async function retriedSavedItem(reader: DbOrTx, userId: string, { id, request }: { id: string; request: unknown }) {
	if (!(await isRetriedCreate(reader, { table: "careerArtifact", id, userId, request }))) return;
	const [item] = await reader
		.select()
		.from(tables.careerArtifact)
		.where(
			and(
				eq(tables.careerArtifact.id, id),
				eq(tables.careerArtifact.userId, userId),
				availableApplicationContext(userId, tables.careerArtifact.applicationId),
			),
		);
	if (!item) throw new ORPCError("NOT_FOUND");
	return item;
}

/** List reads need only the ownership and Trash checks, not the posting, contacts and sorted timeline. */
async function checkApplicationScope(input: Owned, reader: DbOrTx = db) {
	if (!input.applicationId) return;
	const [row] = await reader
		.select({ id: tables.application.id })
		.from(tables.application)
		.where(and(eq(tables.application.id, input.applicationId), activeApplications(input.userId)));
	if (!row) throw new ORPCError("NOT_FOUND");
}

/** The text a source holds, and its stored id (a chat message is found by its row or its message id). */
async function sourceText(
	userId: string,
	source: CareerSource,
	applicationId: string | null,
): Promise<{ text: string; id: string }> {
	// Typed or confirmed by the user in the app.
	if (source.kind === "manual" || source.kind === "debrief") return { text: source.quote, id: source.id };
	if (source.kind === "user-message") {
		// The coach quotes the saved row; "Remember" on a message in the chat knows only the message's own id.
		const rows = await db
			.select({
				id: tables.agentMessage.id,
				message: tables.agentMessage.uiMessage,
				applicationId: tables.agentThread.applicationId,
			})
			.from(tables.agentMessage)
			.innerJoin(tables.agentThread, eq(tables.agentMessage.threadId, tables.agentThread.id))
			.where(
				and(
					or(eq(tables.agentMessage.id, source.id), sql`${tables.agentMessage.uiMessage}->>'id' = ${source.id}`),
					eq(tables.agentMessage.userId, userId),
					eq(tables.agentMessage.role, "user"),
					isNull(tables.agentThread.deletedAt),
				),
			)
			.limit(2);
		const [row] = rows;
		// An application's conversation backs only facts private to that application; an ambiguous id backs nothing.
		if (!row || rows.length > 1 || (row.applicationId && row.applicationId !== applicationId))
			throw new ORPCError("NOT_FOUND");
		const parts = row.message.parts;
		const text = Array.isArray(parts)
			? parts
					.flatMap((part: { type?: string; text?: string }) => (part.type === "text" ? [part.text ?? ""] : []))
					.join("\n")
			: "";
		return { text, id: row.id };
	}
	if (source.kind === "resume-version") {
		const [row] = await db
			.select()
			.from(tables.resumeVersion)
			.where(and(eq(tables.resumeVersion.id, source.id), eq(tables.resumeVersion.userId, userId)));
		if (!row) throw new ORPCError("NOT_FOUND");
		return { text: buildMarkdown(row.data), id: source.id };
	}
	if (source.kind === "letter-version") {
		const [row] = await db
			.select()
			.from(tables.coverLetterVersion)
			.where(and(eq(tables.coverLetterVersion.id, source.id), eq(tables.coverLetterVersion.userId, userId)));
		if (!row) throw new ORPCError("NOT_FOUND");
		return { text: row.data.content, id: source.id };
	}
	if (source.kind === "resume") {
		const [row] = await db
			.select({ data: tables.resume.data })
			.from(tables.resume)
			.where(and(eq(tables.resume.id, source.id), eq(tables.resume.userId, userId)));
		if (!row) throw new ORPCError("NOT_FOUND");
		return { text: buildMarkdown(row.data), id: source.id };
	}
	if (source.kind === "letter") {
		const [row] = await db
			.select({ content: tables.coverLetter.content })
			.from(tables.coverLetter)
			.where(and(eq(tables.coverLetter.id, source.id), eq(tables.coverLetter.userId, userId)));
		if (!row) throw new ORPCError("NOT_FOUND");
		return { text: row.content, id: source.id };
	}
	throw new ORPCError("BAD_REQUEST", {
		message: "Use a user statement or an owned document as evidence for a career fact.",
	});
}

/** Expand the account's references once. A repeated ID in the same story or item counts only once. */
function factUsage(userId: string, source: "stories" | "saved_items") {
	const table = source === "stories" ? tables.careerStory : tables.careerArtifact;
	const data = source === "stories" ? tables.careerStory.data : tables.careerArtifact.evidence;
	const id = sql<string>`backing.id`;
	return db
		.select({
			factId: id.as("fact_id"),
			count: sql<number>`count(distinct ${table.id})::int`.as("uses"),
		})
		.from(table)
		.crossJoin(sql`jsonb_array_elements_text(${data}->'factIds') as backing(id)`)
		.where(eq(table.userId, userId))
		.groupBy(id)
		.as(source);
}

async function requireFacts(input: Owned, ids: string[], reader: DbOrTx = db) {
	if (!ids.length) return [];
	const rows = await reader
		.select()
		.from(tables.careerFact)
		.where(
			and(
				and(
					eq(tables.careerFact.userId, input.userId),
					availableApplicationContext(input.userId, tables.careerFact.applicationId),
				),
				inArray(tables.careerFact.id, ids),
				eq(tables.careerFact.status, "active"),
				visible(tables.careerFact.applicationId, input.applicationId),
			),
		);
	if (new Set(rows.map((row) => row.id)).size !== new Set(ids).size)
		throw new ORPCError("BAD_REQUEST", {
			message: "Some supporting facts aren't available here. Remove them and try again.",
		});
	return rows;
}

/**
 * The account's own facts among those workspace answers cite. Answers are a draft the client saves, so a saved item
 * records only facts that belong to the account (a deleted or foreign id is dropped).
 */
async function ownedFactIds(reader: DbOrTx, userId: string, answers: { factIds: string[] }[]) {
	const ids = [...new Set(answers.flatMap((answer) => answer.factIds))];
	if (!ids.length) return [];
	const rows = await reader
		.select({ id: tables.careerFact.id })
		.from(tables.careerFact)
		.where(
			and(
				and(eq(tables.careerFact.userId, userId), availableApplicationContext(userId, tables.careerFact.applicationId)),
				inArray(tables.careerFact.id, ids),
				notLike(tables.careerFact.sourceKey, `${retiredFactKey}%`),
			),
		);
	const owned = new Set(rows.map((row) => row.id));
	return ids.filter((id) => owned.has(id));
}

const modelFact = (fact: typeof tables.careerFact.$inferSelect) => ({
	id: fact.id,
	text: fact.text,
	category: fact.category,
	applicationId: fact.applicationId,
	source: { kind: fact.source.kind, id: fact.source.id },
	updatedAt: fact.updatedAt,
});

async function pipelineRevision(userId: string, reader: DbOrTx) {
	const [pipeline] = await reader
		.select({ revision: tables.applicationPipeline.revision })
		.from(tables.applicationPipeline)
		.where(eq(tables.applicationPipeline.userId, userId));
	return pipeline?.revision ?? 0;
}

const withheldSources = (userId: string) =>
	and(
		eq(tables.careerFact.userId, userId),
		availableApplicationContext(userId, tables.careerFact.applicationId),
		or(sql`${tables.careerFact.status} <> 'active'`, sql`jsonb_array_length(${tables.careerFact.revisions}) > 0`),
	);

async function memoryVersion(userId: string, reader: DbOrTx = db) {
	// New facts can be remembered within a turn; corrections/exclusions invalidate every in-flight draft.
	const revisions = await reader
		.select({
			id: tables.careerFact.id,
			text: tables.careerFact.text,
			status: tables.careerFact.status,
			revisions: tables.careerFact.revisions,
		})
		.from(tables.careerFact)
		.where(withheldSources(userId))
		.orderBy(tables.careerFact.id);
	return hash(JSON.stringify(revisions));
}

/** Structured generation is read-only: any change to its Knowledge/preferences invalidates the result. */
function knowledgeSignature(
	profile: z.infer<typeof careerProfileDataSchema>,
	facts: Array<typeof tables.careerFact.$inferSelect>,
	stories: Array<typeof tables.careerStory.$inferSelect>,
	timezone: string,
) {
	return hash(
		JSON.stringify([
			profile,
			timezone,
			facts
				.map(({ id, applicationId, text, category, status, revisions, source, updatedAt }) => ({
					id,
					applicationId,
					text,
					category,
					status,
					revisions,
					source,
					updatedAt,
				}))
				.sort((a, b) => a.id.localeCompare(b.id)),
			stories
				.map(({ id, applicationId, data, updatedAt }) => ({ id, applicationId, data, updatedAt }))
				.sort((a, b) => a.id.localeCompare(b.id)),
		]),
	);
}

const scopedFacts = (input: Owned) =>
	and(
		eq(tables.careerFact.userId, input.userId),
		availableApplicationContext(input.userId, tables.careerFact.applicationId),
		visible(tables.careerFact.applicationId, input.applicationId),
	);

const factSearch = (query?: string) =>
	query?.trim()
		? sql`to_tsvector('simple', ${tables.careerFact.text}) @@ plainto_tsquery('simple', ${query.trim()})`
		: undefined;

const scopedStories = (input: Owned) =>
	and(
		eq(tables.careerStory.userId, input.userId),
		availableApplicationContext(input.userId, tables.careerStory.applicationId),
		visible(tables.careerStory.applicationId, input.applicationId),
	);

async function profileWithTimezone(reader: DbOrTx, userId: string) {
	const [row] = await reader
		.select({ data: tables.careerProfile.data, timezone: tables.user.timezone })
		.from(tables.user)
		.leftJoin(tables.careerProfile, eq(tables.careerProfile.userId, tables.user.id))
		.where(eq(tables.user.id, userId));
	return { preferences: careerProfileDataSchema.parse(row?.data ?? {}), timezone: row?.timezone ?? "UTC" };
}

const readStories = (reader: DbOrTx, input: Owned) =>
	reader
		.select()
		.from(tables.careerStory)
		.where(scopedStories(input))
		.orderBy(desc(tables.careerStory.updatedAt), desc(tables.careerStory.id));

/** Career and Coach show counts and record each prompt's sources. Leave quotes, story text and usage counts on the server. */
export async function knowledgeSummary(userId: string, applicationId: string | null = null) {
	await checkApplicationScope({ userId, applicationId });
	const { careerFact: fact, careerStory: story } = tables;
	// Only two bounded arrays cross the database boundary. Match careerStoryFilter
	// at JavaScript Date precision. Expand the references once for all stories.
	// The left join makes a missing or ineligible reference fail the whole group.
	const eligible = and(eq(fact.userId, userId), visible(fact.applicationId, applicationId), eq(fact.status, "active"));
	// The Knowledge header includes all jobs. For an individual job, Fit counts shared
	// and job-specific facts, including those switched off for coaching.
	const listed = and(
		eq(fact.userId, userId),
		sql`${fact.status} <> 'forgotten'`,
		availableApplicationContext(userId, fact.applicationId),
		applicationId ? visible(fact.applicationId, applicationId) : undefined,
	);
	const result = await db.execute<{
		factCount: number;
		activeCount: number;
		storyCount: number;
		hasPendingRoles: boolean;
		hasEditableResume: boolean;
		active: string[];
		stories: string[];
	}>(sql`
		with visible as (
			select ${fact.id} as id, ${fact.createdAt} as created, ${eligible} as usable
			from ${fact} where ${listed}
		), in_scope as (
			select ${story.id} as id, ${story.updatedAt} as edited, ${story.data}->'factIds' as ids
			from ${story} where ${scopedStories({ userId, applicationId })}
		)
		select count(*)::int as "factCount", (count(*) filter(where usable))::int as "activeCount",
			(select count(*)::int from in_scope) as "storyCount",
			exists(select 1 from ${tables.careerOpportunity} where ${pendingRoles(userId)}) as "hasPendingRoles",
			exists(select 1 from ${tables.resume} where ${and(eq(tables.resume.userId, userId), isLive(tables.resume), eq(tables.resume.isLocked, false))}) as "hasEditableResume",
			array(select id from visible where usable order by created desc, id desc limit 30) as active,
			array(
				select in_scope.id from in_scope
				cross join lateral jsonb_array_elements_text(in_scope.ids) as backing(id)
				left join ${fact} on ${fact.id} = backing.id and ${eligible}
				group by in_scope.id, in_scope.edited
				having bool_and(${fact.id} is not null and (jsonb_array_length(${fact.revisions}) = 0 or
					date_trunc('milliseconds', ${fact.updatedAt}) <= date_trunc('milliseconds', in_scope.edited)))
				order by in_scope.edited desc, in_scope.id desc limit 8
			) as stories
		from visible
	`);
	const summary = result.rows[0];
	if (!summary) throw new Error("Missing Knowledge counts");
	return { ...summary, active: summary.active.map((id) => ({ id })), stories: summary.stories.map((id) => ({ id })) };
}

type VersionedRow = { id: string; updatedAt: Date };

/** Generated items persist this exact ordering. Share it with the badge check. */
function contextVersion(input: {
	memory: string;
	application: Date | null | undefined;
	pipeline: number | null | undefined;
	profile: CareerProfileData & { timezone: string };
	facts: VersionedRow[];
	stories: VersionedRow[];
	resume: string | null | undefined;
	letter: string | null | undefined;
}) {
	return hash(
		JSON.stringify([
			input.memory,
			input.application,
			input.pipeline,
			input.profile,
			input.facts.map((fact) => [fact.id, fact.updatedAt]),
			input.stories.map((story) => [story.id, story.updatedAt]),
			input.resume,
			input.letter,
		]),
	);
}

type WithheldFact = Pick<typeof tables.careerFact.$inferSelect, "id" | "text" | "status" | "revisions"> & {
	kind: string;
	sourceId: string;
};

/** A saved item's badge needs only the version, never model input. One statement
 * observes a consistent snapshot of profile, Knowledge and document revisions. */
async function savedContextVersion(reader: DbOrTx, input: Owned): Promise<string> {
	const { userId, applicationId } = input;
	const {
		user,
		careerProfile,
		application,
		applicationPipeline,
		resume,
		resumeVersion,
		coverLetter,
		coverLetterVersion,
		careerFact: fact,
		careerStory: story,
	} = tables;
	const [row] = await reader
		.select({
			profile: careerProfile.data,
			timezone: user.timezone,
			application: application.updatedAt,
			pipeline: applicationPipeline.revision,
			resumeId: application.resumeId,
			letterId: application.coverLetterId,
			sentResumeId: application.sentResumeVersionId,
			sentLetterId: application.sentCoverLetterVersionId,
			liveResume: resume.updatedAt,
			liveLetter: coverLetter.updatedAt,
			sentResume: resumeVersion.id,
			sentLetter: coverLetterVersion.id,
			facts: sql<[string, string][]>`(select coalesce(json_agg(json_build_array(${fact.id}, ${fact.updatedAt})
				order by ${fact.createdAt} desc, ${fact.id} desc),'[]')
				from ${fact} where ${scopedFacts(input)} and ${fact.status} <> 'forgotten')`,
			stories: sql<[string, string][]>`(select coalesce(json_agg(json_build_array(${story.id}, ${story.updatedAt})
				order by ${story.updatedAt} desc, ${story.id} desc),'[]')
				from ${story} where ${scopedStories(input)})`,
			blocked: sql<WithheldFact[]>`(select coalesce(json_agg(json_build_object(
				'id', ${fact.id}, 'text', ${fact.text}, 'status', ${fact.status}, 'revisions', ${fact.revisions},
				'kind', ${fact.source}->>'kind', 'sourceId', ${fact.source}->>'id') order by ${fact.id}),'[]')
				from ${fact} where ${withheldSources(userId)})`,
		})
		.from(user)
		.leftJoin(careerProfile, eq(careerProfile.userId, user.id))
		.leftJoin(
			application,
			applicationId ? and(eq(application.id, applicationId), activeApplications(userId)) : sql`false`,
		)
		.leftJoin(applicationPipeline, eq(applicationPipeline.userId, application.userId))
		.leftJoin(resume, and(eq(resume.id, application.resumeId), eq(resume.userId, user.id), isLive(resume)))
		.leftJoin(
			coverLetter,
			and(eq(coverLetter.id, application.coverLetterId), eq(coverLetter.userId, user.id), isLive(coverLetter)),
		)
		.leftJoin(
			resumeVersion,
			and(eq(resumeVersion.id, application.sentResumeVersionId), eq(resumeVersion.userId, user.id)),
		)
		.leftJoin(
			coverLetterVersion,
			and(eq(coverLetterVersion.id, application.sentCoverLetterVersionId), eq(coverLetterVersion.userId, user.id)),
		)
		.where(eq(user.id, userId));
	if (!row || (applicationId && !row.application)) throw new ORPCError("NOT_FOUND");
	// Preserve lazy initialization on an older account without a pipeline.
	if (applicationId && row.pipeline === null) return (await careerService.context(input)).version;
	const hidden = (kind: string, id: string | null) => row.blocked.some((f) => f.kind === kind && f.sourceId === id);
	const versions = (pairs: [string, string][]) => pairs.map(([id, at]) => ({ id, updatedAt: new Date(at) }));
	return contextVersion({
		memory: hash(
			JSON.stringify(row.blocked.map(({ id, text, status, revisions }) => ({ id, text, status, revisions }))),
		),
		application: row.application,
		pipeline: row.pipeline,
		profile: { ...careerProfileDataSchema.parse(row.profile ?? {}), timezone: row.timezone ?? "UTC" },
		facts: versions(row.facts),
		stories: versions(row.stories),
		resume:
			hidden("resume", row.resumeId) || hidden("resume-version", row.sentResumeId)
				? null
				: row.sentResumeId
					? row.sentResume
					: row.liveResume?.toISOString(),
		letter:
			hidden("letter", row.letterId) || hidden("letter-version", row.sentLetterId)
				? null
				: row.sentLetterId
					? row.sentLetter
					: row.liveLetter?.toISOString(),
	});
}

/** Also runs on a single transaction connection. The caller already checked the application. */
async function readKnowledge(reader: DbOrTx, input: Owned) {
	const { preferences, timezone } = await profileWithTimezone(reader, input.userId);
	// The coach and its revision checks never display the per-fact usage counters or company names.
	const facts = await reader
		.select()
		.from(tables.careerFact)
		.where(and(scopedFacts(input), sql`${tables.careerFact.status} <> 'forgotten'`))
		.orderBy(desc(tables.careerFact.createdAt), desc(tables.careerFact.id));
	const stories = await readStories(reader, input);
	return { preferences, timezone, facts, stories, version: knowledgeSignature(preferences, facts, stories, timezone) };
}

async function knowledgeVersion(input: Owned, reader: DbOrTx = db) {
	return (await readKnowledge(reader, input)).version;
}

/**
 * A fact changed: stop in-flight coach replies that read the old text. A forgotten fact is also unlinked from
 * stories and saved items, so nothing keeps pointing at it.
 */
async function invalidateMemory(userId: string, id: string, tx: DbOrTx, forgotten = false) {
	if (forgotten) {
		const unlink = (column: typeof tables.careerStory.data | typeof tables.careerArtifact.evidence) =>
			sql`jsonb_set(${column}, '{factIds}', coalesce((select jsonb_agg(f) from jsonb_array_elements(${column}->'factIds') f where f <> to_jsonb(${id}::text)), '[]'::jsonb))`;
		await tx
			.update(tables.careerStory)
			.set({ data: sql`jsonb_set(${tables.careerStory.data}, '{factIds}', '[]'::jsonb)` })
			.where(and(eq(tables.careerStory.userId, userId), sql`${tables.careerStory.data}->'factIds' ? ${id}`));
		await tx
			.update(tables.careerArtifact)
			.set({ evidence: unlink(tables.careerArtifact.evidence) })
			.where(and(eq(tables.careerArtifact.userId, userId), sql`${tables.careerArtifact.evidence}->'factIds' ? ${id}`));
	}
	const threads = await tx
		.select({ runId: tables.agentThread.activeRunId })
		.from(tables.agentThread)
		.where(
			and(
				eq(tables.agentThread.userId, userId),
				// Document conversations too: one may be reading Knowledge right now.
				sql`${tables.agentThread.activeRunId} is not null`,
			),
		);
	await Promise.all(
		threads.flatMap((thread) => (thread.runId ? [requestRunCancellation(thread.runId, "MEMORY_CHANGED")] : [])),
	);
}

export function hasFitEvidence(context: {
	facts: readonly unknown[];
	stories: readonly unknown[];
	resume: { text: string } | null;
}) {
	return context.facts.length > 0 || context.stories.length > 0 || !!context.resume?.text.trim();
}

/**
 * The Fit tab only needs a boolean. A usable story requires at least one visible active fact (careerStoryFilter).
 * Otherwise check the same resume and exclusions as context(), all in one application-scoped snapshot.
 */
export async function fitEvidence(input: { userId: string; applicationId: string }) {
	const { application, careerFact, resume, resumeVersion } = tables;
	const activeFact = db
		.select({ id: careerFact.id })
		.from(careerFact)
		.where(and(scopedFacts(input), eq(careerFact.status, "active")))
		.limit(1)
		.as("active_fact");
	const withheld = exists(
		db
			.select({ id: careerFact.id })
			.from(careerFact)
			.where(
				and(
					withheldSources(input.userId),
					or(
						sql`${careerFact.source}->>'kind' = 'resume' AND ${careerFact.source}->>'id' = ${application.resumeId}`,
						sql`${careerFact.source}->>'kind' = 'resume-version' AND ${careerFact.source}->>'id' = ${application.sentResumeVersionId}`,
					),
				),
			),
	);
	const [row] = await db
		.select({
			factId: activeFact.id,
			// Never read the draft in place of a missing submitted version.
			data: sql<ResumeData | null>`case
			when ${activeFact.id} is not null then null
			when ${application.sentResumeVersionId} is null and ${application.resumeId} is null then null
			when ${withheld} then null
			when ${application.sentResumeVersionId} is not null then ${resumeVersion.data}
			else ${resume.data} end`,
		})
		.from(application)
		.leftJoin(activeFact, sql`true`)
		.leftJoin(
			resumeVersion,
			and(eq(resumeVersion.id, application.sentResumeVersionId), eq(resumeVersion.userId, input.userId)),
		)
		.leftJoin(resume, and(eq(resume.id, application.resumeId), eq(resume.userId, input.userId), isLive(resume)))
		.where(and(activeApplications(input.userId), eq(application.id, input.applicationId)));
	if (!row) throw new ORPCError("NOT_FOUND");
	return row.factId !== null || !!(row.data && buildMarkdown(row.data).trim());
}

/**
 * Records that the user submitted this application: locks the owner, checks the answers and linked documents they
 * confirmed, moves the application to applied, and snapshots what was sent. Callers may already hold the owner lock
 * and the application row; the advisory lock is re-entrant within one transaction. Returns the row and only stage writes committed by this call.
 */
async function submitAnswerSnapshot(
	tx: DbOrTx,
	userId: string,
	applicationId: string,
	answers: CareerWorkspace["answers"],
	expectedAnswers: CareerWorkspace["answers"],
	expectedDocuments?: { resumeId: string | null; coverLetterId: string | null },
) {
	let parsed = careerWorkspaceSchema.shape.answers.parse(answers);
	await lockUser(tx, userId);
	const [application] = await tx
		.select()
		.from(tables.application)
		.where(and(eq(tables.application.id, applicationId), activeApplications(userId)))
		.for("update");
	if (!application) throw new ORPCError("NOT_FOUND");
	if (
		expectedDocuments &&
		(expectedDocuments.resumeId !== application.resumeId ||
			expectedDocuments.coverLetterId !== application.coverLetterId)
	)
		throw new ORPCError("CONFLICT", {
			message: "Selected documents changed elsewhere. Review them before marking as applied.",
		});
	const [workspace] = await tx
		.select()
		.from(tables.careerWorkspace)
		.where(and(eq(tables.careerWorkspace.applicationId, applicationId), eq(tables.careerWorkspace.userId, userId)));
	const current = careerWorkspaceSchema.parse({ ...EMPTY_WORKSPACE, ...workspace?.data });
	parsed = inheritAnswerUsage(parsed, current.answers);
	const reviewedAnswers = inheritAnswerUsage(expectedAnswers, current.answers);
	await assertAiOperations(userId, answerOperations(parsed), ["answer"], tx);
	// A lost success response may be retried only while the committed submission still matches.
	// Draft equality alone also matches a never-submitted application closed in another tab.
	if (application.status !== "saved") {
		const conflict = () =>
			new ORPCError("CONFLICT", {
				message: "This application has changed since submission. Reload it before continuing.",
			});
		const applied = application.activity.findLast(
			(entry) => entry.type === "stage" && entry.stage === "applied" && entry.canonicalTransition !== false,
		);
		if (application.status !== "applied" || !applied || !isDeepStrictEqual(current.answers, parsed)) throw conflict();
		const sent = parsed.filter((answer) => answer.answer.trim());
		if (sent.length) {
			const [snapshot] = await tx
				.select({ id: tables.careerArtifact.id })
				.from(tables.careerArtifact)
				.where(
					and(
						and(
							eq(tables.careerArtifact.userId, userId),
							availableApplicationContext(userId, tables.careerArtifact.applicationId),
						),
						eq(tables.careerArtifact.applicationId, applicationId),
						eq(tables.careerArtifact.inputVersion, hash(JSON.stringify([applicationId, applied.at, sent]))),
					),
				);
			if (!snapshot) throw conflict();
		}
		if (application.resumeId) {
			if (!application.sentResumeVersionId) throw conflict();
			const [version] = await tx
				.select({ id: tables.resumeVersion.id })
				.from(tables.resumeVersion)
				.where(
					and(
						eq(tables.resumeVersion.id, application.sentResumeVersionId),
						eq(tables.resumeVersion.resumeId, application.resumeId),
						eq(tables.resumeVersion.userId, userId),
					),
				);
			if (!version) throw conflict();
		}
		if (application.coverLetterId) {
			if (!application.sentCoverLetterVersionId) throw conflict();
			const [version] = await tx
				.select({ id: tables.coverLetterVersion.id })
				.from(tables.coverLetterVersion)
				.where(
					and(
						eq(tables.coverLetterVersion.id, application.sentCoverLetterVersionId),
						eq(tables.coverLetterVersion.coverLetterId, application.coverLetterId),
						eq(tables.coverLetterVersion.userId, userId),
					),
				);
			if (!version) throw conflict();
		}
		return { application, stages: [] };
	}
	if (!isDeepStrictEqual(current.answers, reviewedAnswers) && !isDeepStrictEqual(current.answers, parsed))
		throw new ORPCError("CONFLICT", {
			message: "Application answers changed elsewhere. Review them before marking as applied.",
		});
	const at = new Date();
	const { values } = await applicationTransitionValues(tx, userId, { status: "applied" }, application, at);
	const [submitted] = await tx
		.update(tables.application)
		.set({
			...values,
		})
		.where(eq(tables.application.id, applicationId))
		.returning();
	if (!submitted) throw new ORPCError("NOT_FOUND");
	const data = careerWorkspaceDataSchema.parse({ ...current, answers: parsed });
	await tx
		.insert(tables.careerWorkspace)
		.values({ applicationId, userId, data })
		.onConflictDoUpdate({ target: tables.careerWorkspace.applicationId, set: { data, updatedAt: at } });
	await recordSentResume(submitted, tx, hasSubmitted(application));
	const sent = parsed.filter((answer) => answer.answer.trim());
	if (sent.length) {
		const [snapshot] = await tx
			.insert(tables.careerArtifact)
			.values({
				userId,
				applicationId,
				interviewId: null,
				title: "Application answers",
				data: { kind: "answers", answers: sent },
				evidence: { factIds: await ownedFactIds(tx, userId, sent), storyIds: [] },
				inputVersion: hash(JSON.stringify([applicationId, at, sent])),
			})
			.returning({ id: tables.careerArtifact.id });
		if (snapshot && !hasSubmitted(application))
			await tx
				.update(tables.careerWorkspace)
				.set({
					submissionReview: sql`jsonb_set(${tables.careerWorkspace.submissionReview}, '{answerVersionId}', ${JSON.stringify(snapshot.id)}::jsonb)`,
					updatedAt: sql`${tables.careerWorkspace.updatedAt}`,
				})
				.where(and(eq(tables.careerWorkspace.applicationId, applicationId), eq(tables.careerWorkspace.userId, userId)));
	}

	return { application: submitted, stages: [savedStageOf(submitted)] };
}

const factSourceKey = (source: CareerSource) =>
	hash(`${source.kind}:${source.id}:${source.quote.trim().toLocaleLowerCase()}`);

/** Called under the account lock; only an explicit selection of the current tombstone can re-add it. */
async function storeFact(tx: DbOrTx, userId: string, fact: FactInput, restorations?: ReadonlySet<string>) {
	const { source } = fact;
	const sourceKey = factSourceKey(source);
	const [suppressed] = await tx
		.select({ id: tables.careerFact.id, status: tables.careerFact.status })
		.from(tables.careerFact)
		.where(
			and(
				eq(tables.careerFact.userId, userId),
				sql`${tables.careerFact.source}->>'kind' = ${source.kind}`,
				sql`${tables.careerFact.source}->>'id' = ${source.id}`,
				source.kind === "resume" ? eq(tables.careerFact.sourceKey, sourceKey) : undefined,
				or(
					eq(tables.careerFact.status, "forgotten"),
					eq(tables.careerFact.status, "excluded"),
					sql`jsonb_array_length(${tables.careerFact.revisions}) > 0`,
				),
			),
		)
		.limit(1);
	if (suppressed) {
		if (suppressed.status !== "forgotten" || !restorations?.has(suppressed.id)) return null;
		const [history] = await tx
			.update(tables.careerFact)
			.set({
				// Keep the privacy cutoff without retaining an old fact ID or source link.
				id: generateId(),
				applicationId: null,
				text: "",
				source: { kind: source.kind, id: "", quote: "" },
				sourceKey: retiredFactSourceKey(suppressed.id),
				revisions: [],
				updatedAt: sql`${tables.careerFact.updatedAt}`,
			})
			.where(and(eq(tables.careerFact.id, suppressed.id), eq(tables.careerFact.status, "forgotten")))
			.returning({ id: tables.careerFact.id });
		if (!history) return null;
	}
	const [row] = await tx
		.insert(tables.careerFact)
		.values({ userId, ...fact, sourceKey })
		.onConflictDoNothing()
		.returning();
	if (suppressed && !row) throw new ORPCError("CONFLICT", { message: "Knowledge changed. Review the resume again." });
	return row ?? null;
}

async function resumeForFacts(userId: string, resumeId: string, reader: DbOrTx = db) {
	const [row] = await reader
		.select({
			id: tables.resume.id,
			name: tables.resume.name,
			data: tables.resume.data,
			updatedAt: tables.resume.updatedAt,
		})
		.from(tables.resume)
		.where(and(eq(tables.resume.id, resumeId), eq(tables.resume.userId, userId), isLive(tables.resume)));
	if (!row) throw new ORPCError("NOT_FOUND");
	return { ...row, ...resumeFactProposals(parseStoredResumeData(row.data)) };
}

const QUOTE_NOT_IN_SOURCE = "The source does not contain that quotation.";

const submissionHistory = {
	status: tables.application.status,
	submittedAt: tables.application.submittedAt,
	activity: tables.application.activity,
	sentResumeVersionId: tables.application.sentResumeVersionId,
	sentCoverLetterVersionId: tables.application.sentCoverLetterVersionId,
};

const workspaceFields = {
	data: tables.careerWorkspace.data,
	submissionReview: tables.careerWorkspace.submissionReview,
};

/** Take the application lock first. A writer that waited must read the previous writer's committed workspace. */
async function lockWorkspace(tx: DbOrTx, userId: string, applicationId: string) {
	const [application] = await tx
		.select(submissionHistory)
		.from(tables.application)
		.where(and(eq(tables.application.id, applicationId), activeApplications(userId)))
		.for("update");
	if (!application) throw new ORPCError("NOT_FOUND");
	const [row] = await tx
		.select(workspaceFields)
		.from(tables.careerWorkspace)
		.where(and(eq(tables.careerWorkspace.applicationId, applicationId), eq(tables.careerWorkspace.userId, userId)));
	const current = careerWorkspaceDataSchema.parse({ ...EMPTY_WORKSPACE, ...row?.data });
	const submitted = hasSubmitted(application);
	const review = row?.submissionReview || submitted ? { submissionReview: row?.submissionReview ?? null } : {};
	return { current, submitted, review };
}

/** The application fields applying an employer's message owns, as stored on the reply for Undo. */
const appliedFields = (row: typeof tables.application.$inferSelect) => ({
	status: row.status,
	laneId: row.laneId,
	closedReason: row.closedReason,
	followUpAt: row.followUpAt?.toISOString() ?? null,
	followUpNote: row.followUpNote,
	followUpDateOnly: row.followUpDateOnly,
});

export const careerService = {
	memoryVersion,
	/**
	 * The source as it is stored when its text contains the quotation, else null. Ask-first proposals and saves check
	 * the same text, so a proposal never quotes words its source doesn't hold.
	 */
	quotedSource: async (userId: string, source: CareerSource, applicationId: string | null) => {
		const { text, id } = await sourceText(userId, source, applicationId);
		return source.quote.trim() && text.includes(source.quote) ? { ...source, id } : null;
	},
	memoryCutoff: async (userId: string) => {
		const [row] = await db
			.select({ at: tables.careerFact.updatedAt })
			.from(tables.careerFact)
			.where(
				and(
					and(
						eq(tables.careerFact.userId, userId),
						availableApplicationContext(userId, tables.careerFact.applicationId),
					),
					or(sql`${tables.careerFact.status} <> 'active'`, sql`jsonb_array_length(${tables.careerFact.revisions}) > 0`),
				),
			)
			.orderBy(desc(tables.careerFact.updatedAt))
			.limit(1);
		return row?.at ?? null;
	},
	profile: async (userId: string) => {
		const [row] = await db.select().from(tables.careerProfile).where(eq(tables.careerProfile.userId, userId));
		return careerProfileDataSchema.parse(row?.data ?? {});
	},
	/** Only untouched UTC accounts adopt a device country. Share the save lock so explicit choices always win. */
	initializeSearchRegions: (userId: string, deviceTimeZone: string) =>
		db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [row] = await tx
				.select({ data: tables.careerProfile.data, timezone: tables.user.timezone })
				.from(tables.user)
				.leftJoin(tables.careerProfile, eq(tables.careerProfile.userId, tables.user.id))
				.where(eq(tables.user.id, userId));
			const data = careerProfileDataSchema.parse(row?.data ?? {});
			const country = countryForTimeZone(deviceTimeZone);
			if (row?.timezone !== "UTC" || data.searchRegions !== undefined || !country) return data;
			data.searchRegions = [country];
			await tx
				.insert(tables.careerProfile)
				.values({ userId, data })
				.onConflictDoUpdate({ target: tables.careerProfile.userId, set: { data, updatedAt: new Date() } });
			return data;
		}),
	saveProfile: (userId: string, input: CareerProfileUpdate) =>
		db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [row] = await tx
				.select({ data: tables.careerProfile.data })
				.from(tables.careerProfile)
				.where(eq(tables.careerProfile.userId, userId));
			const data = mergeCareerProfile(careerProfileDataSchema.parse(row?.data ?? {}), input);
			await tx
				.insert(tables.careerProfile)
				.values({ userId, data })
				.onConflictDoUpdate({ target: tables.careerProfile.userId, set: { data, updatedAt: new Date() } });
			return data;
		}),
	/** Conversation chips, stories and approvals need labels, eligibility and the
	 * originating message for already remembered facts. Keep the order of facts(all). */
	coachFacts: async (userId: string) => {
		const { careerFact: fact, application } = tables;
		const rows = await db
			.select({
				id: fact.id,
				applicationId: fact.applicationId,
				company: application.company,
				text: fact.text,
				status: fact.status,
				updatedAt: fact.updatedAt,
				// A status-only edit also changes updatedAt. The story warning concerns the last correction.
				revisedAt: sql<string | null>`(${fact.revisions} -> -1) ->> 'at'`,
				messageId: sql<
					string | null
				>`case when ${fact.source}->>'kind' = 'user-message' then ${fact.source}->>'id' end`,
			})
			.from(fact)
			.leftJoin(application, and(eq(application.id, fact.applicationId), eq(application.userId, userId)))
			.where(
				and(
					eq(fact.userId, userId),
					availableApplicationContext(userId, fact.applicationId),
					sql`${fact.status} <> 'forgotten'`,
				),
			)
			.orderBy(desc(fact.createdAt), desc(fact.id));
		// The coach only compares timestamps for corrected facts. Avoid a Date and
		// the corresponding RPC type metadata for every unmodified row.
		return rows.map(({ company, messageId, revisedAt, updatedAt, ...item }) => ({
			...item,
			...(company !== null && { company }),
			...(messageId !== null && { messageId }),
			...(revisedAt !== null && { correction: { at: revisedAt, updatedAt } }),
		}));
	},
	/** A document conversation can cite more than one job. Only resolve citations that are still active. */
	citedFacts: (userId: string, ids?: string[]) => {
		const fact = tables.careerFact;
		return db
			.select({ id: fact.id, text: fact.text })
			.from(fact)
			.where(
				and(
					eq(fact.userId, userId),
					availableApplicationContext(userId, fact.applicationId),
					eq(fact.status, "active"),
					ids && inArray(fact.id, ids),
				),
			);
	},
	/** Apply and Saved show the text of linked facts, including switched-off facts retained for review. */
	factReferences: async (input: Owned & { ids?: string[] | undefined }) => {
		await checkApplicationScope(input);
		const fact = tables.careerFact;
		return db
			.select({ id: fact.id, text: fact.text })
			.from(fact)
			.where(and(scopedFacts(input), sql`${fact.status} <> 'forgotten'`, input.ids && inArray(fact.id, input.ids)));
	},
	/** Search the same active facts as context(), without loading source quotes, revisions or usage counts. */
	modelFacts: async (input: Owned & { query?: string; limit?: number }): Promise<ReturnType<typeof modelFact>[]> => {
		await checkApplicationScope(input);
		const fact = tables.careerFact;
		const rows = db
			.select({
				id: fact.id,
				text: fact.text,
				category: fact.category,
				applicationId: fact.applicationId,
				source: {
					kind: sql<CareerSource["kind"]>`${fact.source}->>'kind'`,
					id: sql<string>`${fact.source}->>'id'`,
				},
				updatedAt: fact.updatedAt,
			})
			.from(fact)
			.where(and(scopedFacts(input), eq(fact.status, "active"), factSearch(input.query)))
			.orderBy(desc(fact.createdAt), desc(fact.id));
		return input.limit === undefined ? rows : rows.limit(input.limit);
	},
	/** Facts the coach can use for an application (or shared ones). `all` lists every scope, for Knowledge. */
	facts: async (input: Owned & { query?: string | undefined; all?: boolean | undefined }) => {
		await checkApplicationScope(input);
		const stories = factUsage(input.userId, "stories");
		const savedItems = factUsage(input.userId, "saved_items");
		const rows = await db
			.select({
				fact: tables.careerFact,
				company: tables.application.company,
				stories: stories.count,
				savedItems: savedItems.count,
			})
			.from(tables.careerFact)
			.leftJoin(tables.application, eq(tables.application.id, tables.careerFact.applicationId))
			.leftJoin(stories, eq(stories.factId, tables.careerFact.id))
			.leftJoin(savedItems, eq(savedItems.factId, tables.careerFact.id))
			.where(
				and(
					and(
						eq(tables.careerFact.userId, input.userId),
						availableApplicationContext(input.userId, tables.careerFact.applicationId),
					),
					input.all ? undefined : visible(tables.careerFact.applicationId, input.applicationId),
					sql`${tables.careerFact.status} <> 'forgotten'`,
					factSearch(input.query),
				),
			)
			.orderBy(desc(tables.careerFact.createdAt), desc(tables.careerFact.id));
		return rows.map(({ fact, company, stories: storyCount, savedItems: itemCount }) => ({
			...fact,
			company,
			usedBy: { stories: storyCount ?? 0, savedItems: itemCount ?? 0 },
		}));
	},
	/** Keep expanding a row local, without sending internal identity keys, duplicate
	 * quotes or empty usage counts for every fact in the Knowledge library. */
	factList: async (userId: string) => {
		const facts = await careerService.facts({ userId, applicationId: null, all: true });
		return facts.map((fact) => ({
			...factListItem(fact),
			company: fact.company,
			...(fact.usedBy.stories + fact.usedBy.savedItems > 0 && { usedBy: fact.usedBy }),
		}));
	},
	/** Project metadata in SQL: even legacy forgotten rows must never leave this boundary with private text. */
	forgottenFacts: (userId: string) =>
		db
			.select({ count: sql<number>`count(*)::integer`, at: tables.careerFact.updatedAt })
			.from(tables.careerFact)
			.where(
				and(
					eq(tables.careerFact.userId, userId),
					availableApplicationContext(userId, tables.careerFact.applicationId),
					eq(tables.careerFact.status, "forgotten"),
					notLike(tables.careerFact.sourceKey, `${retiredFactKey}%`),
				),
			)
			.groupBy(tables.careerFact.updatedAt)
			.orderBy(desc(tables.careerFact.updatedAt)),
	proposeResumeFacts: async (userId: string, resumeId: string) => {
		const { data: _data, ...review } = await resumeForFacts(userId, resumeId);
		if (!review.proposals.length) return { ...review, proposals: [] };
		const candidates = review.proposals.map((proposal) => ({
			proposal,
			key: factSourceKey({ kind: "resume", id: resumeId, quote: proposal.quote }),
		}));
		const forgotten = await db
			.select({ id: tables.careerFact.id, key: tables.careerFact.sourceKey })
			.from(tables.careerFact)
			.where(
				and(
					eq(tables.careerFact.userId, userId),
					eq(tables.careerFact.status, "forgotten"),
					inArray(
						tables.careerFact.sourceKey,
						candidates.map(({ key }) => key),
					),
				),
			);
		const ids = new Map(forgotten.map(({ id, key }) => [key, id]));
		return {
			...review,
			proposals: candidates.map(({ proposal, key }) => ({ ...proposal, forgottenFactId: ids.get(key) })),
		};
	},
	saveResumeFacts: (userId: string, input: z.infer<typeof resumeFactsReviewSchema>) =>
		db.transaction(async (tx) => {
			await lockUser(tx, userId);
			await assertSharedDocument(tx, userId, {
				source: { kind: "resume", id: input.resumeId },
				version: input.updatedAt.toISOString(),
			});
			const resume = await resumeForFacts(userId, input.resumeId, tx);
			const quotes = new Set(resume.proposals.map((proposal) => proposal.quote));
			if (input.proposals.some((proposal) => !quotes.has(proposal.quote)))
				throw new ORPCError("BAD_REQUEST", { message: QUOTE_NOT_IN_SOURCE });
			const restorations = new Set(input.restoreForgottenFactIds);
			let saved = 0;
			for (const { quote, ...fact } of input.proposals) {
				const row = await storeFact(
					tx,
					userId,
					{
						...fact,
						applicationId: null,
						source: { kind: "resume", id: resume.id, quote },
					},
					restorations,
				);
				if (row) saved++;
			}
			return { saved, skipped: input.proposals.length - saved };
		}),
	saveFact: async (userId: string, input: FactInput, automatic = false) => {
		const application = await requireCareerApplication({ userId, applicationId: input.applicationId });
		if (automatic && (input.source.kind !== "user-message" || input.text !== input.source.quote))
			throw new ORPCError("BAD_REQUEST", { message: "Automatic memory must quote the user's own words exactly." });
		if (automatic && (await careerService.profile(userId)).memoryMode !== "auto") return null;
		const source = await careerService.quotedSource(userId, input.source, input.applicationId);
		if (!source) throw new ORPCError("BAD_REQUEST", { message: QUOTE_NOT_IN_SOURCE });
		return db.transaction(async (tx) => {
			await lockUser(tx, userId);
			if (application) await assertApplicationVersion(tx, userId, application);
			if (automatic) {
				const [profile] = await tx.select().from(tables.careerProfile).where(eq(tables.careerProfile.userId, userId));
				if (careerProfileDataSchema.parse(profile?.data ?? {}).memoryMode !== "auto") return null;
			}
			return storeFact(tx, userId, { ...input, source });
		});
	},
	updateFact: async (
		userId: string,
		input: {
			id: string;
			text?: string | undefined;
			category?: CareerFactCorrection["category"];
			applicationId?: string | null | undefined;
			before?: CareerFactCorrection["before"] | undefined;
			status?: "active" | "excluded" | undefined;
			share?: boolean | undefined;
		},
	) => {
		const updated = await db.transaction(async (tx) => {
			await lockUser(tx, userId);
			if (input.applicationId) {
				const [application] = await tx
					.select({ id: tables.application.id })
					.from(tables.application)
					.where(and(activeApplications(userId), eq(tables.application.id, input.applicationId)))
					.for("share");
				if (!application) throw new ORPCError("NOT_FOUND");
			}
			const [row] = await tx.select().from(tables.careerFact).where(ownedFact(input.id, userId)).for("update");
			if (!row || row.status === "forgotten") throw new ORPCError("NOT_FOUND");
			if (
				input.before &&
				!isDeepStrictEqual(input.before, {
					text: row.text,
					category: row.category,
					applicationId: row.applicationId,
				})
			)
				throw new ORPCError("CONFLICT", {
					message: "This fact changed. Close the correction and review its current text, type and scope.",
				});
			const text = input.text ?? row.text;
			const category = input.category ?? row.category;
			const applicationId =
				input.applicationId !== undefined ? input.applicationId : input.share ? null : row.applicationId;
			const corrected = text !== row.text || category !== row.category || applicationId !== row.applicationId;
			if (!corrected && (input.status === undefined || input.status === row.status)) return row;
			const [latestStory] = await tx
				.select({ updatedAt: tables.careerStory.updatedAt })
				.from(tables.careerStory)
				.where(and(eq(tables.careerStory.userId, userId), sql`${tables.careerStory.data}->'factIds' ? ${input.id}`))
				.orderBy(desc(tables.careerStory.updatedAt))
				.limit(1);
			// Corrections must sort after the stories they invalidate, even within one clock tick.
			const updatedAt = new Date(
				Math.max(Date.now(), row.updatedAt.getTime() + 1, (latestStory?.updatedAt.getTime() ?? 0) + 1),
			);
			const [updated] = await tx
				.update(tables.careerFact)
				.set({
					text,
					category,
					applicationId,
					updatedAt,
					...(corrected
						? {
								revisions: [
									...row.revisions,
									{
										text: row.text,
										category: row.category,
										applicationId: row.applicationId,
										at: updatedAt.toISOString(),
									},
								].slice(-50),
							}
						: {}),
					...(input.status ? { status: input.status } : {}),
				})
				.where(ownedFact(input.id, userId))
				.returning();
			await invalidateMemory(userId, input.id, tx);
			if (!updated) throw new ORPCError("NOT_FOUND");
			return updated;
		});
		return updated;
	},
	forgetFact: async (userId: string, id: string) => {
		await db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [row] = await tx
				.update(tables.careerFact)
				.set({
					text: "",
					status: "forgotten",
					source: sql`jsonb_set(${tables.careerFact.source}, '{quote}', '""'::jsonb)`,
					revisions: [],
				})
				.where(and(ownedFact(id, userId), notLike(tables.careerFact.sourceKey, `${retiredFactKey}%`)))
				.returning();
			if (!row) {
				// A queued retry against a re-added fact must not touch the new fact or block later changes.
				const [retired] = await tx
					.select({ id: tables.careerFact.id })
					.from(tables.careerFact)
					.where(and(eq(tables.careerFact.userId, userId), eq(tables.careerFact.sourceKey, retiredFactSourceKey(id))));
				if (retired) return;
				throw new ORPCError("NOT_FOUND");
			}
			await invalidateMemory(userId, id, tx, true);
		});
	},
	/** Facts and interview prep link to stories. Keep the narrative and private notes out of those reads. */
	storyReferences: async (input: Owned) => {
		await checkApplicationScope(input);
		const story = tables.careerStory;
		return db
			.select({
				id: story.id,
				data: {
					title: sql<string>`${story.data} ->> 'title'`,
					factIds: sql<string[]>`coalesce(${story.data} -> 'factIds','[]'::jsonb)`,
				},
			})
			.from(story)
			.where(scopedStories(input))
			.orderBy(desc(story.updatedAt), desc(story.id));
	},
	stories: async (input: Owned) => {
		await checkApplicationScope(input);
		return readStories(db, input);
	},
	saveStory: async (userId: string, input: StoryInput, id?: string, expectedMemoryVersion?: string) => {
		const application = await requireCareerApplication({ userId, applicationId: input.applicationId });
		return db.transaction(async (tx) => {
			await lockUser(tx, userId);
			if (application) await assertApplicationVersion(tx, userId, application);
			if (expectedMemoryVersion && expectedMemoryVersion !== (await memoryVersion(userId, tx)))
				throw new ORPCError("CONFLICT", { message: "Career memory changed. Start a fresh reply." });
			const facts = await requireFacts({ userId, applicationId: input.applicationId }, input.factIds, tx);
			const values = {
				applicationId: input.applicationId,
				data: input,
				updatedAt: new Date(Math.max(Date.now(), ...facts.map((fact) => fact.updatedAt.getTime()))),
			};
			const [row] = id
				? await tx
						.update(tables.careerStory)
						.set(values)
						.where(
							and(
								eq(tables.careerStory.id, id),
								and(
									eq(tables.careerStory.userId, userId),
									availableApplicationContext(userId, tables.careerStory.applicationId),
								),
							),
						)
						.returning()
				: await tx
						.insert(tables.careerStory)
						.values({ userId, ...values })
						.returning();
			if (!row) throw new ORPCError("NOT_FOUND");
			return row;
		});
	},
	deleteStory: async (userId: string, id: string) => {
		await db.transaction(async (tx) => {
			await lockUser(tx, userId);
			await tx
				.delete(tables.careerStory)
				.where(
					and(
						eq(tables.careerStory.id, id),
						and(
							eq(tables.careerStory.userId, userId),
							availableApplicationContext(userId, tables.careerStory.applicationId),
						),
					),
				);
		});
	},
	context: async (input: Owned & { interviewId?: string | null | undefined }) => {
		const memoryRevision = await memoryVersion(input.userId);
		const storedApplication = await requireCareerApplication(input);
		const pipeline = storedApplication ? await applicationLaneService.get(input.userId) : null;
		const lane = pipeline?.lanes.find(
			(lane) =>
				lane.id === storedApplication?.laneId ||
				(!storedApplication?.laneId && lane.systemKey === storedApplication?.status),
		);
		const application = storedApplication ? { ...storedApplication, laneLabel: lane?.label ?? null } : null;
		const { preferences, timezone, facts, stories, version: knowledgeRevision } = await readKnowledge(db, input);
		const profile = { ...preferences, timezone };
		let resume: { text: string; version: string; submitted: boolean; source: { kind: string; id: string } } | null =
			null;
		let letter: { text: string; version: string; submitted: boolean; source: { kind: string; id: string } } | null =
			null;
		if (application?.sentResumeVersionId) {
			const [row] = await db
				.select()
				.from(tables.resumeVersion)
				.where(
					and(
						eq(tables.resumeVersion.id, application.sentResumeVersionId),
						eq(tables.resumeVersion.userId, input.userId),
					),
				);
			if (row)
				resume = {
					text: buildMarkdown(row.data),
					version: row.id,
					submitted: true,
					source: { kind: "resume-version", id: row.id },
				};
		} else if (application?.resumeId) {
			const [row] = await db
				.select()
				.from(tables.resume)
				.where(
					and(
						eq(tables.resume.id, application.resumeId),
						eq(tables.resume.userId, input.userId),
						// A linked document in Trash isn't shared; the coach reads on as if none were linked.
						isLive(tables.resume),
					),
				);
			if (row)
				resume = {
					text: buildMarkdown(row.data),
					version: row.updatedAt.toISOString(),
					submitted: false,
					source: { kind: "resume", id: row.id },
				};
		}
		if (application?.sentCoverLetterVersionId) {
			const [row] = await db
				.select()
				.from(tables.coverLetterVersion)
				.where(
					and(
						eq(tables.coverLetterVersion.id, application.sentCoverLetterVersionId),
						eq(tables.coverLetterVersion.userId, input.userId),
					),
				);
			if (row)
				letter = {
					text: row.data.content,
					version: row.id,
					submitted: true,
					source: { kind: "letter-version", id: row.id },
				};
		} else if (application?.coverLetterId) {
			const [row] = await db
				.select()
				.from(tables.coverLetter)
				.where(
					and(
						eq(tables.coverLetter.id, application.coverLetterId),
						eq(tables.coverLetter.userId, input.userId),
						isLive(tables.coverLetter),
					),
				);
			if (row)
				letter = {
					text: row.content,
					version: row.updatedAt.toISOString(),
					submitted: false,
					source: { kind: "letter", id: row.id },
				};
		}
		const blockedSources =
			resume || letter
				? await db
						.select({ source: tables.careerFact.source })
						.from(tables.careerFact)
						.where(withheldSources(input.userId))
				: [];
		if (
			blockedSources.some(
				({ source }) =>
					(source.kind === "resume" && source.id === application?.resumeId) ||
					(source.kind === "resume-version" && source.id === application?.sentResumeVersionId),
			)
		)
			resume = null;
		if (
			blockedSources.some(
				({ source }) =>
					(source.kind === "letter" && source.id === application?.coverLetterId) ||
					(source.kind === "letter-version" && source.id === application?.sentCoverLetterVersionId),
			)
		)
			letter = null;
		const interview = input.interviewId
			? (application?.activity.find((entry) => entry.type === "interview" && entry.id === input.interviewId) ?? null)
			: null;
		const activeFacts = facts.filter((fact) => fact.status === "active").map(modelFact);
		const usableStories = stories.filter(careerStoryFilter(facts, input.applicationId ?? null));
		if (memoryRevision !== (await memoryVersion(input.userId)) || knowledgeRevision !== (await knowledgeVersion(input)))
			throw new ORPCError("CONFLICT", { message: "Career memory changed while preparing context. Try again." });
		const version = contextVersion({
			memory: memoryRevision,
			application: application?.updatedAt,
			pipeline: pipeline?.revision,
			profile,
			facts,
			stories,
			resume: resume?.version,
			letter: letter?.version,
		});
		return {
			application,
			interview,
			profile,
			facts: activeFacts,
			stories: usableStories,
			resume,
			letter,
			version,
			memoryVersion: memoryRevision,
			pipelineRevision: pipeline?.revision ?? null,
			knowledgeVersion: knowledgeRevision,
		};
	},
	/** Saved items for one application (or across all of them for one kind), newest first. */
	savedItems: async (
		input: Owned & { kind?: SavedItemData["kind"] | undefined },
		reader: DbOrTx = db,
		contextOverride?: { version: string } | null,
	) => {
		const rows = await reader
			.select({
				item: tables.careerArtifact,
				company: tables.application.company,
				role: tables.application.role,
				activity: tables.application.activity,
				status: tables.application.status,
				closedReason: tables.application.closedReason,
			})
			.from(tables.careerArtifact)
			.leftJoin(tables.application, eq(tables.application.id, tables.careerArtifact.applicationId))
			.where(
				and(
					and(
						eq(tables.careerArtifact.userId, input.userId),
						availableApplicationContext(input.userId, tables.careerArtifact.applicationId),
					),
					input.applicationId === null
						? isNull(tables.careerArtifact.applicationId)
						: input.applicationId
							? eq(tables.careerArtifact.applicationId, input.applicationId)
							: undefined,
					input.kind ? sql`${tables.careerArtifact.data}->>'kind' = ${input.kind}` : undefined,
				),
			)
			.orderBy(desc(tables.careerArtifact.createdAt), desc(tables.careerArtifact.id));
		// Only generated items display an outdated flag. Empty lists and answer snapshots have no
		// context version to compare, but an explicit application still requires an ownership check.
		let context = contextOverride ?? null;
		if (!context && input.applicationId !== undefined) {
			if (rows.some(({ item }) => item.data.kind !== "answers"))
				context = { version: await savedContextVersion(reader, input) };
			else await checkApplicationScope(input, reader);
		}
		const usage = await readAiUsages(
			input.userId,
			rows.flatMap(({ item }) => savedItemOperations(item)),
			reader,
		);
		return rows.map(({ item, company, role, activity, status, closedReason }) => {
			// Restore schema key order before hashing: JSONB reorders object keys on disk.
			const parsed =
				item.data.kind === "answers" ? careerWorkspaceSchema.shape.answers.safeParse(item.data.answers) : null;
			const answers = parsed?.success ? parsed.data : null;
			return {
				...item,
				aiUsage: combineAiUsage(savedItemOperations(item).flatMap((id) => usage.get(id) ?? [])),
				// Submission writers hash the answers; generated drafts use the context version.
				submission:
					answers !== null &&
					(item.inputVersion === hash(JSON.stringify(answers)) ||
						(activity ?? []).some(
							(entry) =>
								entry.type === "stage" &&
								entry.stage === "applied" &&
								entry.canonicalTransition !== false &&
								item.inputVersion === hash(JSON.stringify([item.applicationId, entry.at, answers])),
						)),
				application: company === null ? null : { company, role: role ?? "", status, closedReason },
				// Knowledge, the posting or documents changed since it was written.
				outdated: item.data.kind !== "answers" && context !== null && item.inputVersion !== context.version,
			};
		});
	},
	/** The answers the user typed for this application's form, as the Apply tab shows them. */
	workspaceAnswers: async (userId: string, applicationId: string, reader: DbOrTx = db) => {
		const [row] = await reader
			.select({ data: tables.careerWorkspace.data })
			.from(tables.careerWorkspace)
			.where(and(eq(tables.careerWorkspace.applicationId, applicationId), eq(tables.careerWorkspace.userId, userId)));
		const parsed = careerWorkspaceSchema.safeParse({ ...EMPTY_WORKSPACE, ...row?.data });
		if (!parsed.success) return [];
		return parsed.data.answers.map(({ question, answer }) => ({ question, answer }));
	},
	createOffer: async (userId: string, { applicationId, ...terms }: z.infer<typeof careerOfferInputSchema>) => {
		const context = await careerService.context({ userId, applicationId });
		if (!context.application) throw new ORPCError("NOT_FOUND");
		return careerService.saveSavedItem({
			userId,
			applicationId,
			interviewId: null,
			title: `${context.application.company} · ${terms.version === "verbal" ? "Verbal offer" : "Written offer"}`,
			data: { kind: "offer", ...terms, origin: "manual" },
			evidence: { factIds: [], storyIds: [] },
			inputVersion: context.version,
		});
	},
	/** Saves a debrief written outside the app. No AI runs, so it carries no verdicts, plan or evidence. */
	saveDebrief: async (userId: string, { newId, ...input }: z.infer<typeof careerDebriefInputSchema>) => {
		const created = newId ? { id: newId, request: { kind: "debrief", ...input } } : undefined;
		// Before the interview check: a retry still gets its debrief back after the interview was removed.
		const retried = created && (await retriedSavedItem(db, userId, created));
		if (retried) return retried;
		const { applicationId, interviewId, question, answer, landed, nextRound = "", priority = "" } = input;
		const context = await careerService.context({ userId, applicationId, interviewId });
		// The question in the user's own words; cutting it must not leave half an emoji, which JSONB refuses.
		const title = question.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "");
		const item = await careerService.saveSavedItem({
			userId,
			applicationId,
			interviewId,
			title,
			data: {
				kind: "debrief",
				origin: "external",
				round: "",
				question,
				answer,
				landed,
				title,
				verdicts: [],
				nextRound,
				priority,
				remember: null,
				plan: [],
			},
			evidence: { factIds: [], storyIds: [] },
			inputVersion: context.version,
			...(created ? { created } : {}),
		});
		if (!item) throw idInUse();
		return item;
	},
	/**
	 * Corrects a saved offer's terms. `expected` is the copy the user edited: a change made elsewhere since then is a
	 * conflict, never overwritten. Where the terms came from is kept.
	 */
	updateOffer: (
		userId: string,
		id: string,
		terms: OfferTerms,
		expected: OfferTerms,
		newVersion = false,
		newId?: string,
	) =>
		db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const nextTerms = { ...offerTermsSchema.parse(terms), variablePercent: terms.variablePercent ?? null };
			const expectedTerms = { ...offerTermsSchema.parse(expected), variablePercent: expected.variablePercent ?? null };
			const request = { kind: "offer-version", id, terms: nextTerms, expected: expectedTerms };
			if (newVersion && newId && (await isRetriedCreate(tx, { table: "careerArtifact", id: newId, userId, request }))) {
				const [version] = await tx
					.select()
					.from(tables.careerArtifact)
					.where(
						and(
							eq(tables.careerArtifact.id, newId),
							eq(tables.careerArtifact.userId, userId),
							availableApplicationContext(userId, tables.careerArtifact.applicationId),
						),
					);
				if (!version || version.data.kind !== "offer") throw new ORPCError("NOT_FOUND");
				return version;
			}
			const [row] = await tx
				.select()
				.from(tables.careerArtifact)
				.where(
					and(
						eq(tables.careerArtifact.id, id),
						eq(tables.careerArtifact.userId, userId),
						availableApplicationContext(userId, tables.careerArtifact.applicationId),
					),
				)
				.for("update");
			if (!row || row.data.kind !== "offer") throw new ORPCError("NOT_FOUND");
			const { kind: _kind, origin, editedAt: _editedAt, ...current } = row.data;
			if (
				!isDeepStrictEqual(
					{ ...offerTermsSchema.parse(current), variablePercent: current.variablePercent ?? null },
					expectedTerms,
				)
			)
				throw new ORPCError("CONFLICT", {
					message: "This offer changed elsewhere. Review the latest terms before saving again.",
				});
			const data: SavedItemData = {
				kind: "offer",
				...nextTerms,
				...(origin ? { origin } : {}),
				editedAt: new Date().toISOString(),
			};
			const company = row.title.split(" · ")[0] ?? "";
			if (newVersion) {
				const [version] = await tx
					.insert(tables.careerArtifact)
					.values({
						...(newId ? { id: newId } : {}),
						userId,
						applicationId: row.applicationId,
						interviewId: row.interviewId,
						title: `${company} · ${terms.version === "verbal" ? "Verbal offer" : "Written offer"}`,
						data,
						evidence: row.evidence,
						inputVersion: row.inputVersion,
					})
					.onConflictDoNothing({ target: tables.careerArtifact.id })
					.returning();
				if (!version) throw idInUse();
				if (newId) await recordCreateRequest(tx, { id: newId, userId, request });
				return version;
			}
			const [updated] = await tx
				.update(tables.careerArtifact)
				.set({ data, title: `${company} · ${terms.version === "verbal" ? "Verbal offer" : "Written offer"}` })
				.where(eq(tables.careerArtifact.id, id))
				.returning();
			if (!updated) throw new ORPCError("NOT_FOUND");
			return updated;
		}),
	saveSavedItem: (input: {
		userId: string;
		applicationId: string | null;
		interviewId: string | null;
		title: string;
		data: SavedItemData;
		evidence: { factIds: string[]; storyIds: string[] };
		inputVersion: string;
		aiOperationId?: string;
		jobId?: string;
		jobLease?: string;
		expectedMemoryVersion?: string;
		expectedKnowledgeVersion?: string;
		expectedPipelineRevision?: number | null;
		/** The ID the client chose, with the request it stands for. */
		created?: { id: string; request: unknown };
	}) =>
		db.transaction(async (tx) => {
			const {
				expectedMemoryVersion,
				expectedKnowledgeVersion,
				expectedPipelineRevision,
				jobLease,
				created,
				...values
			} = input;
			// User → application → schedule → job. No key update permits unrelated FK inserts for this user.
			await lockUser(tx, input.userId);
			const retried = created && (await retriedSavedItem(tx, input.userId, created));
			if (retried) return retried;
			if (input.applicationId === null && (input.data.kind !== "practice" || input.interviewId || input.jobId))
				throw new ORPCError("BAD_REQUEST", {
					message: "Only standalone practice can be saved without an application.",
				});
			const [application] =
				input.applicationId === null
					? []
					: await tx
							.select()
							.from(tables.application)
							.where(and(eq(tables.application.id, input.applicationId), activeApplications(input.userId)))
							.for("update");
			if (input.applicationId !== null && !application) throw new ORPCError("NOT_FOUND");
			if (input.jobId) {
				if (!application || application.status === "closed") return null;
				// Match the schedule editor's lock order. Pausing and publishing cannot pass each other.
				const [job] = await tx
					.select()
					.from(tables.careerJob)
					.where(and(eq(tables.careerJob.id, input.jobId), eq(tables.careerJob.userId, input.userId)));
				if (!job) return null;
				const [schedule] = await tx
					.select()
					.from(tables.careerSchedule)
					.where(eq(tables.careerSchedule.id, job.scheduleId))
					.for("update");
				const [current] = await tx.select().from(tables.careerJob).where(eq(tables.careerJob.id, job.id)).for("update");
				if (
					!schedule?.enabled ||
					!current ||
					current.status !== "running" ||
					current.lease !== jobLease ||
					!current.leaseUntil ||
					current.leaseUntil <= new Date()
				)
					return null;
			}
			if (
				(expectedMemoryVersion !== undefined && expectedMemoryVersion !== (await memoryVersion(input.userId, tx))) ||
				(expectedKnowledgeVersion !== undefined && expectedKnowledgeVersion !== (await knowledgeVersion(input, tx))) ||
				(expectedPipelineRevision !== undefined &&
					expectedPipelineRevision !== (await pipelineRevision(input.userId, tx)))
			)
				throw new ORPCError("CONFLICT", {
					message: "Career knowledge changed while generating this result. Generate it again.",
				});
			const [row] = await tx
				.insert(tables.careerArtifact)
				.values({ ...values, ...(created ? { id: created.id } : {}), jobId: input.jobId ?? null })
				.onConflictDoNothing()
				.returning();
			if (row && created) await recordCreateRequest(tx, { ...created, userId: input.userId });
			return row ?? null;
		}),
	assertMemoryVersion: (
		userId: string,
		expected: string,
		knowledge?: {
			applicationId?: string | null;
			version?: string;
			pipelineRevision?: number | null;
			application?: { id: string; updatedAt: Date };
			documents?: readonly { source: { kind: string; id: string }; version: string }[];
			job?: { id: string; lease: string; providerVersion: string };
			sources?: {
				facts: readonly { id: string; updatedAt: Date }[];
				stories: readonly { id: string; updatedAt: Date }[];
				profile: CareerProfileData & { timezone: string };
			};
		},
		selectedResume?: Pick<typeof tables.resume.$inferSelect, "id" | "data" | "updatedAt">,
		providerId?: string,
		reader?: DbOrTx,
	) => {
		const validate = async (tx: DbOrTx) => {
			if (selectedResume) {
				const [current] = await tx
					.select({ id: tables.resume.id, data: tables.resume.data, updatedAt: tables.resume.updatedAt })
					.from(tables.resume)
					.where(and(eq(tables.resume.id, selectedResume.id), eq(tables.resume.userId, userId), isLive(tables.resume)))
					.for("share");
				if (!isDeepStrictEqual(current, selectedResume))
					throw new ORPCError("CONFLICT", {
						message: "Selected resume changed while preparing roles. Generate suggestions again.",
					});
			}
			if (
				expected !== (await memoryVersion(userId, tx)) ||
				(knowledge &&
					((knowledge.version !== undefined &&
						knowledge.version !== (await knowledgeVersion({ userId, applicationId: knowledge.applicationId }, tx))) ||
						(knowledge.pipelineRevision !== undefined &&
							knowledge.pipelineRevision !== (await pipelineRevision(userId, tx)))))
			)
				throw new ORPCError("CONFLICT", {
					message: "Career knowledge changed while generating this result. Generate it again.",
				});
			if (knowledge?.application) await assertApplicationVersion(tx, userId, knowledge.application);
			for (const document of knowledge?.documents ?? []) await assertSharedDocument(tx, userId, document);
			if (knowledge?.job) {
				const [job] = await tx
					.select({
						enabled: tables.careerSchedule.enabled,
						aiProviderId: tables.careerSchedule.aiProviderId,
						aiProviderVersion: tables.careerSchedule.aiProviderVersion,
						status: tables.careerJob.status,
						lease: tables.careerJob.lease,
						leaseUntil: tables.careerJob.leaseUntil,
					})
					.from(tables.careerJob)
					.innerJoin(tables.careerSchedule, eq(tables.careerJob.scheduleId, tables.careerSchedule.id))
					.where(and(eq(tables.careerJob.id, knowledge.job.id), eq(tables.careerJob.userId, userId)))
					.for("share");
				if (
					!job?.enabled ||
					!providerId ||
					job.aiProviderId !== providerId ||
					job.aiProviderVersion !== knowledge.job.providerVersion ||
					job.status !== "running" ||
					job.lease !== knowledge.job.lease ||
					!job.leaseUntil ||
					job.leaseUntil <= new Date()
				)
					throw new ORPCError("CONFLICT", { message: "Scheduled work was paused or canceled. Nothing was sent." });
			}
			if (knowledge?.sources) {
				const expectedSources = knowledge.sources;
				const scope = { userId, applicationId: knowledge.applicationId };
				const facts = expectedSources.facts.length
					? await tx
							.select({ id: tables.careerFact.id, updatedAt: tables.careerFact.updatedAt })
							.from(tables.careerFact)
							.where(
								and(
									scopedFacts(scope),
									eq(tables.careerFact.status, "active"),
									inArray(
										tables.careerFact.id,
										expectedSources.facts.map(({ id }) => id),
									),
								),
							)
					: [];
				const stories = expectedSources.stories.length
					? await tx
							.select({ id: tables.careerStory.id, updatedAt: tables.careerStory.updatedAt })
							.from(tables.careerStory)
							.where(
								and(
									scopedStories(scope),
									inArray(
										tables.careerStory.id,
										expectedSources.stories.map(({ id }) => id),
									),
								),
							)
					: [];
				const { preferences, timezone } = await profileWithTimezone(tx, userId);
				const changed = (
					before: readonly { id: string; updatedAt: Date }[],
					now: { id: string; updatedAt: Date }[],
				) => {
					const times = new Map(now.map(({ id, updatedAt }) => [id, updatedAt.getTime()]));
					return before.some((entry) => times.get(entry.id) !== entry.updatedAt.getTime());
				};
				if (
					changed(expectedSources.facts, facts) ||
					changed(expectedSources.stories, stories) ||
					!isDeepStrictEqual({ ...preferences, timezone }, expectedSources.profile)
				)
					throw new ORPCError("CONFLICT", { message: "Shared Knowledge changed. Start a new reply." });
			}
			if (providerId) await aiProvidersService.assertAvailable({ id: providerId, userId }, tx);
		};
		return reader
			? validate(reader)
			: db.transaction(async (tx) => {
					await lockUser(tx, userId);
					await validate(tx);
				});
	},
	deleteSavedItem: async (userId: string, id: string) => {
		await db
			.delete(tables.careerArtifact)
			.where(
				and(
					eq(tables.careerArtifact.id, id),
					and(
						eq(tables.careerArtifact.userId, userId),
						availableApplicationContext(userId, tables.careerArtifact.applicationId),
					),
				),
			);
	},
	/** Applies the ticked changes of a read employer message. Reaching Applied goes through Mark as applied. */
	applyReply: async (
		userId: string,
		id: string,
		selected: number[],
		submission?: {
			answers: CareerWorkspace["answers"];
			expectedAnswers: CareerWorkspace["answers"];
			expectedDocuments: { resumeId: string | null; coverLetterId: string | null };
		},
	) => {
		const [saved] = await db
			.select()
			.from(tables.careerArtifact)
			.where(
				and(
					eq(tables.careerArtifact.id, id),
					and(
						eq(tables.careerArtifact.userId, userId),
						availableApplicationContext(userId, tables.careerArtifact.applicationId),
					),
				),
			);
		if (!saved?.applicationId || saved.data.kind !== "reply") throw new ORPCError("NOT_FOUND");
		const applicationId = saved.applicationId;
		// A repeat saved no stage; acknowledging the current row could adopt another device's later move.
		if (saved.data.applied) return { stages: [] };
		const context = await careerService.context({ userId, applicationId });
		return db.transaction(async (tx) => {
			await lockUser(tx, userId);
			let [application] = await tx
				.select()
				.from(tables.application)
				.where(and(eq(tables.application.id, applicationId), activeApplications(userId)))
				.for("update");
			if (!application) throw new ORPCError("NOT_FOUND");
			const [item] = await tx
				.select()
				.from(tables.careerArtifact)
				.where(
					and(
						eq(tables.careerArtifact.id, id),
						and(
							eq(tables.careerArtifact.userId, userId),
							availableApplicationContext(userId, tables.careerArtifact.applicationId),
						),
					),
				)
				.for("update");
			if (!item?.applicationId || item.data.kind !== "reply") throw new ORPCError("NOT_FOUND");
			const data = item.data;
			// A retry after a lost success response sees the committed receipt before submitting again.
			if (data.applied) return { stages: [] };

			if (
				selected.some((index) => !Number.isInteger(index) || index < 0 || index >= data.changes.length) ||
				new Set(selected).size !== selected.length
			)
				throw new ORPCError("BAD_REQUEST", { message: "Choose valid proposed changes." });
			if (
				selected.length &&
				(item.inputVersion !== context.version ||
					context.pipelineRevision !== (await pipelineRevision(userId, tx)) ||
					application.updatedAt.getTime() !== context.application?.updatedAt.getTime() ||
					context.memoryVersion !== (await memoryVersion(userId, tx)))
			)
				throw new ORPCError("CONFLICT", {
					message:
						"This application or its knowledge changed since the message was read. Read the message again before applying changes.",
				});
			// A stage move from Saved is one change: the receipt (answers, documents, versions) commits in this same
			// transaction, so a failed or canceled confirmation leaves neither the submission nor the move behind.
			let submissionStages: ReturnType<typeof savedStageOf>[] = [];
			if (submission) {
				const result = await submitAnswerSnapshot(
					tx,
					userId,
					applicationId,
					submission.answers,
					submission.expectedAnswers,
					submission.expectedDocuments,
				);
				application = result.application;
				submissionStages = result.stages;
			}
			const changes = data.changes.filter((_, index) => selected.includes(index));
			const now = new Date();
			let offerId: string | null = null;
			let status = application.status;
			let followUpAt = application.followUpAt;
			let followUpNote = application.followUpNote;
			for (const change of changes) {
				if (change.type === "stage" && change.stage !== application.status) {
					if (application.status === "saved")
						throw new ORPCError("BAD_REQUEST", { message: "Mark the application as applied first." });
					status = change.stage;
				}
				// One change owns the next step, so its reminder and its words can't overwrite each other.
				// The old reminder belonged to the old next step, so a next step with nothing due clears it.
				if (change.type === "follow-up") {
					followUpAt = change.at ? new Date(change.at) : null;
					followUpNote = change.note || followUpNote;
				}
				if (change.type === "offer" && data.offer && !offerId) {
					const [offer] = await tx
						.insert(tables.careerArtifact)
						.values({
							userId,
							applicationId: application.id,
							interviewId: null,
							title: `${application.company} · ${data.offer.version === "verbal" ? "Verbal offer" : "Written offer"}`,
							data: { kind: "offer", ...data.offer, origin: "message" },
							evidence: { factIds: [], storyIds: [] },
							inputVersion: item.inputVersion,
						})
						.returning({ id: tables.careerArtifact.id });
					offerId = offer?.id ?? null;
				}
			}
			const { values, transition } = await applicationTransitionValues(tx, userId, { status }, application, now);
			const [updated] = await tx
				.update(tables.application)
				.set({
					...values,
					followUpAt,
					followUpNote,
					...(changes.some((change) => change.type === "follow-up") ? { followUpDateOnly: false } : {}),
				})
				.where(and(eq(tables.application.id, application.id), activeApplications(userId)))
				.returning();
			if (!updated) throw new ORPCError("NOT_FOUND");
			if (transition.canonicalTransition && !hasSubmitted(application)) await recordSentResume(updated, tx);
			if (changes.some((change) => change.type === "follow-up")) await syncFollowUp(tx, updated);
			const undo = { before: appliedFields(application), after: appliedFields(updated), offerId };
			await tx
				.update(tables.careerArtifact)
				.set({ data: { ...data, applied: { at: now.toISOString(), changes: selected, undo } } })
				.where(eq(tables.careerArtifact.id, id));
			return { stages: updated && transition.changed ? [savedStageOf(updated)] : submissionStages };
		});
	},
	/**
	 * Reverses Apply: the fields it set go back and the offer it saved is removed, only while nothing has changed them
	 * since. Versions recorded as sent stay; they are what the employer received. Undoing twice is a no-op.
	 */
	undoReply: (userId: string, id: string) =>
		db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [item] = await tx
				.select()
				.from(tables.careerArtifact)
				.where(
					and(
						eq(tables.careerArtifact.id, id),
						and(
							eq(tables.careerArtifact.userId, userId),
							availableApplicationContext(userId, tables.careerArtifact.applicationId),
						),
					),
				)
				.for("update");
			if (!item?.applicationId || item.data.kind !== "reply") throw new ORPCError("NOT_FOUND");
			const { applied, ...data } = item.data;
			if (!applied) return { stages: [] };
			if (!applied.undo)
				throw new ORPCError("BAD_REQUEST", {
					message: "This was applied before Undo was available. Change the application in Applications instead.",
				});
			const { before, after, offerId } = applied.undo;
			const [application] = await tx
				.select()
				.from(tables.application)
				.where(and(eq(tables.application.id, item.applicationId), activeApplications(userId)))
				.for("update");
			if (!application) throw new ORPCError("NOT_FOUND");
			const changed = () =>
				new ORPCError("CONFLICT", {
					message: "This application changed after the update. Change it in Applications instead.",
				});
			if (!isDeepStrictEqual(appliedFields(application), after)) throw changed();
			if (offerId) {
				const [offer] = await tx
					.select({ data: tables.careerArtifact.data })
					.from(tables.careerArtifact)
					.where(
						and(
							eq(tables.careerArtifact.id, offerId),
							and(
								eq(tables.careerArtifact.userId, userId),
								availableApplicationContext(userId, tables.careerArtifact.applicationId),
							),
						),
					)
					.for("update");
				// An offer corrected since is the user's own; a deleted one has nothing left to undo.
				if (offer?.data.kind === "offer" && offer.data.editedAt) throw changed();
				if (offer)
					await tx
						.delete(tables.careerArtifact)
						.where(
							and(
								eq(tables.careerArtifact.id, offerId),
								and(
									eq(tables.careerArtifact.userId, userId),
									availableApplicationContext(userId, tables.careerArtifact.applicationId),
								),
							),
						);
			}
			const { values, transition } = await applicationTransitionValues(
				tx,
				userId,
				{ status: before.status, laneId: before.laneId ?? undefined, closedReason: before.closedReason },
				application,
			);
			// Moving back to Applied is not a new submission: the date sent and what was sent stay as recorded.
			const activity =
				values.activity && before.status === "applied"
					? values.activity.map((entry, index, all) =>
							index === all.length - 1 && entry.type === "stage" ? { ...entry, canonicalTransition: false } : entry,
						)
					: values.activity;
			const [updated] = await tx
				.update(tables.application)
				.set({
					...values,
					...(activity ? { activity } : {}),
					appliedAt: application.appliedAt,
					followUpAt: before.followUpAt ? new Date(before.followUpAt) : null,
					followUpNote: before.followUpNote,
					followUpDateOnly: before.followUpDateOnly,
				})
				.where(eq(tables.application.id, application.id))
				.returning();
			if (!updated) throw new ORPCError("NOT_FOUND");
			await syncFollowUp(tx, updated);
			await tx
				.update(tables.careerArtifact)
				.set({ data: { ...data, applied: null } })
				.where(eq(tables.careerArtifact.id, id));
			return { stages: transition.changed ? [savedStageOf(updated)] : [] };
		}),
	workspace: async (userId: string, applicationId: string) => {
		const [row] = await db
			.select({ ...submissionHistory, ...workspaceFields })
			.from(tables.application)
			.leftJoin(
				tables.careerWorkspace,
				and(eq(tables.careerWorkspace.applicationId, tables.application.id), eq(tables.careerWorkspace.userId, userId)),
			)
			.where(and(eq(tables.application.id, applicationId), activeApplications(userId)));
		if (!row) throw new ORPCError("NOT_FOUND");
		const data: CareerWorkspace = careerWorkspaceDataSchema.parse({ ...EMPTY_WORKSPACE, ...row.data });
		if (row.submissionReview || hasSubmitted(row)) data.submissionReview = row.submissionReview;
		return data;
	},
	/** Each widget saves its whole key; keys it doesn't send keep their stored values. */
	saveWorkspace: async (
		userId: string,
		applicationId: string,
		patch: { [K in keyof CareerWorkspace]?: CareerWorkspace[K] | undefined },
		expected: { [K in keyof CareerWorkspace]?: CareerWorkspace[K] | undefined },
	) => {
		if (Object.hasOwn(patch, "submissionReview") || Object.hasOwn(expected, "submissionReview"))
			throw new ORPCError("BAD_REQUEST", { message: "Submission review is read-only." });
		return await db.transaction(async (tx) => {
			const { current, submitted, review } = await lockWorkspace(tx, userId, applicationId);
			if (submitted) {
				if (patch.checklist !== undefined && !isDeepStrictEqual(patch.checklist, current.checklist))
					throw new ORPCError("CONFLICT", { message: "Review checks cannot change after submission." });
			}
			const proposed = patch.answers
				? { ...patch, answers: inheritAnswerUsage(patch.answers, current.answers) }
				: patch;
			const reviewed = expected.answers
				? { ...expected, answers: inheritAnswerUsage(expected.answers, current.answers) }
				: expected;
			for (const key of Object.keys(proposed) as (keyof typeof current)[]) {
				if (proposed[key] === undefined) continue;
				if (!Object.hasOwn(reviewed, key))
					throw new ORPCError("BAD_REQUEST", {
						message: "Include the previous value for every changed workspace field.",
					});
				if (!isDeepStrictEqual(current[key], reviewed[key]) && !isDeepStrictEqual(current[key], proposed[key]))
					throw new ORPCError("CONFLICT", {
						message:
							"This workspace changed elsewhere. Your draft has not been saved. Review the latest version before trying again.",
					});
			}
			const data = careerWorkspaceDataSchema.parse({
				...current,
				...Object.fromEntries(Object.entries(proposed).filter(([, value]) => value !== undefined)),
			});
			await assertAiOperations(userId, answerOperations(data.answers), ["answer"], tx);
			await tx
				.insert(tables.careerWorkspace)
				.values({ applicationId, userId, data })
				.onConflictDoUpdate({ target: tables.careerWorkspace.applicationId, set: { data, updatedAt: new Date() } });
			return { ...data, ...review };
		});
	},
	/** The application lock serializes removal with workspace saves; only the unchanged target is removed. */
	deleteWorkspaceAnswer: (
		userId: string,
		applicationId: string,
		id: string,
		expected: CareerWorkspace["answers"][number],
	) => {
		return db.transaction(async (tx) => {
			const { current, review } = await lockWorkspace(tx, userId, applicationId);
			const answer = current.answers.find((item) => item.id === id);
			if (answer && !isDeepStrictEqual(answer, expected))
				throw new ORPCError("CONFLICT", {
					message: "This answer changed elsewhere. Review its latest version before removing it.",
				});
			const data = answer ? { ...current, answers: current.answers.filter((item) => item.id !== id) } : current;
			if (answer)
				await tx
					.update(tables.careerWorkspace)
					.set({ data, updatedAt: new Date() })
					.where(
						and(eq(tables.careerWorkspace.applicationId, applicationId), eq(tables.careerWorkspace.userId, userId)),
					);
			return { ...data, ...review };
		});
	},
	/** The submitted answers, document versions and stage are one committed action. */
	submitApplication: (
		userId: string,
		applicationId: string,
		answers: CareerWorkspace["answers"],
		expectedAnswers: CareerWorkspace["answers"],
		expectedDocuments?: { resumeId: string | null; coverLetterId: string | null },
	) => {
		return db.transaction(async (tx) => {
			const { stages } = await submitAnswerSnapshot(
				tx,
				userId,
				applicationId,
				answers,
				expectedAnswers,
				expectedDocuments,
			);
			return { stages };
		});
	},
	/** Copies the workspace's answers into Saved when the application is marked as applied: what was sent. */
	snapshotAnswers: (userId: string, applicationId: string) =>
		db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [application] = await tx
				.select()
				.from(tables.application)
				.where(and(eq(tables.application.id, applicationId), activeApplications(userId)))
				.for("update");
			if (!application) throw new ORPCError("NOT_FOUND");
			if (application.status === "saved")
				throw new ORPCError("BAD_REQUEST", {
					message: "Mark the application as applied before recording sent answers.",
				});
			const [existing] = await tx
				.select({ id: tables.careerArtifact.id })
				.from(tables.careerArtifact)
				.where(
					and(
						eq(tables.careerArtifact.applicationId, applicationId),
						and(
							eq(tables.careerArtifact.userId, userId),
							availableApplicationContext(userId, tables.careerArtifact.applicationId),
						),
						sql`${tables.careerArtifact.data}->>'kind' = 'answers'`,
					),
				);
			if (existing) return;
			const [workspace] = await tx
				.select()
				.from(tables.careerWorkspace)
				.where(and(eq(tables.careerWorkspace.applicationId, applicationId), eq(tables.careerWorkspace.userId, userId)));
			const answers = careerWorkspaceSchema
				.parse({ ...EMPTY_WORKSPACE, ...workspace?.data })
				.answers.filter((answer) => answer.answer.trim());
			if (!answers.length) return;
			const applied = application.activity.findLast(
				(entry) => entry.type === "stage" && entry.stage === "applied" && entry.canonicalTransition !== false,
			);
			if (!applied || !workspace || workspace.updatedAt.getTime() >= new Date(applied.at).getTime())
				throw new ORPCError("CONFLICT", {
					message: "These answers changed after submission and cannot be recorded as sent.",
				});
			const [snapshot] = await tx
				.insert(tables.careerArtifact)
				.values({
					userId,
					applicationId,
					interviewId: null,
					title: "Application answers",
					data: { kind: "answers", answers },
					evidence: { factIds: await ownedFactIds(tx, userId, answers), storyIds: [] },
					inputVersion: hash(JSON.stringify(answers)),
				})
				.returning({ id: tables.careerArtifact.id });
			if (
				snapshot &&
				workspace.submissionReview?.stageEntryId === applied.id &&
				!workspace.submissionReview.answerVersionId
			)
				await tx
					.update(tables.careerWorkspace)
					.set({
						submissionReview: { ...workspace.submissionReview, answerVersionId: snapshot.id },
						updatedAt: sql`${tables.careerWorkspace.updatedAt}`,
					})
					.where(
						and(eq(tables.careerWorkspace.applicationId, applicationId), eq(tables.careerWorkspace.userId, userId)),
					);
		}),
	/** Saves a discovered role to Applications at Saved, with the posting link and why it matched. */
	trackOpportunity: async (userId: string, id: string) => {
		const applicationId = (await trackOpportunities(userId, [id])).get(id);
		if (applicationId === undefined) throw new ORPCError("NOT_FOUND");
		if (!applicationId)
			throw new ORPCError("CONFLICT", { message: "This role was dismissed. Refresh the review queue." });
		return { applicationId };
	},
	trackOpportunities: async (userId: string, ids: string[]) => {
		const links = await trackOpportunities(userId, ids);
		return { failed: ids.filter((id) => !links.get(id)) };
	},
	exportData: async (userId: string) => {
		const [
			profile,
			facts,
			stories,
			artifacts,
			schedules,
			notifications,
			threads,
			messages,
			attachments,
			opportunities,
			jobs,
			transcripts,
			workspaces,
			reviewedAnswers,
		] = await Promise.all([
			careerService.profile(userId),
			db.select().from(tables.careerFact).where(eq(tables.careerFact.userId, userId)),
			db.select().from(tables.careerStory).where(eq(tables.careerStory.userId, userId)),
			db.select().from(tables.careerArtifact).where(eq(tables.careerArtifact.userId, userId)),
			db.select().from(tables.careerSchedule).where(eq(tables.careerSchedule.userId, userId)),
			db.select().from(tables.careerNotification).where(eq(tables.careerNotification.userId, userId)),
			db
				.select()
				.from(tables.agentThread)
				.where(and(eq(tables.agentThread.userId, userId), isNull(tables.agentThread.deletedAt))),
			// Messages of live conversations only: a deleted conversation's words aren't part of the account any more.
			db
				.select()
				.from(tables.agentMessage)
				.where(
					and(
						eq(tables.agentMessage.userId, userId),
						inArray(
							tables.agentMessage.threadId,
							db
								.select({ id: tables.agentThread.id })
								.from(tables.agentThread)
								.where(and(eq(tables.agentThread.userId, userId), isNull(tables.agentThread.deletedAt))),
						),
					),
				),
			db.select().from(tables.agentAttachment).where(eq(tables.agentAttachment.userId, userId)),
			db.select().from(tables.careerOpportunity).where(eq(tables.careerOpportunity.userId, userId)),
			db.select().from(tables.careerJob).where(eq(tables.careerJob.userId, userId)),
			db.select().from(tables.careerTranscript).where(eq(tables.careerTranscript.userId, userId)),
			db.select().from(tables.careerWorkspace).where(eq(tables.careerWorkspace.userId, userId)),
			db.select().from(tables.careerAnswer).where(eq(tables.careerAnswer.userId, userId)),
		]);
		return {
			profile,
			facts,
			stories,
			artifacts,
			schedules,
			notifications: notifications.map((row) => ({ ...row, ...noticeText(row.notice) })),
			threads,
			messages,
			attachments,
			opportunities,
			jobs,
			transcripts,
			workspaces,
			reviewedAnswers,
		};
	},
};
