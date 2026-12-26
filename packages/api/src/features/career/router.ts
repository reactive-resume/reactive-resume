import { ORPCError } from "@orpc/server";
import z from "zod";
import { aiOperationIdsSchema } from "@reactive-resume/schema/ai-usage";
import {
	careerDebriefInputSchema,
	careerFactInputSchema,
	careerFactCorrectionSchema,
	resumeFactProposalSchema,
	resumeFactsReviewSchema,
	careerOfferInputSchema,
	careerProfileDataSchema,
	careerProfileUpdateSchema,
	careerScheduleInputSchema,
	careerScopeSchema,
	careerSourceSchema,
	careerStoryInputSchema,
	careerWorkspaceSchema,
	generateTaskSchema,
	memoryModeSchema,
	roleSuggestionsInputSchema,
	roleSuggestionsOutputSchema,
	offerTermsSchema,
} from "@reactive-resume/schema/career";
import { OPPORTUNITY_BATCH_SIZE } from "@reactive-resume/schema/career-schedule";
import { protectedProcedure } from "../../context";
import { savedStagesSchema } from "../../dto/application";
import {
	careerFactSchema,
	careerNotificationSchema,
	careerOpportunitySchema,
	careerScheduleListItemSchema,
	careerScheduleSchema,
	careerStorySchema,
	savedItemSchema,
} from "../../dto/career";
import { aiRequestRateLimit } from "../../middleware/rate-limit";
import { searchScope } from "../web-access/regions";
import { answerRouter } from "./answer-router";
import { generateCareer } from "./generate";
import { careerJobs } from "./jobs";
import { suggestTargetRoles } from "./role-suggestions";
import { careerService, fitEvidence, knowledgeSummary } from "./service";
import { careerVoiceRouter } from "./voice";

const id = z.object({ id: z.string().min(1) });
const selection = z.object({ ids: z.array(id.shape.id).min(1).max(OPPORTUNITY_BATCH_SIZE) });
const reviewResult = z.object({ failed: z.array(id.shape.id) });
const applicationInput = z.object({ applicationId: z.string().min(1) });
const savedItemOutput = savedItemSchema.extend({
	application: z
		.object({
			company: z.string(),
			role: z.string(),
			status: z.string().nullable().optional(),
			closedReason: z.string().nullable().optional(),
		})
		.nullable(),
	outdated: z.boolean(),
	submission: z
		.boolean()
		.optional()
		.describe("Answers recorded at submission, separate from generated or current drafts."),
});

export const careerRouter = {
	knowledgeSummary: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.input(applicationInput.optional())
		.output(
			z.object({
				factCount: z.number().int().nonnegative(),
				activeCount: z.number().int().nonnegative(),
				storyCount: z.number().int().nonnegative(),
				hasPendingRoles: z.boolean(),
				hasEditableResume: z.boolean(),
				active: z.array(id).max(30),
				stories: z.array(id).max(8),
			}),
		)
		.handler(({ context, input }) => knowledgeSummary(context.user.id, input?.applicationId)),
	suggestTargetRoles: protectedProcedure
		.use(aiRequestRateLimit)
		.route({
			method: "POST",
			path: "/career/target-roles/suggest",
			tags: ["Career"],
			operationId: "suggestCareerTargetRoles",
			summary: "Suggest editable target roles",
			description:
				"Sends only the explicitly selected owned resume and opted-in active shared Knowledge to the selected tested AI provider. Requires recipientVersion from the disclosed aiProviders.list configuration; changed settings return CONFLICT before sending. Returns unsaved suggestions with source quotes for user review. Does not search, schedule, save evidence or apply.",
		})
		.input(roleSuggestionsInputSchema)
		.output(roleSuggestionsOutputSchema)
		.handler(({ context, input, signal }) => suggestTargetRoles(context.user.id, input, signal)),
	answers: answerRouter,
	voice: careerVoiceRouter,
	schedules: protectedProcedure
		.route({
			method: "GET",
			path: "/career/schedules",
			tags: ["Career"],
			operationId: "listCareerSchedules",
			summary: "List career schedules",
		})
		.input(z.object({}))
		.output(z.array(careerScheduleListItemSchema))
		.handler(({ context }) => careerJobs.list(context.user.id)),
	saveSchedule: protectedProcedure
		.route({
			method: "POST",
			path: "/career/schedules",
			tags: ["Career"],
			operationId: "saveCareerSchedule",
			summary: "Save a career schedule",
		})
		.input(careerScheduleInputSchema.extend({ id: z.string().optional() }))
		.output(careerScheduleSchema)
		.handler(async ({ context, input }) => {
			if (input.kind === "discovery" && input.enabled)
				await searchScope(context.user.id, context.reqHeaders.get("x-client-timezone") ?? undefined);
			return careerJobs.save(context.user.id, input);
		}),
	deleteSchedule: protectedProcedure
		.route({
			method: "DELETE",
			path: "/career/schedules/{id}",
			tags: ["Career"],
			operationId: "deleteCareerSchedule",
			summary: "Delete a career schedule",
		})
		.input(id)
		.output(z.void())
		.handler(({ context, input }) => careerJobs.delete(context.user.id, input.id)),
	notifications: protectedProcedure
		.route({
			method: "GET",
			path: "/career/notifications",
			tags: ["Career"],
			operationId: "listCareerNotifications",
			summary: "List career notifications",
		})
		.input(z.object({}))
		.output(z.array(careerNotificationSchema))
		.handler(({ context }) => careerJobs.notifications(context.user.id)),
	markNotificationRead: protectedProcedure
		.route({
			method: "POST",
			path: "/career/notifications/{id}/read",
			tags: ["Career"],
			operationId: "readCareerNotification",
			summary: "Mark a career notification as read",
		})
		.input(id)
		.output(z.void())
		.handler(({ context, input }) => careerJobs.markRead(context.user.id, input.id)),
	opportunities: protectedProcedure
		.route({
			method: "GET",
			path: "/career/opportunities",
			tags: ["Career"],
			operationId: "listCareerOpportunities",
			summary: "List discovered opportunities",
		})
		.input(z.object({}))
		.output(z.array(careerOpportunitySchema))
		.handler(({ context }) => careerJobs.opportunities(context.user.id)),
	pendingOpportunities: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.output(
			z.array(
				careerOpportunitySchema.pick({
					id: true,
					url: true,
					role: true,
					company: true,
					location: true,
					discoverySource: true,
					firstSeenAt: true,
					lastSeenAt: true,
					trackedApplicationId: true,
					matches: true,
					unknowns: true,
				}),
			),
		)
		.handler(({ context }) => careerJobs.pendingOpportunities(context.user.id)),
	dismissOpportunities: protectedProcedure
		.route({ method: "DELETE", tags: ["Internal"] })
		.input(selection)
		.output(reviewResult)
		.handler(({ context, input }) => careerJobs.dismissOpportunities(context.user.id, input.ids)),
	trackOpportunities: protectedProcedure
		.route({ method: "POST", tags: ["Internal"] })
		.input(selection)
		.output(reviewResult)
		.handler(({ context, input }) => careerService.trackOpportunities(context.user.id, input.ids)),
	dismissOpportunity: protectedProcedure
		.route({
			method: "DELETE",
			path: "/career/opportunities/{id}",
			tags: ["Career"],
			operationId: "dismissCareerOpportunity",
			summary: "Dismiss a discovered opportunity",
		})
		.input(id)
		.output(z.void())
		.handler(({ context, input }) => careerJobs.dismissOpportunity(context.user.id, input.id)),
	trackOpportunity: protectedProcedure
		.route({
			method: "POST",
			path: "/career/opportunities/{id}/track",
			tags: ["Career"],
			operationId: "trackCareerOpportunity",
			summary: "Track a discovered opportunity",
			description: "Creates an application at Saved with the posting link, summary and the preferences it matched.",
		})
		.input(id)
		.output(applicationInput)
		.handler(({ context, input }) => careerService.trackOpportunity(context.user.id, input.id)),
	profile: protectedProcedure
		.route({
			method: "GET",
			path: "/career/profile",
			tags: ["Career"],
			operationId: "getCareerProfile",
			summary: "Get career preferences",
		})
		.input(z.object({}).optional())
		.output(careerProfileDataSchema)
		.handler(({ context }) => careerService.profile(context.user.id)),
	saveProfile: protectedProcedure
		.route({
			method: "PUT",
			path: "/career/profile",
			tags: ["Career"],
			operationId: "saveCareerProfile",
			summary: "Save career preferences",
			description:
				"Legacy full save: omitted memoryMode and searchRegions retain stored values; other omitted fields use their defaults.",
		})
		.input(careerProfileDataSchema.extend({ memoryMode: memoryModeSchema.optional() }))
		.output(careerProfileDataSchema)
		.handler(({ context, input }) => careerService.saveProfile(context.user.id, input)),
	updateProfile: protectedProcedure
		.route({
			method: "PATCH",
			path: "/career/profile",
			tags: ["Career"],
			operationId: "updateCareerProfile",
			summary: "Update career preferences",
			description: "Saves the supplied fields. Omitted fields keep their stored values.",
		})
		.input(careerProfileUpdateSchema)
		.output(careerProfileDataSchema)
		.handler(({ context, input }) => careerService.saveProfile(context.user.id, input)),
	factList: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.output(
			z.array(
				careerFactSchema
					.pick({
						id: true,
						applicationId: true,
						company: true,
						text: true,
						status: true,
						category: true,
						revisions: true,
					})
					.extend({
						createdAt: z.number(),
						updatedAt: z.number(),
						source: careerSourceSchema.partial({ quote: true }),
						usedBy: careerFactSchema.shape.usedBy.optional(),
					}),
			),
		)
		.handler(({ context }) => careerService.factList(context.user.id)),
	coachFacts: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.output(
			z.array(
				careerFactSchema.pick({ id: true, applicationId: true, text: true, status: true }).extend({
					company: z.string().optional(),
					messageId: z.string().optional(),
					correction: z.object({ at: z.string(), updatedAt: z.date() }).optional(),
				}),
			),
		)
		.handler(({ context }) => careerService.coachFacts(context.user.id)),
	citedFacts: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.input(z.object({ ids: z.array(z.string()).max(300).optional() }))
		.output(z.array(z.object({ id: z.string(), text: z.string() })))
		.handler(({ context, input }) => careerService.citedFacts(context.user.id, input.ids)),
	factReferences: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.input(applicationInput.extend({ ids: z.array(z.string()).max(300).optional() }))
		.output(z.array(z.object({ id: z.string(), text: z.string() })))
		.handler(({ context, input }) => careerService.factReferences({ userId: context.user.id, ...input })),
	facts: protectedProcedure
		.route({
			method: "GET",
			path: "/career/facts",
			tags: ["Career"],
			operationId: "listCareerFacts",
			summary: "List career facts",
		})
		.input(
			careerScopeSchema.extend({
				query: z.string().max(500).optional(),
				all: z.boolean().optional().describe("Every fact, shared and private to any application."),
			}),
		)
		.output(z.array(careerFactSchema))
		.handler(({ context, input }) => careerService.facts({ userId: context.user.id, ...input })),
	forgottenFacts: protectedProcedure
		.route({
			method: "GET",
			path: "/career/facts/forgotten",
			tags: ["Career"],
			operationId: "listForgottenCareerFactCounts",
			summary: "List redacted forgotten fact counts and timestamps",
		})
		.input(z.object({}))
		.output(z.array(z.object({ count: z.number().int().positive(), at: z.date() })))
		.handler(({ context }) => careerService.forgottenFacts(context.user.id)),
	proposeResumeFacts: protectedProcedure
		.route({
			method: "POST",
			path: "/career/facts/resume/preview",
			tags: ["Career"],
			operationId: "proposeResumeFacts",
			summary: "Review facts from an owned resume",
			description: "Returns visible resume excerpts without saving facts or contacting an AI provider.",
		})
		.input(z.object({ resumeId: z.string().min(1) }))
		.output(
			z.object({
				id: z.string(),
				name: z.string(),
				updatedAt: z.coerce.date(),
				proposals: z.array(resumeFactProposalSchema.extend({ forgottenFactId: z.string().optional() })).max(50),
				omitted: z.number().int().nonnegative(),
			}),
		)
		.handler(({ context, input }) => careerService.proposeResumeFacts(context.user.id, input.resumeId)),
	saveResumeFacts: protectedProcedure
		.route({
			method: "POST",
			path: "/career/facts/resume/import",
			tags: ["Career"],
			operationId: "saveResumeFacts",
			summary: "Save reviewed resume facts",
			description:
				"Atomically saves only selected facts as shared Knowledge, retaining their exact resume quotations. Rejects a changed or trashed source. Existing, corrected and switched-off Knowledge is preserved. Pass the preview IDs for forgotten facts the user selected to re-add.",
		})
		.input(resumeFactsReviewSchema)
		.output(z.object({ saved: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() }))
		.handler(({ context, input }) => careerService.saveResumeFacts(context.user.id, input)),
	saveFact: protectedProcedure
		.route({
			method: "POST",
			path: "/career/facts",
			tags: ["Career"],
			operationId: "saveCareerFact",
			summary: "Save a career fact",
		})
		.input(careerFactInputSchema)
		.output(careerFactSchema.omit({ usedBy: true, company: true }).nullable())
		.handler(({ context, input }) => careerService.saveFact(context.user.id, input)),
	updateFact: protectedProcedure
		.route({
			method: "PATCH",
			path: "/career/facts/{id}",
			tags: ["Career"],
			operationId: "updateCareerFact",
			summary: "Update a career fact",
		})
		.input(
			id.extend({
				text: z.string().trim().min(1).max(2000).optional(),
				status: z.enum(["active", "excluded"]).optional(),
				share: z.boolean().optional(),
			}),
		)
		.output(z.void())
		.handler(async ({ context, input }) => {
			await careerService.updateFact(context.user.id, input);
		}),
	// The inline controls consume the committed row, including the revision that
	// determines if an existing story can still be used. Keep the public PATCH void.
	updateFactUsage: protectedProcedure
		.route({ tags: ["Internal"] })
		.use(({ context, next }) => {
			if (!context.authentication?.permissions.includes("read")) throw new ORPCError("FORBIDDEN");
			return next();
		})
		.input(z.union([id.extend({ status: z.enum(["active", "excluded"]) }), id.extend({ share: z.literal(true) })]))
		.output(careerFactSchema.omit({ usedBy: true, company: true }))
		.handler(({ context, input }) => careerService.updateFact(context.user.id, input)),
	correctFact: protectedProcedure
		.route({
			method: "POST",
			path: "/career/facts/{id}/corrections",
			tags: ["Career"],
			operationId: "correctCareerFact",
			summary: "Atomically correct a fact's text, type or scope",
			description:
				"Requires the reviewed text, category and scope. Rejects changed or forgotten facts and unavailable application scopes without saving any correction.",
		})
		.input(careerFactCorrectionSchema)
		.output(z.void())
		.handler(async ({ context, input }) => {
			await careerService.updateFact(context.user.id, input);
		}),
	forgetFact: protectedProcedure
		.route({
			method: "DELETE",
			path: "/career/facts/{id}",
			tags: ["Career"],
			operationId: "forgetCareerFact",
			summary: "Forget a career fact",
		})
		.input(id)
		.output(z.void())
		.handler(({ context, input }) => careerService.forgetFact(context.user.id, input.id)),
	storyReferences: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.input(careerScopeSchema)
		.output(z.array(id.extend({ data: careerStoryInputSchema.pick({ title: true, factIds: true }) })))
		.handler(({ context, input }) => careerService.storyReferences({ userId: context.user.id, ...input })),
	stories: protectedProcedure
		.route({
			method: "GET",
			path: "/career/stories",
			tags: ["Career"],
			operationId: "listCareerStories",
			summary: "List career stories",
		})
		.input(careerScopeSchema)
		.output(z.array(careerStorySchema))
		.handler(({ context, input }) => careerService.stories({ userId: context.user.id, ...input })),
	saveStory: protectedProcedure
		.route({
			method: "POST",
			path: "/career/stories",
			tags: ["Career"],
			operationId: "saveCareerStory",
			summary: "Save a career story",
		})
		.input(careerStoryInputSchema.extend({ id: z.string().optional() }))
		.output(careerStorySchema)
		.handler(({ context, input: { id, ...input } }) => careerService.saveStory(context.user.id, input, id)),
	deleteStory: protectedProcedure
		.route({
			method: "DELETE",
			path: "/career/stories/{id}",
			tags: ["Career"],
			operationId: "deleteCareerStory",
			summary: "Delete a career story",
		})
		.input(id)
		.output(z.void())
		.handler(({ context, input }) => careerService.deleteStory(context.user.id, input.id)),
	savedItems: protectedProcedure
		.route({
			method: "GET",
			path: "/career/saved",
			tags: ["Career"],
			operationId: "listCareerSavedItems",
			summary: "List saved career work",
			description:
				"Lists all saved work by default, or one application. Use scope=shared without an applicationId for standalone practice attempts.",
		})
		.input(
			z
				.object({
					applicationId: z.string().min(1).optional(),
					scope: z.enum(["all", "shared"]).optional(),
					kind: z.enum(["fit", "briefing", "practice", "debrief", "answers", "reply", "offer"]).optional(),
				})
				.refine((input) => input.scope !== "shared" || !input.applicationId, {
					message: "Shared work has no application.",
					path: ["applicationId"],
				}),
		)
		.output(z.array(savedItemOutput))
		.handler(({ context, input }) =>
			careerService.savedItems({
				userId: context.user.id,
				...input,
				...(input.scope === "shared" ? { applicationId: null } : {}),
			}),
		),
	createOffer: protectedProcedure
		.route({
			method: "POST",
			path: "/career/offers",
			tags: ["Career"],
			operationId: "createCareerOffer",
			summary: "Save manually entered offer terms",
		})
		.input(careerOfferInputSchema)
		.output(savedItemSchema.nullable())
		.handler(({ context, input }) => careerService.createOffer(context.user.id, input)),
	saveDebrief: protectedProcedure
		.route({
			method: "POST",
			path: "/career/debriefs",
			tags: ["Career"],
			operationId: "saveCareerDebrief",
			summary: "Save an interview debrief",
			description:
				"Saves one question from a real interview, the user's answer and how it landed, without calling an AI provider. Nothing is compared with Knowledge, so the debrief is shown as not reviewed. Each call adds a debrief. The Debrief tab shows only one: on the web, the latest for the most recent interview; in the phone apps, the latest for the application, whichever interview it was for. All of them stay in Library. Supply the same newId and payload when retrying after a lost response.",
		})
		.input(careerDebriefInputSchema)
		.output(savedItemSchema)
		.handler(({ context, input }) => careerService.saveDebrief(context.user.id, input)),
	updateOffer: protectedProcedure
		.route({
			method: "PATCH",
			path: "/career/offers/{id}",
			tags: ["Career"],
			operationId: "updateCareerOffer",
			summary: "Correct saved offer terms",
			description:
				"Corrects saved terms, or saves a new version when newVersion is true. `expected` is the copy being corrected; concurrent changes conflict. Supply the same newId and payload when retrying a new version after a lost response; a deleted version cannot be recreated by retrying.",
		})
		.input(
			id.extend({
				terms: offerTermsSchema,
				expected: offerTermsSchema,
				newVersion: z.boolean().optional(),
				newId: z.uuid().optional(),
			}),
		)
		.output(savedItemSchema)
		.handler(({ context, input }) =>
			careerService.updateOffer(context.user.id, input.id, input.terms, input.expected, input.newVersion, input.newId),
		),
	deleteSavedItem: protectedProcedure
		.route({
			method: "DELETE",
			path: "/career/saved/{id}",
			tags: ["Career"],
			operationId: "deleteCareerSavedItem",
			summary: "Delete saved career work",
		})
		.input(id)
		.output(z.void())
		.handler(({ context, input }) => careerService.deleteSavedItem(context.user.id, input.id)),
	generate: protectedProcedure
		.use(aiRequestRateLimit)
		.route({
			method: "POST",
			path: "/career/generate",
			tags: ["Career"],
			operationId: "generateCareerWork",
			summary: "Generate AI work for an application",
			description:
				"Asks the default AI connection for one structured piece of work for an application (fit check, briefing, practice feedback, debrief review, employer message, answer draft). Everything but answer drafts is saved. Practice with a shared story may use a null applicationId; other tasks require an application.",
		})
		.input(
			applicationInput
				.extend({
					applicationId: z.string().min(1).nullable(),
					locale: z.string().max(20).default("en-US"),
					task: generateTaskSchema,
				})
				.refine(
					(input) =>
						input.applicationId !== null ||
						(input.task.task === "practice" && Boolean(input.task.storyId) && !input.task.interviewId),
					{ message: "Choose an application, or a shared story to practice.", path: ["applicationId"] },
				),
		)
		.output(
			z.object({
				item: savedItemSchema.nullable(),
				answer: z
					.object({
						text: z.string(),
						factIds: z.array(z.string()),
						note: z.string().nullable().default(null),
						aiOperationIds: aiOperationIdsSchema.optional(),
					})
					.nullable(),
			}),
		)
		.handler(({ context, input, signal }) =>
			generateCareer({ userId: context.user.id, ...input, ...(signal ? { signal } : {}) }),
		),
	applyReply: protectedProcedure
		.route({
			method: "POST",
			path: "/career/saved/{id}/apply",
			tags: ["Career"],
			operationId: "applyCareerReply",
			summary: "Apply suggested changes from a message",
		})
		.input(
			id.extend({
				changes: z.array(z.number().int().min(0)).max(4),
				/** Present when the user confirmed "Mark as applied" inline, so the receipt and stage move commit together. */
				submission: z
					.object({
						answers: careerWorkspaceSchema.shape.answers,
						expectedAnswers: careerWorkspaceSchema.shape.answers,
						expectedDocuments: z.object({
							resumeId: z.string().nullable(),
							coverLetterId: z.string().nullable(),
						}),
					})
					.optional(),
			}),
		)
		.output(
			z.object({
				stages: savedStagesSchema.describe(
					"The stage this call saved, with its stage-write ID. Empty on repeats or when no stage changed.",
				),
			}),
		)
		.handler(({ context, input }) =>
			careerService.applyReply(context.user.id, input.id, input.changes, input.submission),
		),
	fitEvidence: protectedProcedure
		.route({
			method: "GET",
			path: "/career/fit-evidence/{applicationId}",
			tags: ["Career"],
			operationId: "getCareerFitEvidence",
			summary: "Check whether Fit has usable evidence",
		})
		.input(applicationInput)
		.output(z.object({ usable: z.boolean() }))
		.handler(async ({ context, input }) => ({
			usable: await fitEvidence({ userId: context.user.id, ...input }),
		})),

	undoReply: protectedProcedure
		.route({
			method: "POST",
			path: "/career/saved/{id}/undo",
			tags: ["Career"],
			operationId: "undoCareerReply",
			summary: "Undo changes applied from a message",
			description:
				"Restores the application fields the changes set and removes the offer they saved, while nothing has changed them since. Sent document versions stay recorded.",
		})
		.input(id)
		.output(z.object({ stages: savedStagesSchema }))
		.handler(({ context, input }) => careerService.undoReply(context.user.id, input.id)),
	workspace: protectedProcedure
		.route({
			method: "GET",
			path: "/career/workspace/{applicationId}",
			tags: ["Career"],
			operationId: "getCareerWorkspace",
			summary: "Get an application workspace",
		})
		.input(applicationInput)
		.output(careerWorkspaceSchema)
		.handler(({ context, input }) => careerService.workspace(context.user.id, input.applicationId)),
	saveWorkspace: protectedProcedure
		.route({
			method: "PATCH",
			path: "/career/workspace/{applicationId}",
			tags: ["Career"],
			operationId: "saveCareerWorkspace",
			summary: "Save an application workspace",
		})
		.input(
			applicationInput
				.extend(careerWorkspaceSchema.omit({ submissionReview: true }).partial().shape)
				.extend({ expected: careerWorkspaceSchema.omit({ submissionReview: true }).partial() }),
		)
		.output(careerWorkspaceSchema)
		.handler(({ context, input: { applicationId, expected, ...patch } }) =>
			careerService.saveWorkspace(context.user.id, applicationId, patch, expected),
		),
	deleteWorkspaceAnswer: protectedProcedure
		.route({
			method: "DELETE",
			path: "/career/workspace/{applicationId}/answers/{id}",
			tags: ["Career"],
			operationId: "deleteCareerWorkspaceAnswer",
			summary: "Remove one unchanged workspace answer",
			description:
				"Removes only the answer matching the supplied previous value. Other answers, workspace fields and submitted history remain unchanged. Repeating an already completed removal is safe.",
		})
		.input(
			applicationInput.extend({ id: z.string().min(1).max(64), expected: careerWorkspaceSchema.shape.answers.element }),
		)
		.output(careerWorkspaceSchema)
		.handler(({ context, input }) =>
			careerService.deleteWorkspaceAnswer(context.user.id, input.applicationId, input.id, input.expected),
		),
	submitApplication: protectedProcedure
		.route({
			method: "POST",
			path: "/career/workspace/{applicationId}/submit",
			tags: ["Career"],
			operationId: "submitCareerApplication",
			summary: "Mark an application as submitted",
		})
		.input(
			applicationInput.extend({
				answers: careerWorkspaceSchema.shape.answers,
				expectedAnswers: careerWorkspaceSchema.shape.answers,
				expectedDocuments: z
					.object({ resumeId: z.string().nullable(), coverLetterId: z.string().nullable() })
					.optional(),
			}),
		)
		.output(
			z.object({
				stages: savedStagesSchema.describe(
					"The stage this call saved on submission, with its stage-write ID. Empty on accepted retries.",
				),
			}),
		)
		.handler(({ context, input }) =>
			careerService.submitApplication(
				context.user.id,
				input.applicationId,
				input.answers,
				input.expectedAnswers,
				input.expectedDocuments,
			),
		),
	snapshotAnswers: protectedProcedure
		.route({
			method: "POST",
			path: "/career/workspace/{applicationId}/answers",
			tags: ["Career"],
			operationId: "snapshotCareerAnswers",
			summary: "Save the answers sent with an application",
			description:
				"Saves unchanged pre-submission answers as sent. Rejects later workspace edits; use submitCareerApplication to record answers and submission atomically.",
		})
		.input(applicationInput)
		.output(z.void())
		.handler(({ context, input }) => careerService.snapshotAnswers(context.user.id, input.applicationId)),
};
