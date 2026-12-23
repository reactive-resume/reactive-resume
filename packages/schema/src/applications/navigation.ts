import type { ApplicationStatus, ApplicationTimelineEntry } from "./data";
import { firstReplyDueAt } from "./next-step";

type Job = {
	id: string;
	status: ApplicationStatus;
	activity: ApplicationTimelineEntry[];
	appliedAt: Date | number;
	followUpAt?: Date | null | undefined;
	followUpDateOnly?: boolean | undefined;
	resumeId?: string | null | undefined;
	coverLetterId?: string | null | undefined;
	sentResumeVersionId?: string | null | undefined;
	sentCoverLetterVersionId?: string | null | undefined;
};

const asDate = (value: Date | number) => (typeof value === "number" ? new Date(value) : value);

/** The same projection of the board's optimistic rows and the sidebar's smaller server read. */
export function applicationNavigation(jobs: readonly Job[]) {
	let active = 0;
	const replyDueAt: number[] = [];
	const attention: (Pick<Job, "id" | "status" | "activity" | "followUpDateOnly"> & {
		appliedAt: Date;
		followUpAt: Date | null;
	})[] = [];
	const sent: { id: string; appliedAt: Date; resumeId: string | null; coverLetterId: string | null }[] = [];
	for (const job of jobs) {
		const { id, status, activity, appliedAt, followUpAt, followUpDateOnly } = job;
		// Closing an application doesn't change the sent dates in Documents.
		const resumeId = job.sentResumeVersionId ? (job.resumeId ?? null) : null;
		const coverLetterId = job.sentCoverLetterVersionId ? (job.coverLetterId ?? null) : null;
		if (resumeId || coverLetterId)
			sent.push({
				id,
				appliedAt: asDate(appliedAt),
				resumeId,
				coverLetterId,
			});
		if (status === "closed") continue;
		active++;
		// Saved jobs without reminders can never contribute to Needs you. For the others the
		// browser still evaluates the exact same rule on every clock tick in the user's timezone.
		if (status === "saved" && !followUpAt) continue;
		// Until a reminder, interview or follow-up is recorded, waiting for a reply has
		// one absolute deadline. Leave it to the client clock to count when it passes.
		if (!followUpAt && (status === "applied" || status === "screening") && activity.every((e) => e.type === "stage")) {
			const due = firstReplyDueAt(job);
			if (due !== undefined) replyDueAt.push(due);
			continue;
		}
		attention.push({
			id,
			status,
			appliedAt: asDate(appliedAt),
			followUpAt: followUpAt ?? null,
			followUpDateOnly: followUpAt ? followUpDateOnly : false,
			activity,
		});
	}
	return { active, replyDueAt, attention, sent };
}
