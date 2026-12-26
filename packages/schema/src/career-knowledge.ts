import z from "zod";
import { MAX_RESUME_FACT_CHARACTERS } from "./career-defaults";

export const careerScopeSchema = z.object({ applicationId: z.string().min(1).nullable().default(null) });

export const careerSourceSchema = z.object({
	kind: z.enum([
		"user-message",
		"resume",
		"letter",
		"resume-version",
		"letter-version",
		"attachment",
		"manual",
		"debrief",
	]),
	id: z.string().max(255),
	quote: z.string().max(4000),
});
export type CareerSource = z.infer<typeof careerSourceSchema>;

export const factCategorySchema = z.enum(["accomplishment", "experience", "skill", "preference"]);
export type FactCategory = z.infer<typeof factCategorySchema>;

export const careerFactRevisionSchema = z.object({
	text: z.string(),
	at: z.string(),
	category: z.string().optional(),
	applicationId: z.string().nullable().optional(),
});
export type CareerFactRevision = z.infer<typeof careerFactRevisionSchema>;

type ListedFact = {
	id: string;
	applicationId: string | null;
	text: string;
	status: string;
	category: string;
	revisions: CareerFactRevision[];
	source: CareerSource;
	createdAt: Date;
	updatedAt: Date;
};

/** Use the same shape for the list and the result of editing a single row. Epoch milliseconds
 * keep exact comparisons without per-field RPC type information or two Date objects per row. */
export function factListItem(fact: ListedFact) {
	const { id, applicationId, text, status, category, revisions, source } = fact;
	return {
		id,
		applicationId,
		text,
		status,
		category,
		revisions,
		createdAt: fact.createdAt.getTime(),
		updatedAt: fact.updatedAt.getTime(),
		// A missing quote means an exact match. An empty or superseded quote stays explicit.
		source: { kind: source.kind, id: source.id, ...(source.quote !== text && { quote: source.quote }) },
	};
}

/** A separate correction contract prevents older servers from saving text while ignoring its private scope. */
export const careerFactCorrectionSchema = z
	.object({
		id: z.string().min(1),
		before: z.object({ text: z.string(), category: z.string(), applicationId: z.string().nullable() }),
		text: z.string().trim().min(1).max(2000).optional(),
		category: factCategorySchema.optional(),
		applicationId: z.string().min(1).nullable().optional(),
	})
	.strict()
	.refine((input) => input.text !== undefined || input.category !== undefined || input.applicationId !== undefined, {
		message: "Choose a correction.",
	});
export type CareerFactCorrection = z.infer<typeof careerFactCorrectionSchema>;

export const careerFactInputSchema = careerScopeSchema.extend({
	text: z.string().trim().min(1).max(2000),
	category: factCategorySchema,
	source: careerSourceSchema,
});

// Bound submitted input before normalization so runtime and published lengths agree.
const resumeFactTextSchema = z.string().max(MAX_RESUME_FACT_CHARACTERS).trim().min(1).regex(/\S/);

export const resumeFactProposalSchema = careerFactInputSchema.pick({ text: true, category: true }).extend({
	text: resumeFactTextSchema.describe(
		"Non-blank fact text. At most 2,000 characters including surrounding whitespace; trimmed before saving.",
	),
	quote: resumeFactTextSchema.describe(
		"Non-blank source quotation. At most 2,000 characters including surrounding whitespace; trimmed before saving.",
	),
});
export const resumeFactsReviewSchema = z.object({
	resumeId: z.string().min(1),
	updatedAt: z.coerce.date(),
	proposals: z.array(resumeFactProposalSchema).min(1).max(50),
	restoreForgottenFactIds: z
		.array(z.string().min(1))
		.max(50)
		.optional()
		.describe(
			"Current forgotten fact IDs from the preview, for excerpts the user explicitly selected to re-add. Omitting this field keeps forgotten facts suppressed.",
		),
});

export const careerStoryInputSchema = careerScopeSchema.extend({
	title: z.string().trim().min(1).max(200),
	situation: z.string().trim().min(1).max(4000),
	task: z.string().trim().min(1).max(4000),
	action: z.string().trim().min(1).max(6000),
	result: z.string().trim().max(4000).default(""),
	reflection: z.string().trim().max(4000).default(""),
	factIds: z.array(z.string().min(1)).max(30).default([]),
	tags: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
});
export type CareerStoryData = z.infer<typeof careerStoryInputSchema>;
