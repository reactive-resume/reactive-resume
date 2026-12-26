import z from "zod";
import { applicationStatusSchema } from "@reactive-resume/schema/applications/data";
import { paginationShape } from "../pagination";
import { applicationDto } from "./application";
import { acceptedRevisionSchema, expectedRevisionSchema } from "./resume";

const documentTypeSchema = z.enum(["resume", "letter"]).describe("resume, or letter (a saved cover letter).");
const documentRefSchema = z.object({
	type: documentTypeSchema,
	id: z.string().min(1).describe("The ID of the resume or cover letter."),
});

// One request may act on a large loaded page, but the client sends every operation as one batch rather than one call
// per document. Empty Trash doesn't use this list; it is a server-side "all" operation.
const documentBatchSchema = z
	.array(documentRefSchema)
	.min(1)
	.max(5000)
	.describe("The loaded documents the user selected, not every document in Trash.");

const selectionSchema = z.array(documentRefSchema).min(1).max(5000).describe("The loaded documents the user selected.");
const tagsSchema = z.array(z.string().trim().min(1).max(40)).max(20);

const documentSchema = z.object({
	type: documentTypeSchema,
	id: z.string(),
	name: z.string(),
	tags: z.array(z.string()),
	isLocked: z.boolean(),
	isPublic: z.boolean().describe("Whether a resume's public link is on; always false for letters."),
	hasPassword: z
		.boolean()
		.describe(
			"Whether a resume has a password set. Visitors need it while the resume is public (isPublic); always false for letters.",
		),
	slug: z.string().nullable().describe("A resume's public address, /{username}/{slug}; null for letters."),
	trashedAt: z.date().nullable().describe("When the document moved to Trash; null while it's live."),
	archivedAt: z
		.date()
		.nullable()
		.describe("When the document moved to Archive; null unless it's archived. Archive never expires."),
	createdAt: z.date(),
	updatedAt: z.date().describe("When anything about the document last changed, its details included."),
	editedAt: z
		.date()
		.describe(
			"When its content was last edited: a resume's data, or a letter's text, recipient and design. Renames, tags, sharing, locks and Trash don't move it. Library sorting by edited uses it.",
		),
	recipient: z
		.string()
		.nullable()
		.describe(
			"Who a letter is to: its recipient company, else the recipient's name. Null for resumes and blank letters.",
		),
	application: z
		.object({
			id: z.string(),
			company: z.string(),
			role: z.string(),
			status: applicationStatusSchema.describe("The job's pipeline stage; closed groups start collapsed."),
		})
		.nullable()
		.describe("The job application this document was made for, if any."),
});

export type DocumentSummary = z.infer<typeof documentSchema>;

const documentFiltersSchema = z.object({
	trashed: z.boolean().default(false).describe("List Trash instead of the library. Wins over `archived`."),
	archived: z.boolean().default(false).describe("List Archive instead of the library."),
	type: z.enum(["all", "resume", "letter"]).default("all"),
	q: z.string().max(500).default(""),
	tags: z.array(z.string().min(1).max(40)).max(20).default([]),
	public: z.boolean().default(false),
	sort: z
		.enum(["edited", "name", "created", "archived"])
		.default("edited")
		.describe("archived: newest in Archive first, for the Archive view; other documents come last."),
});
export type DocumentFilters = z.infer<typeof documentFiltersSchema>;

export const documentsDto = {
	tagSuggestions: {
		input: z.object({ type: documentTypeSchema }),
		output: z.array(z.string()),
	},
	choices: {
		output: z.array(
			documentSchema
				.pick({ type: true, id: true, name: true, isLocked: true, updatedAt: true, editedAt: true, trashedAt: true })
				.extend({ application: z.object({ id: z.string(), company: z.string() }).nullable() }),
		),
	},
	list: {
		input: documentFiltersSchema.extend(paginationShape).prefault({}),
		output: z.array(documentSchema),
	},
	page: {
		input: documentFiltersSchema
			.extend({
				limit: z.number().int().min(1).max(100).default(100),
				offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
			})
			.prefault({}),
		output: z.object({
			items: z.array(documentSchema),
			total: z.number(),
			counts: z.object({ resume: z.number(), letter: z.number() }),
			tags: z.array(z.string()),
			hasPublic: z.boolean(),
		}),
	},
	counts: {
		input: z.void(),
		output: z.object({
			resume: z.number(),
			letter: z.number(),
			trash: z.number(),
			archive: z.number().describe("Documents in Archive, both kinds."),
		}),
	},
	suggestDuplicateName: { input: documentRefSchema, output: z.string().min(1).max(100) },
	rename: {
		input: documentRefSchema.extend({ name: z.string().trim().min(1).max(100) }),
		output: z.void(),
	},
	setTags: {
		input: documentRefSchema.extend({ tags: tagsSchema }),
		output: z.void(),
	},
	editTags: {
		input: z.object({ documents: selectionSchema, added: tagsSchema, removed: tagsSchema }),
		output: z.object({ updated: z.number().int().nonnegative() }),
	},
	setLocked: {
		input: documentRefSchema.extend({ isLocked: z.boolean() }),
		output: z.void(),
	},
	setLockedMany: {
		input: z.object({ documents: selectionSchema, isLocked: z.boolean() }),
		output: z.object({ documents: z.array(documentRefSchema) }),
	},
	trashMany: {
		input: z.object({ documents: selectionSchema }),
		output: z.object({ documents: z.array(documentRefSchema) }),
	},
	linkApplication: {
		input: documentRefSchema.extend({
			applicationId: z.string().min(1).nullable().describe("The application to link, or null to unlink."),
			expectedUpdatedAt: expectedRevisionSchema.describe(
				"Resumes only. If provided, the link only changes when the resume version still matches this timestamp; otherwise RESUME_VERSION_CONFLICT (409).",
			),
		}),
		// A resume's answer is its new revision, for an open editor to build on; a letter's is null.
		output: acceptedRevisionSchema.nullable(),
	},
	trash: { input: documentRefSchema, output: z.void() },
	archive: {
		input: documentRefSchema,
		output: z.object({
			archived: z
				.boolean()
				.describe("Whether this request archived it; false when it was already archived. Offer Undo only when true."),
		}),
	},
	unarchive: { input: documentRefSchema, output: z.void() },
	archiveMany: {
		input: z.object({ documents: selectionSchema }),
		output: z.object({
			archived: z.number().int().nonnegative(),
			documents: z
				.array(documentRefSchema)
				.describe("The documents this request archived; Undo unarchives only these."),
		}),
	},
	unarchiveMany: {
		input: z.object({ documents: selectionSchema }),
		output: z.object({ unarchived: z.number().int().nonnegative() }),
	},
	restore: { input: documentRefSchema, output: z.void() },
	restoreMany: {
		input: z.object({ documents: documentBatchSchema }),
		output: z.object({ restored: z.number().int().nonnegative() }),
	},
	purge: { input: documentRefSchema, output: z.void() },
	purgeMany: {
		input: z.object({ documents: documentBatchSchema }),
		output: z.object({
			deleted: z.number().int().nonnegative(),
			skipped: z.number().int().nonnegative().describe("Active, already deleted, or another account's documents."),
		}),
	},
	emptyTrash: {
		input: z.object({}).optional(),
		output: z.object({ deleted: z.number().int().nonnegative() }),
	},
	copyForJob: {
		input: z.object({
			resumeId: z.string().min(1).describe("The resume to copy."),
			applicationId: z.string().min(1).optional().describe("The job the copy is for; omit for no job yet."),
			application: applicationDto.create.input
				.pick({ company: true, role: true, location: true, sourceUrl: true, jobDescription: true, postingSource: true })
				.optional()
				.describe("A new job to save with the copy: both are saved together, or neither is. Not with `applicationId`."),
			name: z.string().trim().min(1).max(100).optional().describe("Defaults to “{source} — {company}”."),
			newId: z
				.uuid()
				.optional()
				.describe(
					"A UUID the client chose for the new copy. A retry of the same request with the same ID (after a lost response, say) returns the copy already made, and its job, instead of making another. The ID with any other request, one already used by a resume or application, or one whose copy or job has since been deleted or moved to Trash, or whose new-job copy was unlinked or relinked to another job, is refused with CONFLICT and nothing changes.",
				),
		}),
		output: z.string().describe("The ID of the copy."),
	},
};
