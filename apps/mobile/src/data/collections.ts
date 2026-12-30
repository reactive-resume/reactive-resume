import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { lintResumeForAts } from "@reactive-resume/resume/ats";
import { isStepComplete } from "./application-tools";
import { now, timeZone } from "./clock";
import { useConnectivity } from "./connectivity";
import { useLocalValue } from "./local-state";
import { useConversations, useCareerLibrary } from "./platform";
import {
	useAccount,
	useApplications,
	useCareerOffers,
	useDataBackend,
	useDocuments,
	useNotifications,
} from "./provider";
import { assertDataScope } from "./scope";
import { matching, useRecentSearches, type SearchCommand } from "./search";
import { useFirstRun, rankToday, useNotificationCompletion } from "./today";
import { loadTrashSnapshot } from "./trash";
import { useVisibleClock } from "./visible-clock";
import Storage from "@/data/storage";

export function useTrash() {
	const { backend, scope, generation } = useDataBackend();
	const snapshot = useQuery({
		queryKey: [scope, "trash-snapshot", generation],
		queryFn: ({ signal }) => loadTrashSnapshot(backend, signal),
		enabled: !!scope,
	});
	return { snapshot };
}
/** Archived resumes and letters; nothing here expires. */
export const useArchive = () => useDocuments({ archived: true });
export function useSearch(query: string, commands: readonly SearchCommand[] = []) {
	const documents = useDocuments(query ? { q: query.slice(0, 500) } : undefined);
	const applications = useApplications();
	const conversations = useConversations();
	const notes = useCareerLibrary();
	const recent = useRecentSearches();
	const conversationResults = useMemo(
		() => matching(query, conversations.data ?? [], (row) => `${row.title} ${row.firstMessage ?? ""}`),
		[query, conversations.data],
	);
	const noteResults = useMemo(
		() =>
			matching(
				query,
				notes.data ?? [],
				(row) => `${row.title} ${row.application?.company ?? ""} ${row.application?.role ?? ""}`,
			),
		[query, notes.data],
	);
	const applicationNotes = useMemo(
		() =>
			matching(
				query,
				applications.data ?? [],
				(row) =>
					`${row.notes ?? ""} ${row.activity
						.filter((entry) => entry.type === "note")
						.map((entry) => entry.text)
						.join(" ")}`,
			),
		[query, applications.data],
	);
	const applicationResults = useMemo(() => {
		if (!query) return applications.data;
		const term = query.toLocaleLowerCase();
		return applications.data?.filter((row) => `${row.company} ${row.role}`.toLocaleLowerCase().includes(term));
	}, [query, applications.data]);
	return {
		conversations: { ...conversations, data: conversationResults },
		notes: { ...notes, data: noteResults },
		applicationNotes,
		commands: matching(query, commands, (command) => command.label),
		recent,
		documents,
		applications: { ...applications, data: applicationResults },
	};
}
export function useToday() {
	const applications = useApplications();
	const notifications = useNotifications();
	const offers = useCareerOffers();
	const { backend, scope, generation } = useDataBackend();
	const opportunities = useQuery({
		queryKey: [scope, "opportunities", generation],
		queryFn: ({ signal }) => backend.read("opportunities", {}, signal),
		enabled: !!scope,
	});
	const connectivity = useConnectivity();
	const firstRun = useFirstRun();
	const completion = useNotificationCompletion();
	const { value: revision } = useLocalValue("step-revision", 0);
	const { now: at, zone } = useVisibleClock();
	// Ranking reads one completion flag per application from SQLite. Unrelated UI updates (a
	// notification, connection status, first-run state) shouldn't repeat those reads.
	const ranked = useMemo(
		() =>
			rankToday(
				applications.data ?? [],
				offers.data ?? [],
				at,
				zone,
				(applicationId, kind) => !!scope && isStepComplete({ applicationId, kind }, scope),
			),
		// eslint-disable-next-line react-hooks/exhaustive-deps -- revision invalidates the SQLite completion reads above.
		[applications.data, offers.data, zone, scope, revision, at],
	);
	const model = {
		...ranked,
		newRoles: opportunities.data ?? [],
		notifications: (notifications.data ?? []).filter(
			(notice) => completion.data?.[notice.id] === "undone" || (!notice.readAt && !completion.data?.[notice.id]),
		),
	};
	return {
		applications,
		notifications,
		offers,
		opportunities,
		now: at,
		timeZone: zone,
		model,
		connectivity,
		firstRun: {
			...firstRun,
			data:
				firstRun.data === undefined || !applications.data || !notifications.data
					? undefined
					: firstRun.data && applications.data.length === 0 && notifications.data.length === 0,
		},
		completion,
	};
}
// Check and the dock badge use the same immutable draft. Don't lint twice or retain a draft
// after it leaves the editor and undo history. Date checks can change across days.
const reports = new WeakMap<ResumeData, { day: string; report: ReturnType<typeof lintResumeForAts> }>();
export function useATSCheck(data: ResumeData | undefined) {
	return useMemo(() => {
		if (!data) return;
		const date = now();
		const day = date.toDateString();
		const existing = reports.get(data);
		if (existing?.day === day) return existing.report;
		const report = lintResumeForAts(data, { now: date });
		reports.set(data, { day, report });
		return report;
	}, [data]);
}
export type Settings = {
	theme: "system" | "light" | "dark";
	haptics: boolean;
	notificationCategories: Record<string, boolean>;
	lastTimeZone: string;
	automaticTimeZone: boolean;
	homeTimeZone: string;
	lastNotifiedTimeZone: string | null;
	applicationView: "list" | "board" | "calendar";
	showApplicationSalary: boolean;
	showApplicationLocation: boolean;
};
const defaults = (zone = timeZone()): Settings => ({
	theme: "system",
	haptics: true,
	notificationCategories: {},
	lastTimeZone: zone,
	automaticTimeZone: true,
	homeTimeZone: zone,
	lastNotifiedTimeZone: null,
	applicationView: "list",
	showApplicationSalary: false,
	showApplicationLocation: false,
});
export function useSettings() {
	const { scope } = useDataBackend();
	const query = useQuery({
		queryKey: [scope, "settings"],
		enabled: !!scope,
		queryFn: () => {
			const key = `settings:${scope}`;
			const raw = Storage.getItemSync(key);
			const saved = JSON.parse(raw ?? "{}") as Partial<Settings>;
			const zone = saved.homeTimeZone ?? saved.lastTimeZone ?? timeZone();
			const value = { ...defaults(zone), ...saved, homeTimeZone: zone };
			// Persist the initial home zone and migrate older settings, but ordinary reads should stay reads.
			const serialized = JSON.stringify(value);
			if (raw !== serialized) Storage.setItemSync(key, serialized);
			return value;
		},
	});
	return {
		...query,
		async save(changes: Partial<Settings>) {
			if (!scope) throw new Error("Sign in again.");
			assertDataScope(scope);
			const next = {
				...defaults(),
				...query.data,
				...JSON.parse(Storage.getItemSync(`settings:${scope}`) ?? "{}"),
				...changes,
			};
			Storage.setItemSync(`settings:${scope}`, JSON.stringify(next));
			await query.refetch();
		},
	};
}

/** The saved account day follows the person when travelling. Offline, prefer the last home setting. */
export function useApplicationTimeZone() {
	const account = useAccount();
	const settings = useSettings();
	return account.data?.timezone ?? settings.data?.homeTimeZone ?? timeZone();
}

/** File checker is separate from builder lint; the server reads the PDF without storing it. */
export function usePDFATSCheck() {
	return useMutation({
		mutationFn: async ({
			uri,
			name,
			posting = "",
			signal,
		}: {
			uri: string;
			name: string;
			posting?: string;
			signal: AbortSignal;
		}) => {
			const { isFake } = await import("./fixtures");
			const { checkPdfFile, runAtsCheck } = await import("./ats-check");
			if (isFake()) {
				// The storyboard server's report, after the same checks the phone makes before any upload.
				checkPdfFile(uri);
				const { storyboardPdfCheck } = await import("./ats-fixture");
				return storyboardPdfCheck(name, posting);
			}
			return runAtsCheck(uri, name, posting, signal);
		},
	});
}
