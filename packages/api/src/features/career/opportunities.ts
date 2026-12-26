import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import { application, careerOpportunity, careerProfile } from "@reactive-resume/db/schema";
import { canonicalOpportunityUrl } from "@reactive-resume/schema/applications/posting-url";
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { generateId } from "@reactive-resume/utils/string";
import { trackedPostingIds } from "../applications/duplicates";
import { applicationTransitionValues, ensureApplicationPipeline } from "../applications/lanes";
import { lockUser } from "../documents/ownership";
import { postingMatcher } from "./matching";

export const pendingRoles = (userId: string) =>
	and(
		eq(careerOpportunity.userId, userId),
		isNull(careerOpportunity.dismissedAt),
		isNull(careerOpportunity.trackedApplicationId),
	);

/** Absent IDs are unavailable. A null entry is a dismissed role. Retried tracks return the original link. */
export function trackOpportunities(userId: string, ids: string[]) {
	return db.transaction(async (tx) => {
		await lockUser(tx, userId);
		const owned = eq(careerOpportunity.userId, userId);
		const rows = await tx
			.select()
			.from(careerOpportunity)
			.where(and(owned, inArray(careerOpportunity.id, ids)))
			.orderBy(careerOpportunity.id)
			.for("update");
		const result = new Map<string, string | null>();
		const pending = new Map<string, typeof careerOpportunity.$inferSelect>();
		for (const row of rows) {
			if (row.trackedApplicationId || row.dismissedAt) result.set(row.id, row.trackedApplicationId);
			else pending.set(row.id, row);
		}
		if (!pending.size) return result;

		const [stored] = await tx
			.select({ data: careerProfile.data })
			.from(careerProfile)
			.where(eq(careerProfile.userId, userId));
		const matcher = postingMatcher(careerProfileDataSchema.parse(stored?.data ?? {}));
		const existing = await trackedPostingIds(tx, userId);
		const pipeline = await ensureApplicationPipeline(tx, userId);
		const inserts: (typeof application.$inferInsert)[] = [];
		const links = new Map<string, string>();
		// Use selection order for duplicates, but a separate timeline entry for each new application.
		for (const id of new Set(ids)) {
			const row = pending.get(id);
			if (!row) continue;
			const url = canonicalOpportunityUrl(row.url);
			let applicationId = url && existing.get(url);
			if (!applicationId) {
				const company = row.company || (url && new URL(row.url).hostname.replace(/^www\./, ""));
				if (!company) continue;
				applicationId = generateId();
				const matches = matcher.matches(row);
				const { values } = await applicationTransitionValues(
					tx,
					userId,
					{ status: "saved" },
					undefined,
					new Date(),
					pipeline,
				);
				inserts.push({
					id: applicationId,
					userId,
					company,
					role: row.role,
					location: row.location || null,
					sourceUrl: row.url,
					jobDescription: row.description || row.snippet,
					...values,
					...(matches.length ? { notes: `Matched: ${matches.join(" · ")}` } : {}),
				});
				if (url) existing.set(url, applicationId);
			}
			links.set(id, applicationId);
			result.set(id, applicationId);
		}
		if (inserts.length) await tx.insert(application).values(inserts);
		if (links.size) {
			const cases = [...links].map(([id, applicationId]) => sql`when ${id} then ${applicationId}`);
			await tx
				.update(careerOpportunity)
				.set({ trackedApplicationId: sql`case ${careerOpportunity.id} ${sql.join(cases, sql` `)} end` })
				.where(and(owned, inArray(careerOpportunity.id, [...links.keys()])));
		}
		return result;
	});
}

export function dismissOpportunities(userId: string, ids: string[]) {
	return db.transaction(async (tx) => {
		await lockUser(tx, userId);
		const dismissed = await tx
			.update(careerOpportunity)
			.set({ dismissedAt: new Date() })
			.where(and(eq(careerOpportunity.userId, userId), inArray(careerOpportunity.id, ids)))
			.returning({ id: careerOpportunity.id });
		return new Set(dismissed.map((row) => row.id));
	});
}
