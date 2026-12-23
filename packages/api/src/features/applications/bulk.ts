import type { applicationDto } from "../../dto/application";
import type { FirstSubmission } from "./submissions";
import type { z } from "zod";
import { and, inArray, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import { application as table } from "@reactive-resume/db/schema";
import { latestStageEntryId } from "@reactive-resume/schema/applications/data";
import { lockUser } from "../documents/ownership";
import { activeApplications } from "./access";
import { applicationTransitionValues, ensureApplicationPipeline, savedStageOf } from "./lanes";
import { hasSubmitted, isSentStage, recordSubmissionReviews, sentDocuments } from "./submissions";

type BulkUpdate = z.infer<typeof applicationDto.bulkUpdate.input> & { userId: string };

export const bulkUpdate = (input: BulkUpdate) =>
	db.transaction(async (tx) => {
		await lockUser(tx, input.userId);
		const pipeline = await ensureApplicationPipeline(tx, input.userId);
		const scope = and(inArray(table.id, input.ids), activeApplications(input.userId));

		const rows = await tx
			.select({
				id: table.id,
				userId: table.userId,
				company: table.company,
				status: table.status,
				laneId: table.laneId,
				closedReason: table.closedReason,
				appliedAt: table.appliedAt,
				activity: table.activity,
				tags: table.tags,
				submittedAt: table.submittedAt,
				sentResumeVersionId: table.sentResumeVersionId,
				sentCoverLetterVersionId: table.sentCoverLetterVersionId,
				resumeId: table.resumeId,
				coverLetterId: table.coverLetterId,
				resumeFileUrl: table.resumeFileUrl,
				coverLetterUrl: table.coverLetterUrl,
			})
			.from(table)
			.where(scope)
			.orderBy(table.id)
			.for("update");
		const expected = new Map(input.expectedStages?.map((stage) => [stage.id, stage]));
		const stages: ReturnType<typeof savedStageOf>[] = [];
		const changes = [];
		const reviews: FirstSubmission[] = [];
		for (const row of rows) {
			// Rows are locked, so this check and the write below see the same stage: a move made since wins, even one
			// that has come back to the same stage. Every move, lane-only ones too, adds a stage change, so a client that
			// sends one is checked on it rather than on the lane, which also changes without a move (a retired lane's
			// rows going to its replacement, a legacy row getting its default lane).
			const stage = expected.get(row.id);
			if (
				stage &&
				(stage.status !== row.status ||
					(stage.closedReason ?? null) !== (row.closedReason ?? null) ||
					(stage.stageEntryId === undefined
						? stage.laneId !== undefined && (stage.laneId ?? null) !== (row.laneId ?? null)
						: stage.stageEntryId !== latestStageEntryId(row.activity)))
			)
				continue;

			const { values, transition } = await applicationTransitionValues(
				tx,
				input.userId,
				input,
				row,
				new Date(),
				pipeline,
			);
			const tags = [...new Set([...row.tags, ...(input.addTags ?? [])])];
			if (!transition.changed && tags.length === row.tags.length) {
				stages.push(savedStageOf(row));
				continue;
			}
			const next = { ...row, ...values };
			stages.push(savedStageOf(next));
			const first = transition.canonicalTransition && isSentStage(next.status) && !hasSubmitted(row);
			const submittedAt = first ? new Date() : null;
			if (submittedAt) reviews.push({ ...next, submittedAt });
			changes.push({
				id: row.id,
				status: next.status,
				lane: next.laneId,
				reason: next.closedReason,
				tags,
				event: values.activity?.at(-1),
				applied: values.appliedAt,
				submitted: submittedAt,
			});
		}
		if (changes.length) {
			const snapshots = await sentDocuments(tx, input.userId, reviews);
			const edits = changes.map((change) => {
				const snapshot = snapshots.get(change.id);
				return snapshot
					? {
							...change,
							resume: snapshot.sentResumeVersionId,
							score: snapshot.sentCheckScore,
							letter: snapshot.sentCoverLetterVersionId,
						}
					: change;
			});
			// Only the generated entry crosses the connection. Keep the existing timeline, snapshots and
			// first submission date on the server. The locked primary keys ensure one source row per update.
			await tx
				.update(table)
				.set({
					status: sql`edits.status`,
					laneId: sql`edits.lane`,
					closedReason: sql`edits.reason`,
					tags: sql`edits.tags`,
					activity: sql`case when edits.event is null then ${table.activity} else ${table.activity} || edits.event end`,
					appliedAt: sql`coalesce(edits.applied,${table.appliedAt})`,
					submittedAt: sql`coalesce(edits.submitted,${table.submittedAt})`,
					sentResumeVersionId: sql`coalesce(edits.resume,${table.sentResumeVersionId})`,
					sentCheckScore: sql`coalesce(edits.score,${table.sentCheckScore})`,
					sentCoverLetterVersionId: sql`coalesce(edits.letter,${table.sentCoverLetterVersionId})`,
				})
				.from(sql`jsonb_to_recordset(${JSON.stringify(edits)}::jsonb) as edits(
 id text,status text,lane text,reason text,tags text[],event jsonb,
 applied timestamptz,submitted timestamptz,resume text,score smallint,letter text
 )`)
				.where(and(activeApplications(input.userId), sql`${table.id}=edits.id`));
			await recordSubmissionReviews(tx, input.userId, reviews);
		}
		return { updated: stages.length, stages };
	});
