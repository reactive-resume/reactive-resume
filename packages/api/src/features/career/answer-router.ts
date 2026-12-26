import z from "zod";
import { aiOperationIdsSchema } from "@reactive-resume/schema/ai-usage";
import { reviewedAnswerInputSchema, reuseAnswerInputSchema } from "@reactive-resume/schema/application-answers";
import { careerStoryInputSchema } from "@reactive-resume/schema/career";
import { protectedProcedure } from "../../context";
import { reviewedAnswerSchema, reviewedAnswerViewSchema } from "../../dto/career";
import { reviewedAnswers } from "./answers";

const reference = z.object({ id: z.string(), applicationId: z.string().nullable(), revision: z.string() });

export const answerRouter = {
	evidence: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.input(
			z.object({
				applicationId: z.string().min(1),
				selected: z.object({ factIds: z.array(z.string()).max(320), storyIds: z.array(z.string()).max(10) }).optional(),
			}),
		)
		.output(
			z.object({
				facts: z.array(reference.extend({ text: z.string() })),
				stories: z.array(reference.extend({ data: careerStoryInputSchema })),
			}),
		)
		.handler(({ context, input }) => reviewedAnswers.evidence(context.user.id, input.applicationId, input.selected)),
	list: protectedProcedure
		.route({
			method: "GET",
			path: "/career/answers",
			tags: ["Career"],
			operationId: "listReviewedAnswers",
			summary: "List reviewed answers with current evidence and reuse eligibility",
		})
		.input(z.object({ applicationId: z.string().min(1) }))
		.output(z.array(reviewedAnswerViewSchema))
		.handler(({ context, input }) => reviewedAnswers.list(context.user.id, input.applicationId)),
	save: protectedProcedure
		.route({
			method: "POST",
			path: "/career/answers",
			tags: ["Career"],
			operationId: "saveReviewedAnswer",
			summary: "Explicitly review and save reusable wording",
		})
		.input(reviewedAnswerInputSchema)
		.output(reviewedAnswerSchema)
		.handler(({ context, input }) => reviewedAnswers.save(context.user.id, input)),
	reuse: protectedProcedure
		.route({
			method: "POST",
			path: "/career/answers/{id}/reuse",
			tags: ["Career"],
			operationId: "reuseReviewedAnswer",
			summary: "Review a scoped answer and return an independent draft copy",
		})
		.input(reuseAnswerInputSchema)
		.output(
			z.object({ text: z.string(), factIds: z.array(z.string()), aiOperationIds: aiOperationIdsSchema.optional() }),
		)
		.handler(({ context, input }) => reviewedAnswers.reuse(context.user.id, input)),
	delete: protectedProcedure
		.route({
			method: "DELETE",
			path: "/career/answers/{id}",
			tags: ["Career"],
			operationId: "deleteReviewedAnswer",
			summary: "Delete a saved answer without changing submitted copies",
		})
		.input(z.object({ id: z.string().min(1), expectedRevision: z.number().int().positive() }))
		.output(z.void())
		.handler(({ context, input }) => reviewedAnswers.delete(context.user.id, input.id, input.expectedRevision)),
};
