import { eq, isNull, sql } from "drizzle-orm";
import z from "zod";
import * as schema from "@reactive-resume/db/schema";
import {
	basicsSchema,
	colorDesignSchema,
	pageSchema,
	pictureSchema,
	typographySchema,
} from "@reactive-resume/schema/resume/data";
import { verifiedDomainColumn } from "../custom-domain/service";
import { findResume } from "./slugs";

export type PublicResumeCardInput = { username: string; slug: string };

// Keep this allowlist narrower than a visitor's view. Cards never need contact details,
// section content, notes or the owner's stylesheet, even on a cache hit.
const cardSchema = z.object({
	basics: basicsSchema.pick({ name: true, headline: true }),
	picture: pictureSchema.pick({ hidden: true, url: true }),
	metadata: z.object({
		typography: typographySchema,
		page: pageSchema.pick({ locale: true }),
		design: z.object({ colors: colorDesignSchema.pick({ primary: true }) }),
	}),
});

/**
 * Only public, password-free, live resumes with an unbanned owner get a preview.
 * Check access on every request, including conditional requests. A card fetch is not a visit.
 */
export async function getPublicResumeCardData(input: PublicResumeCardInput) {
	const resume = await findResume(
		{ username: input.username, slug: input.slug },
		{
			// Extract the three subtrees together so a large stored document is decompressed once.
			data: sql`(
				select jsonb_build_object(
					'basics', jsonb_build_object('name', r.basics->'name', 'headline', r.basics->'headline'),
					'picture', r.picture,
					'metadata', jsonb_build_object(
						'typography', r.metadata->'typography', 'page', r.metadata->'page', 'design', r.metadata->'design'
					)
				) from jsonb_to_record(${schema.resume.data}) as r(basics jsonb, picture jsonb, metadata jsonb)
			)`,
			isPrimary: schema.resume.isPrimary,
			customDomain: verifiedDomainColumn(),
			username: schema.user.username,
		},
		eq(schema.resume.isPublic, true),
		isNull(schema.resume.password),
	);
	if (!resume) return null;
	const data = cardSchema.parse(resume.data);
	if (data.picture.hidden) data.picture.url = "";
	return {
		data,
		isPrimary: resume.isPrimary,
		customDomain: resume.isPrimary ? resume.customDomain : null,
		isReleasedUsername: resume.username?.toLowerCase() !== input.username.toLowerCase(),
	};
}
