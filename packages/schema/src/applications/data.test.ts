import type { ApplicationStatus, ApplicationTimelineEntry } from "./data";
import { describe, expect, it } from "vite-plus/test";
import {
	applicationTimelineEntrySchema,
	hasApplicationSubmission,
	latestStageEntryId,
	nextInterviewKind,
} from "./data";

const stage = (status: ApplicationStatus): Extract<ApplicationTimelineEntry, { type: "stage" }> => ({
	id: status,
	type: "stage",
	stage: status,
	at: new Date("2026-10-29T12:00:00Z"),
});

describe("confirmed application submission", () => {
	it("recognizes a submitted stage without documents or checklist ticks", () => {
		expect(hasApplicationSubmission({ status: "screening", activity: [] })).toBe(true);
	});
	it("preserves submission after closing, but never from closing a saved job or old history after returning", () => {
		expect(hasApplicationSubmission({ status: "closed", activity: [stage("saved"), stage("closed")] })).toBe(false);
		expect(
			hasApplicationSubmission({ status: "closed", activity: [stage("applied"), stage("interview"), stage("closed")] }),
		).toBe(true);
		expect(
			hasApplicationSubmission({ status: "closed", activity: [{ ...stage("applied"), canonicalTransition: false }] }),
		).toBe(false);
		expect(hasApplicationSubmission({ status: "saved", activity: [stage("applied"), stage("saved")] })).toBe(false);
	});
	it("keeps a closed job sent when it still carries a recorded sent document", () => {
		// The API locks a sent version once it exists and a timeline edit cannot remove it, so a
		// closed job that was applied earlier stays sent even after the applied entry is deleted.
		expect(
			hasApplicationSubmission({
				status: "closed",
				activity: [stage("saved"), stage("closed")],
				sentResumeVersionId: "version-sent",
			}),
		).toBe(true);
		expect(
			hasApplicationSubmission({
				status: "closed",
				activity: [stage("saved"), stage("closed")],
				sentCoverLetterVersionId: "letter-sent",
			}),
		).toBe(true);
		// Without a sent document, closing a saved job is still not a submission.
		expect(hasApplicationSubmission({ status: "closed", activity: [stage("saved"), stage("closed")] })).toBe(false);
	});
});

it("stage-write identity survives date edits, API sorting, legacy dates and same-clock moves", () => {
	const legacy = { ...stage("saved"), at: new Date("2099-01-01T12:00:00Z") };
	const first = { ...stage("applied"), writeSequence: 1 };
	const second = { ...stage("interview"), at: new Date("2026-10-29T08:00:00Z"), writeSequence: 2 };
	for (const entries of [
		[legacy, first, second],
		[second, first, legacy],
	]) {
		expect(latestStageEntryId(entries.map((entry) => applicationTimelineEntrySchema.parse(entry)))).toBe("interview");
	}
	expect(latestStageEntryId([legacy, { ...second, at: new Date("2020-01-01") }])).toBe("interview");
	expect(latestStageEntryId([stage("applied"), legacy])).toBe("saved");
});

describe("nextInterviewKind", () => {
	it("suggests the step after the furthest interview, then Other", () => {
		expect(nextInterviewKind([])).toBe("screening");
		expect(nextInterviewKind([], true)).toBe("technical");
		expect(nextInterviewKind(["screening"])).toBe("technical");
		expect(nextInterviewKind(["technical", "screening"])).toBe("behavioral");
		expect(nextInterviewKind(["onsite"])).toBe("other");
		expect(nextInterviewKind(["other"])).toBe("other");
	});
});
