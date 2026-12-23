// @vitest-environment happy-dom
import type { RouterInput } from "@/libs/orpc/client";
import type { QueryKey } from "@tanstack/react-query";
import { expect, it } from "vite-plus/test";
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { saveScheduleOptions } from "./schedule-mutations";
import { orpc } from "@/libs/orpc/client";
import { getQueryClient } from "@/libs/query/client";

const keys = {
	schedules: orpc.career.schedules.queryKey({ input: {} }),
	agenda: orpc.applications.agenda.queryKey({ input: { scope: "today" } }),
	current: orpc.career.savedItems.queryKey({ input: { applicationId: "a" } }),
	other: orpc.career.savedItems.queryKey({ input: { applicationId: "b" } }),
	profile: orpc.career.profile.queryKey(),
	search: orpc.webAccess.status.queryKey(),
	providers: orpc.aiProviders.list.queryKey(),
	notifications: orpc.career.notifications.queryKey({ input: {} }),
};

type Save = RouterInput["career"]["saveSchedule"];
async function changed(input: Pick<Save, "kind" | "enabled" | "applicationId">, fails = false, region?: string) {
	const client = getQueryClient();
	for (const queryKey of Object.values<QueryKey>(keys)) client.setQueryData(queryKey, {});
	if (region) client.setQueryData(keys.profile, careerProfileDataSchema.parse({ searchRegions: [region] }));
	const now = new Date();
	const mutation = client.getMutationCache().build(client, {
		...saveScheduleOptions(),
		mutationFn: async () => {
			if (fails) throw new Error("Schedule unavailable");
			return {
				id: "s",
				userId: "u",
				kind: input.kind,
				enabled: input.enabled ?? true,
				query: "",
				nextRunAt: now,
				createdAt: now,
				updatedAt: now,
				timezone: "UTC",
				locale: "en-US",
				applicationId: input.applicationId ?? null,
				email: false,
				interviewId: null,
				lead: null,
				aiProviderId: null,
				lastQueuedAt: null,
				intervalDays: null,
			};
		},
	});
	try {
		const saving = mutation.execute({ ...input, nextRunAt: now, timezone: "UTC" });
		if (fails) await expect(saving).rejects.toThrow("Schedule unavailable");
		else await saving;
		return Object.entries(keys)
			.filter(([, key]) => client.getQueryState(key)?.isInvalidated)
			.map(([name]) => name);
	} finally {
		client.clear();
	}
}

it("a pause touches only schedules, a reminder also changes its job and generated items", async () => {
	expect(await changed({ kind: "discovery", enabled: false })).toEqual(["schedules"]);
	expect(await changed({ kind: "prepare", applicationId: "a" })).toEqual(["schedules"]);
	expect(await changed({ kind: "follow-up", applicationId: "a" })).toEqual(["schedules", "agenda", "current"]);
});

it("an enabled search can set an initial region before validation, even on failure", async () => {
	expect(await changed({ kind: "discovery" }, false, "DE")).toEqual(["schedules"]);
	expect(await changed({ kind: "discovery" }, true)).toEqual(["schedules", "current", "other", "profile", "search"]);
	expect(await changed({ kind: "prepare", applicationId: "a" }, true)).toEqual(["schedules", "providers"]);
});
