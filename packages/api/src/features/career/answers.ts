import type { DbOrTx } from "@reactive-resume/db/client";
import type { ReviewedAnswerInput } from "@reactive-resume/schema/application-answers";
import type { reuseAnswerInputSchema } from "@reactive-resume/schema/application-answers";
import type z from "zod";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ORPCError } from "@orpc/client";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import {
	answerFactRevision,
	answerStoryRevision,
	answerScopeAllows,
	normalizeAnswerText,
	reviewedAnswerEvidence,
	reviewedAnswerInputSchema,
	reuseAnswerInputSchema as reuseSchema,
} from "@reactive-resume/schema/application-answers";
import { assertAiOperations } from "../ai/usage";
import { availableApplicationContext } from "../applications/access";
import { activeApplications } from "../applications/access";
import { lockUser } from "../documents/ownership";

async function application(reader: DbOrTx, userId: string, id: string) {
	const [row] = await reader
		.select({ id: tables.application.id, company: tables.application.company })
		.from(tables.application)
		.where(and(activeApplications(userId), eq(tables.application.id, id)));
	if (!row) throw new ORPCError("NOT_FOUND");
	return row;
}
type EvidenceScope = { applicationId: string; ids?: string[] | undefined } | { ids: string[]; applicationId?: never };

function evidenceFilter(
	table: typeof tables.careerStory | typeof tables.careerFact,
	userId: string,
	scope: EvidenceScope,
) {
	return and(
		eq(table.userId, userId),
		availableApplicationContext(userId, table.applicationId),
		scope.applicationId === undefined
			? undefined
			: or(isNull(table.applicationId), eq(table.applicationId, scope.applicationId)),
		scope.ids && sql`${table.id} = any(${sql.param(scope.ids)}::text[])`,
	);
}

async function evidenceFacts(reader: DbOrTx, userId: string, scope: EvidenceScope) {
	if (scope.ids?.length === 0) return [];
	const fact = tables.careerFact;
	return await reader
		.select({
			id: fact.id,
			applicationId: fact.applicationId,
			updatedAt: fact.updatedAt,
			text: fact.text,
			category: fact.category,
			source: fact.source,
			status: fact.status,
		})
		.from(fact)
		.where(and(evidenceFilter(fact, userId, scope), eq(fact.status, "active")))
		.orderBy(desc(fact.createdAt), desc(fact.id));
}

async function evidenceStories(reader: DbOrTx, userId: string, scope: EvidenceScope) {
	if (scope.ids?.length === 0) return [];
	const story = tables.careerStory;
	return await reader
		.select({ id: story.id, applicationId: story.applicationId, updatedAt: story.updatedAt, data: story.data })
		.from(story)
		.where(evidenceFilter(story, userId, scope))
		.orderBy(desc(story.updatedAt), desc(story.id));
}

type Answer = typeof tables.careerAnswer.$inferSelect;

/** A library may cite the same fact many times. Read and fingerprint each distinct reference once. */
async function evidenceIndex(reader: DbOrTx, userId: string, rows: Answer[]) {
	const ids = { fact: new Set<string>(), story: new Set<string>() };
	for (const row of rows) for (const ref of row.evidence) ids[ref.kind].add(ref.id);
	const facts = await evidenceFacts(reader, userId, { ids: [...ids.fact] });
	const stories = await evidenceStories(reader, userId, { ids: [...ids.story] });
	return {
		fact: new Map(
			facts.map((fact) => [fact.id, { applicationId: fact.applicationId, revision: answerFactRevision(fact) }]),
		),
		story: new Map(
			stories.map((story) => [story.id, { applicationId: story.applicationId, revision: answerStoryRevision(story) }]),
		),
	};
}

const visible = (id: string | null, applicationId: string | null) => id === null || id === applicationId;

function evidenceState(row: Answer, current: Awaited<ReturnType<typeof evidenceIndex>>) {
	return row.evidence.map((ref) => {
		const item = current[ref.kind].get(ref.id);
		const status =
			!item || !visible(item.applicationId, row.applicationId)
				? ("removed" as const)
				: item.revision !== ref.revision
					? ("changed" as const)
					: ("current" as const);
		return { ...ref, status };
	});
}

export const reviewedAnswers = {
	/** All choices for editing, only cited records for reuse. Quotes and revision histories stay on the server. */
	evidence: async (userId: string, applicationId: string, selected?: { factIds: string[]; storyIds: string[] }) => {
		await application(db, userId, applicationId);
		const [facts, stories] = await Promise.all([
			evidenceFacts(db, userId, { applicationId, ids: selected?.factIds }),
			evidenceStories(db, userId, { applicationId, ids: selected?.storyIds }),
		]);
		return {
			facts: facts.map((fact) => ({
				id: fact.id,
				applicationId: fact.applicationId,
				text: fact.text,
				revision: answerFactRevision(fact),
			})),
			stories: stories.map((story) => ({
				id: story.id,
				applicationId: story.applicationId,
				data: story.data,
				revision: answerStoryRevision(story),
			})),
		};
	},
	list: async (userId: string, applicationId: string, reader: DbOrTx = db) => {
		const target = await application(reader, userId, applicationId);
		const rows = await reader
			.select()
			.from(tables.careerAnswer)
			.where(
				and(
					eq(tables.careerAnswer.userId, userId),
					availableApplicationContext(userId, tables.careerAnswer.applicationId),
				),
			)
			.orderBy(desc(tables.careerAnswer.reviewedAt));
		const current = await evidenceIndex(reader, userId, rows);
		return rows.map((row) => {
			const evidence = evidenceState(row, current);
			const stale = evidence.some((ref) => ref.status !== "current");
			return { ...row, evidence, stale, canReuse: !stale && answerScopeAllows(row, target) };
		});
	},
	save: (userId: string, raw: ReviewedAnswerInput) => {
		const input = reviewedAnswerInputSchema.parse(raw);
		return db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const target = await application(tx, userId, input.applicationId);
			const [existing] = input.id
				? await tx
						.select()
						.from(tables.careerAnswer)
						.where(
							and(
								eq(tables.careerAnswer.id, input.id),
								and(
									eq(tables.careerAnswer.userId, userId),
									availableApplicationContext(userId, tables.careerAnswer.applicationId),
								),
							),
						)
				: [];
			if (input.id && !existing) throw new ORPCError("NOT_FOUND");
			if (existing && existing.revision !== input.expectedRevision)
				throw new ORPCError("CONFLICT", { message: "This saved answer changed. Reopen it before reviewing again." });
			if (existing && !answerScopeAllows(existing, target))
				throw new ORPCError("BAD_REQUEST", {
					message:
						"This answer is restricted to its employer or application. Open that application to edit it, or save a separately reviewed answer.",
				});
			const aiOperationIds = [...new Set(input.aiOperationIds ?? existing?.aiOperationIds ?? [])];
			await assertAiOperations(userId, aiOperationIds, ["answer"], tx);
			const applicationId = input.scope === "application" ? target.id : null;
			const selectedStories = (await evidenceStories(tx, userId, { ids: input.storyIds })).filter((story) =>
				visible(story.applicationId, applicationId),
			);
			const factIds = [...new Set([...input.factIds, ...selectedStories.flatMap((story) => story.data.factIds)])];
			const selectedFacts = (await evidenceFacts(tx, userId, { ids: factIds })).filter((fact) =>
				visible(fact.applicationId, applicationId),
			);
			if (new Set(input.storyIds).size !== selectedStories.length || factIds.length !== selectedFacts.length)
				throw new ORPCError("BAD_REQUEST", {
					message:
						"Choose current Knowledge evidence available to this scope. Reusable and employer answers can only link shared evidence.",
				});
			const evidence = reviewedAnswerEvidence(selectedFacts, selectedStories, input.factIds, input.storyIds);
			if (!isDeepStrictEqual(evidence, input.expectedEvidence))
				throw new ORPCError("CONFLICT", {
					message: "Supporting evidence changed. Reload and review it before saving.",
				});
			const duplicateKey = createHash("sha256")
				.update(
					JSON.stringify([
						normalizeAnswerText(input.question),
						input.scope,
						input.scope === "application"
							? target.id
							: input.scope === "employer"
								? normalizeAnswerText(target.company)
								: "",
					]),
				)
				.digest("hex");
			const [duplicate] = await tx
				.select()
				.from(tables.careerAnswer)
				.where(
					and(
						and(
							eq(tables.careerAnswer.userId, userId),
							availableApplicationContext(userId, tables.careerAnswer.applicationId),
						),
						eq(tables.careerAnswer.duplicateKey, duplicateKey),
					),
				);
			if (duplicate && duplicate.id !== input.id)
				throw new ORPCError("CONFLICT", {
					message: "An answer for this question and scope already exists. Edit that saved answer instead.",
				});
			const values = {
				question: input.question,
				answer: input.answer,
				aiOperationIds,
				source: input.source,
				scope: input.scope,
				employer: target.company,
				applicationId,
				sourceApplicationId: existing?.sourceApplicationId ?? target.id,
				factIds: [...new Set(input.factIds)],
				storyIds: [...new Set(input.storyIds)],
				evidence,
				reviewedAt: new Date(),
				revision: (existing?.revision ?? 0) + 1,
				duplicateKey,
			};
			const [row] = existing
				? await tx.update(tables.careerAnswer).set(values).where(eq(tables.careerAnswer.id, existing.id)).returning()
				: await tx
						.insert(tables.careerAnswer)
						.values({ ...values, userId })
						.returning();
			if (!row) throw new ORPCError("NOT_FOUND");
			return row;
		});
	},
	/** Returns a reviewed copy; existing workspace CAS and submission owners retain all persistence. */
	reuse: (userId: string, raw: z.infer<typeof reuseAnswerInputSchema>) => {
		const input = reuseSchema.parse(raw);
		return db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const target = await application(tx, userId, input.applicationId);
			const [row] = await tx
				.select()
				.from(tables.careerAnswer)
				.where(
					and(
						and(
							eq(tables.careerAnswer.userId, userId),
							availableApplicationContext(userId, tables.careerAnswer.applicationId),
						),
						eq(tables.careerAnswer.id, input.id),
					),
				);
			if (!row) throw new ORPCError("NOT_FOUND");
			if (row.revision !== input.expectedRevision)
				throw new ORPCError("CONFLICT", { message: "This saved answer changed. Review its latest wording." });
			if (!answerScopeAllows(row, target))
				throw new ORPCError("BAD_REQUEST", {
					message:
						"This answer is restricted to its employer or application. Save a separately reviewed reusable answer first.",
				});
			if (evidenceState(row, await evidenceIndex(tx, userId, [row])).some((ref) => ref.status !== "current"))
				throw new ORPCError("CONFLICT", {
					message: "Supporting evidence changed or was removed. Review the saved answer first.",
				});
			return { text: input.answer, factIds: row.factIds, aiOperationIds: row.aiOperationIds };
		});
	},
	delete: (userId: string, id: string, expectedRevision: number) =>
		db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [row] = await tx
				.select({ revision: tables.careerAnswer.revision })
				.from(tables.careerAnswer)
				.where(
					and(
						and(
							eq(tables.careerAnswer.userId, userId),
							availableApplicationContext(userId, tables.careerAnswer.applicationId),
						),
						eq(tables.careerAnswer.id, id),
					),
				);
			if (!row) throw new ORPCError("NOT_FOUND");
			if (row.revision !== expectedRevision)
				throw new ORPCError("CONFLICT", { message: "This saved answer changed. Reopen it before deleting." });
			await tx.delete(tables.careerAnswer).where(eq(tables.careerAnswer.id, id));
		}),
};
