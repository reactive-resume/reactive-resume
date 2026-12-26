import z from "zod";
import { protectedProcedure } from "../../context";
import { documentsDto } from "../../dto/documents";
import { resumeMutationRateLimit } from "../../middleware/rate-limit";
import { setPaginationHeaders } from "../../pagination";
import { listDocumentChoices, listTagSuggestions } from "./listing";
import { suggestDuplicateName } from "./naming";
import { documentsService } from "./service";

const route = (
	method: "GET" | "POST" | "DELETE",
	path: `/${string}`,
	operationId: string,
	summary: string,
	description: string,
) => ({
	method,
	path,
	tags: ["Documents"],
	operationId,
	summary,
	description: `${description} Requires authentication.`,
});

/** Resumes and saved cover letters as one library: list, rename, tag, lock, link, Archive, Trash and Copy for a job. */
export const documentsRouter = {
	purgeExpired: protectedProcedure
		.route(
			route(
				"DELETE",
				"/documents/trash/expired",
				"purgeExpiredDocuments",
				"Delete expired Trash",
				"Permanently deletes documents in this account that have been in Trash more than 30 days.",
			),
		)
		.input(z.object({}).optional())
		.output(z.void())
		.use(resumeMutationRateLimit)
		.handler(({ context }) => documentsService.purgeExpired(context.user.id)),

	tagSuggestions: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.input(documentsDto.tagSuggestions.input)
		.output(documentsDto.tagSuggestions.output)
		.handler(({ context, input }) => listTagSuggestions(context.user.id, input.type)),

	choices: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.output(documentsDto.choices.output)
		.handler(({ context }) => listDocumentChoices(context.user.id)),

	list: protectedProcedure
		.route(
			route(
				"GET",
				"/documents",
				"listDocuments",
				"List documents",
				"Returns the user's resumes and saved cover letters (or those in Trash or Archive), with server-side type/search/tags/public filtering and edited/name/created ordering. Limit/offset opt into SQL pagination; omit both for the complete legacy array. X-Total-Count reports all filtered matches.",
			),
		)
		.input(documentsDto.list.input)
		.output(documentsDto.list.output)
		.handler(async ({ context, input }) => {
			const { items, total } = await documentsService.list({ ...input, userId: context.user.id });
			setPaginationHeaders(input, total, context.resHeaders);
			return items;
		}),

	page: protectedProcedure
		.route(
			route(
				"GET",
				"/documents/page",
				"listDocumentPage",
				"List a document page",
				"Returns at most 100 documents with filtered totals and tag filters. Counts ignore the type tab. Tags show the first 100 alphabetically; search discovers further tags. Name order uses database case-insensitive ordering; dates use newest first. Type and ID break ties. Offset pages reflect current data; restart after edits.",
			),
		)
		.input(documentsDto.page.input)
		.output(documentsDto.page.output)
		.handler(({ context, input }) => documentsService.page({ ...input, userId: context.user.id })),

	counts: protectedProcedure
		.route(
			route(
				"GET",
				"/documents/counts",
				"countDocuments",
				"Count documents",
				"Counts live resumes and letters, everything in Trash and everything in Archive.",
			),
		)
		.input(z.object({}).optional())
		.output(documentsDto.counts.output)
		.handler(({ context }) => documentsService.counts({ userId: context.user.id })),

	// The web sidebar includes job applications in Trash. The public document counts keep their existing shape.
	navigationCounts: protectedProcedure
		.route({ method: "GET", tags: ["Internal"] })
		.input(z.object({}).optional())
		.output(documentsDto.counts.output.extend({ trashedApplications: z.number() }))
		.handler(({ context }) => documentsService.navigationCounts({ userId: context.user.id })),

	suggestDuplicateName: protectedProcedure
		.route(
			route(
				"GET",
				"/documents/duplicate-name",
				"suggestDuplicateDocumentName",
				"Suggest a duplicate name",
				"Suggests an available numbered name across this account’s documents, including Trash. Reads names only; does not create or reserve a document.",
			),
		)
		.input(documentsDto.suggestDuplicateName.input)
		.output(documentsDto.suggestDuplicateName.output)
		.handler(({ context, input }) => suggestDuplicateName({ ...input, userId: context.user.id })),

	rename: protectedProcedure
		.route(route("POST", "/documents/rename", "renameDocument", "Rename a document", "Renames a resume or letter."))
		.input(documentsDto.rename.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.rename.output)
		.handler(({ context, input }) => documentsService.rename({ ...input, userId: context.user.id })),

	setTags: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/tags",
				"setDocumentTags",
				"Set a document's tags",
				"Replaces a resume's or letter's tags.",
			),
		)
		.input(documentsDto.setTags.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.setTags.output)
		.handler(({ context, input }) => documentsService.setTags({ ...input, userId: context.user.id })),

	editTags: protectedProcedure
		.route({ tags: ["Internal"] })
		.input(documentsDto.editTags.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.editTags.output)
		.handler(({ context, input }) => documentsService.editTags({ ...input, userId: context.user.id })),

	setLocked: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/lock",
				"lockDocument",
				"Lock or unlock a document",
				"Locks a resume or letter against edits and Trash, or unlocks it.",
			),
		)
		.input(documentsDto.setLocked.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.setLocked.output)
		.handler(({ context, input }) => documentsService.setLocked({ ...input, userId: context.user.id })),

	setLockedMany: protectedProcedure
		.route({ tags: ["Internal"] })
		.input(documentsDto.setLockedMany.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.setLockedMany.output)
		.handler(({ context, input }) => documentsService.setLockedMany({ ...input, userId: context.user.id })),

	trashMany: protectedProcedure
		.route({ method: "DELETE", tags: ["Internal"] })
		.input(documentsDto.trashMany.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.trashMany.output)
		.handler(({ context, input }) => documentsService.trashMany({ ...input, userId: context.user.id })),

	linkApplication: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/application",
				"linkDocumentApplication",
				"Link a document to an application",
				"Records the job application a resume or letter was made for, or clears it.",
			),
		)
		.input(documentsDto.linkApplication.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.linkApplication.output)
		.handler(({ context, input }) => documentsService.linkApplication({ ...input, userId: context.user.id })),

	trash: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/trash",
				"trashDocument",
				"Move a document to Trash",
				"Moves a resume or letter to Trash, where it stays for 30 days. A resume in Trash isn't shared. Locked documents can't be moved.",
			),
		)
		.input(documentsDto.trash.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.trash.output)
		.handler(({ context, input }) => documentsService.trash({ ...input, userId: context.user.id })),

	archive: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/archive",
				"archiveDocument",
				"Move a document to Archive",
				"Moves a resume or letter to Archive, where it stays until it is unarchived. An archived document is hidden everywhere but Archive, and a resume in Archive isn't shared. Locked documents can be archived; documents in Trash can't.",
			),
		)
		.input(documentsDto.archive.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.archive.output)
		.handler(({ context, input }) => documentsService.archive({ ...input, userId: context.user.id })),

	unarchive: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/unarchive",
				"unarchiveDocument",
				"Unarchive a document",
				"Brings a document back from Archive to the library. A resume's public link works again if it was public.",
			),
		)
		.input(documentsDto.unarchive.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.unarchive.output)
		.handler(({ context, input }) => documentsService.unarchive({ ...input, userId: context.user.id })),

	archiveMany: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/archive/batch",
				"archiveDocuments",
				"Archive selected documents",
				"Moves the selected loaded documents to Archive. Documents in Trash, already archived, deleted or another account's are skipped.",
			),
		)
		.input(documentsDto.archiveMany.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.archiveMany.output)
		.handler(({ context, input }) => documentsService.archiveMany({ ...input, userId: context.user.id })),

	unarchiveMany: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/unarchive/batch",
				"unarchiveDocuments",
				"Unarchive selected documents",
				"Brings the selected loaded documents back from Archive. Documents no longer archived, deleted or another account's are skipped.",
			),
		)
		.input(documentsDto.unarchiveMany.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.unarchiveMany.output)
		.handler(({ context, input }) => documentsService.unarchiveMany({ ...input, userId: context.user.id })),

	restore: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/restore",
				"restoreDocument",
				"Restore a document",
				"Brings a document back from Trash.",
			),
		)
		.input(documentsDto.restore.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.restore.output)
		.handler(({ context, input }) => documentsService.restore({ ...input, userId: context.user.id })),

	restoreMany: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/restore/batch",
				"restoreDocuments",
				"Restore selected documents",
				"Brings the selected loaded documents back from Trash. Only this account's documents still in Trash are restored; active, already deleted, or another account's documents are skipped.",
			),
		)
		.input(documentsDto.restoreMany.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.restoreMany.output)
		.handler(({ context, input }) => documentsService.restoreMany({ ...input, userId: context.user.id })),

	purge: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/purge",
				"purgeDocument",
				"Delete a document now",
				"Permanently deletes a document that is already in Trash.",
			),
		)
		.input(documentsDto.purge.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.purge.output)
		.handler(({ context, input }) => documentsService.purge({ ...input, userId: context.user.id })),

	purgeMany: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/purge/batch",
				"purgeDocuments",
				"Delete selected documents now",
				"Permanently deletes the selected loaded documents that are still in Trash. Active, already deleted, or another account's documents are skipped.",
			),
		)
		.input(documentsDto.purgeMany.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.purgeMany.output)
		.handler(({ context, input }) => documentsService.purgeMany({ ...input, userId: context.user.id })),

	emptyTrash: protectedProcedure
		.route(
			route(
				"DELETE",
				"/documents/trash",
				"emptyDocumentTrash",
				"Empty Trash",
				"Permanently deletes every document in this account's Trash, not only the documents the client has loaded. Active documents are untouched.",
			),
		)
		.input(documentsDto.emptyTrash.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.emptyTrash.output)
		.handler(({ context }) => documentsService.emptyTrash({ userId: context.user.id })),

	copyForJob: protectedProcedure
		.route(
			route(
				"POST",
				"/documents/copy-for-job",
				"copyResumeForJob",
				"Copy a resume for a job",
				"Duplicates a resume and links the copy to a job application. Saved jobs select the copy; submitted document history is preserved.",
			),
		)
		.input(documentsDto.copyForJob.input)
		.use(resumeMutationRateLimit)
		.output(documentsDto.copyForJob.output)
		.handler(({ context, input }) => documentsService.copyForJob({ ...input, userId: context.user.id })),
};
