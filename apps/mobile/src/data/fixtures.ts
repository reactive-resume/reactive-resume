import type { Backend, Resource, ResourceInput, ResourceOutput } from "./resources";
import { copyCoverLetterStyle } from "@reactive-resume/resume/cover-letter";
import { applicationProfileDataSchema } from "@reactive-resume/schema/application-profile";
import {
	applicationTimelineEntrySchema,
	type ApplicationTimelineEntry,
} from "@reactive-resume/schema/applications/data";
import { careerProfileDataSchema, EMPTY_WORKSPACE, offerTermsSchema } from "@reactive-resume/schema/career";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { completeBoardSeed } from "./board-fixtures";
import { setNow, setTimeZone, now } from "./clock";
import { extendedSeed, fixtureRead, fixtureWrite, fixturePublicAccess, fixtureUnlock } from "./fixture-operations";
import { resetFixtureStorage } from "./storage";
import texts from "./storyboard-texts.json";

export type Fixture = "storyboard" | "empty-account";
let selected: Fixture | undefined = process.env.EXPO_PUBLIC_STORYBOARD === "1" ? "storyboard" : undefined;
let generation = 0;
let seedVersion = 0;
let busy = 0;
const listeners = new Set<() => void>();
export const isFake = () => selected !== undefined;
export const isBusy = () => busy > 0;
export const fixtureGeneration = () => generation;
export const fixtureSeedVersion = () => seedVersion;
export function subscribeFixture(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
export const storyboardTexts = texts;
export function screenTexts(screen: keyof typeof texts): readonly string[] {
	return texts[screen];
}
type Row = Record<string, unknown>;
let state: ReturnType<typeof makeState>;
function clock() {
	setNow("2026-11-07T08:41:00.000Z");
	setTimeZone("Europe/Berlin");
}
function makeState(fixture: Fixture) {
	const empty = fixture === "empty-account";
	const at = now();
	const yesterday = new Date("2026-11-06T09:41:00+01:00");
	const data = structuredClone(defaultResumeData);
	data.basics = {
		...data.basics,
		name: "Alex Morgan",
		headline: "Senior product designer",
		location: "Lisbon, Portugal",
		email: "alex@morgan.design",
		phone: "+351 912 345 678",
	};
	data.metadata.check = { ignored: [], ...data.metadata.check, hiddenTerms: ["healthcare", "service design"] };
	const b1 = texts["B1-Overview"];
	data.summary.content = `<p>${b1[8]}</p>`;
	data.sections.education.items = [
		{
			id: "porto",
			hidden: false,
			school: "University of Porto",
			educationMode: "",
			degree: "",
			area: "",
			grade: "",
			location: "Porto",
			period: "2017 – 2019",
			website: { url: "", label: "", inlineLink: false },
			description: "",
		},
	];
	data.sections.skills.items = [
		"Product strategy",
		"Interaction design",
		"Prototyping",
		"Design systems",
		"User research",
		"Figma",
		"Accessibility",
		"Visual design",
	].map((name, index) => ({
		id: `skill-${index}`,
		hidden: false,
		icon: "",
		iconColor: "",
		name,
		proficiency: "",
		level: 0,
		keywords: [],
	}));
	data.sections.experience.items = [
		{
			id: "northwind",
			hidden: false,
			company: "Northwind Labs",
			employmentType: "",
			position: "Senior product designer",
			location: "Lisbon",
			period: "Mar 2022 – Present",
			website: { url: "", label: "", inlineLink: false },
			roles: [],
			description: `<ul>${b1
				.slice(13, 16)
				.map((text) => `<li>${text}</li>`)
				.join("")}</ul>`,
		},
		{
			id: "harbour",
			hidden: false,
			company: "Harbour Studio",
			employmentType: "",
			position: "Product designer",
			location: "Porto",
			period: "Jun 2019 – Feb 2022",
			website: { url: "", label: "", inlineLink: false },
			roles: [],
			description: `<ul>${b1
				.slice(19, 21)
				.map((text) => `<li>${text}</li>`)
				.join("")}</ul>`,
		},
	];
	const resumes = ["Product designer", "Product designer — Lumen", "Design lead"].map((name, index) => ({
		id: ["resume-product", "resume-lumen", "resume-lead"][index] ?? "resume-product",
		name,
		slug: `product-designer${index || ""}`,
		tags: ["Design"],
		isLocked: false,
		isPublic: index === 0,
		showDownloadButtons: true,
		hasPassword: false,
		allowWordDownload: false,
		showInSearchEngines: false,
		hideContactDetails: false,
		isPrimary: index === 0,
		applicationId: null,
		createdAt: new Date("2026-10-03T08:00:00Z"),
		updatedAt: index === 0 ? new Date(at.getTime() - 7_200_000) : yesterday,
		data: structuredClone(data),
		aiOperationIds: [],
	}));
	const letters = ["Lumen", "Orbital Health"].map((company, index) => ({
		id: `letter-${index}`,
		name: `Letter for ${company}`,
		recipient: `Hiring team · ${company}, Lisbon`,
		content: texts["L1-Letter"]
			.slice(3, 5)
			.map((text) => `<p>${text}</p>`)
			.join(""),
		greeting: `Dear hiring team at ${company},`,
		signOff: null,
		layout: "structured",
		recipientName: "Hiring team",
		recipientCompany: company,
		letterDate: "2026-11-06",
		sourceResumeId: "resume-lumen",
		sourceApplicationId: index === 0 ? "lumen" : "orbital-health",
		senderLinked: true,
		designLinked: true,
		isLocked: false,
		revision: 1,
		createdAt: yesterday,
		updatedAt: yesterday,
		style: copyCoverLetterStyle(data),
	}));
	const documents: Row[] = [
		...resumes.map((row) => ({
			...row,
			type: "resume",
			editedAt: row.updatedAt,
			recipient: null,
			application: null,
			trashedAt: null,
			archivedAt: null,
			hasPassword: false,
		})),
		...letters.map((row) => ({
			...row,
			type: "letter",
			isPublic: false,
			hasPassword: false,
			slug: null,
			tags: [],
			trashedAt: null,
			archivedAt: null,
			editedAt: row.updatedAt,
			application: null,
		})),
	];
	const applications = [
		["lumen", "Lumen", "interview"],
		["orbital-health", "Orbital Health", "screening"],
		["parcel", "Parcel & Co.", "offer"],
		["fieldnote", "Fieldnote", "applied"],
		["kiln", "Kiln Studio", "applied"],
	].map(([id, company, status]) => ({
		id,
		company,
		role: "Senior product designer",
		status,
		laneId: null,
		closedReason: null,
		resumeId: "resume-lumen",
		coverLetterId: "letter-0",
		sentResumeVersionId: null as string | null,
		sentCoverLetterVersionId: null as string | null,
		sentCheckScore: null,
		location: "Lisbon",
		salary: null,
		requirements: [],
		source: null,
		sourceUrl: null,
		jobDescription: null,
		postingSource: null,
		postingFileUrl: null,
		postingFileName: null,
		matchScore: null,
		aiMetadata: null,
		notes: null,
		resumeFileUrl: null,
		resumeFileName: null,
		coverLetterUrl: null,
		coverLetterName: null,
		followUpAt: null,
		followUpNote: null,
		tags: [],
		contacts: [],
		activity: [] as ApplicationTimelineEntry[],
		appliedAt: new Date(id === "fieldnote" ? "2026-10-28T08:00:00Z" : "2026-11-02T11:00:00Z"),
		createdAt: new Date("2026-10-24T10:00:00Z"),
		updatedAt: yesterday,
		trashedAt: null as Date | null,
	}));
	for (const row of applications) {
		if (row.id === "lumen" || row.id === "orbital-health")
			row.activity.push(
				applicationTimelineEntrySchema.parse({
					id: `${row.id}-interview`,
					type: "interview",
					at: row.id === "lumen" ? "2026-11-10T10:00:00+01:00" : "2026-11-09T15:30:00+01:00",
					kind: row.id === "lumen" ? "technical" : "screening",
					timezone: "Europe/Berlin",
				}),
			);
	}

	if (!empty) {
		if (!resumes[0] || !letters[0] || !applications[0]) throw new Error("Invalid fixture seed.");
		const junior = { ...resumes[0], id: "resume-junior", name: "Junior designer 2021" };
		const brightside = {
			...letters[0],
			id: "letter-brightside",
			name: "Letter for Brightside",
			recipientCompany: "Brightside",
		};
		resumes.push(junior);
		letters.push(brightside);
		documents.push({
			...junior,
			type: "resume",
			editedAt: junior.updatedAt,
			recipient: null,
			application: null,
			trashedAt: new Date("2026-11-03T08:41:00Z"),
			hasPassword: false,
		});
		documents.push({
			...brightside,
			type: "letter",
			isPublic: false,
			hasPassword: false,
			slug: null,
			tags: [],
			trashedAt: new Date("2026-10-12T08:41:00Z"),
			editedAt: brightside.updatedAt,
			application: null,
		});
		applications.push({
			...applications[0],
			id: "brightside",
			company: "Brightside",
			role: "Product designer",
			status: "saved",
			trashedAt: new Date("2026-11-01T08:41:00Z"),
		});
	}
	const facts = [
		"Led the onboarding redesign at Northwind Labs",
		"Activation rose from 41% to 58% after it",
		"Took part in the accessibility audit",
		"Design systems used by six teams",
	].map((text, index) => ({
		id: `fact-${index}`,
		userId: "alex",
		text,
		category: index === 3 ? "skill" : "experience",
		applicationId: null,
		company: null,
		source: { kind: "resume", id: "resume-product", quote: text },
		sourceKey: `fixture-${index}`,
		status: "active",
		revisions: [],
		usedBy: { stories: 0, savedItems: 0 },
		createdAt: yesterday,
		updatedAt: yesterday,
	}));
	const story = texts["C4-Story"];
	const stories = [
		{
			id: "story-onboarding",
			userId: "alex",
			applicationId: null,
			data: {
				applicationId: null,
				title: story[0],
				situation: story[3],
				task: story[5],
				action: story[7],
				result: story[9],
				reflection: "",
				tags: ["Leadership", "Measurable impact", "Research"],
				factIds: ["fact-0", "fact-1"],
			},
			createdAt: yesterday,
			updatedAt: yesterday,
		},
	];
	const result = {
		...extendedSeed(empty),
		resumes: empty ? [] : resumes,
		letters: empty ? [] : letters,
		documents: empty ? [] : documents,
		applications: empty ? [] : applications,
		facts: empty ? [] : facts,
		stories: empty ? [] : stories,
		preferences: careerProfileDataSchema.parse(
			empty
				? {}
				: {
						targetRoles: ["Senior product designer", "design lead"],
						locations: ["Lisbon", "remote in the EU"],
						priorities: "Pay, then remote, then holidays",
						noticeWeeks: 4,
						minBase: { amount: 65000, currency: "EUR", period: "year" },
					},
		),
		profile: empty
			? null
			: {
					data: applicationProfileDataSchema.parse({
						givenName: "Alex",
						familyName: "Morgan",
						email: "alex@morgan.design",
						phone: "+351 912 345 678",
						address: { city: "Lisbon", countryCode: "PT" },
						links: [{ label: "LinkedIn", url: "https://linkedin.com/in/alexmorgan" }],
						requestedSalary: { amount: 65000, currency: "EUR", period: "year" },
					}),
					reviewedAt: at.toISOString(),
					revision: "1",
				},
		workspace: structuredClone(EMPTY_WORKSPACE),
		notifications: [] as Row[],
		schedules: empty
			? []
			: [
					{
						id: "discovery",
						userId: "alex",
						kind: "discovery",
						query: "Senior product designer",
						applicationId: null,
						interviewId: null,
						lead: null,
						locale: "en-US",
						timezone: "Europe/Berlin",
						enabled: true,
						email: false,
						nextRunAt: new Date("2026-11-08T06:00:00Z"),
						lastQueuedAt: null,
						intervalDays: 1,
						aiProviderId: "work-openai",
						lastRun: null,
						createdAt: yesterday,
						updatedAt: yesterday,
					},
				],
		offers: empty
			? []
			: ["Parcel & Co.", "Meridian"].map((company, index) => ({
					id: `offer-${index}`,
					userId: "alex",
					applicationId: index === 0 ? "parcel" : null,
					interviewId: null,
					title: company,
					data: {
						kind: "offer",
						...offerTermsSchema.parse({
							currency: "EUR",
							period: "year",
							base: index === 0 ? 72000 : 68000,
							variable: null,
							variablePercent: index === 0 ? 10 : null,
							equity: index === 0 ? "—" : "0.1% · 4 years",
							location: index === 0 ? "Hybrid" : "Remote",
							leave: index === 0 ? "25 days" : "23 days",
							startDate: index === 0 ? "2026-12-01" : "2027-01-04",
							respondBy: index === 0 ? "2026-11-13T17:00:00+01:00" : "2026-11-20T17:00:00+01:00",
						}),
					},
					evidence: { factIds: [], storyIds: [] },
					jobId: null,
					inputVersion: "fixture",
					aiOperationId: null,
					aiUsage: null,
					application: {
						id: index === 0 ? "parcel" : "meridian",
						company,
						role: "Senior product designer",
						status: "offer",
						closedReason: null,
					},
					outdated: false,
					createdAt: yesterday,
					updatedAt: yesterday,
				})),
		aiProviders: empty
			? []
			: [
					{
						id: "work-openai",
						managed: false,
						label: "Work OpenAI",
						provider: "openai",
						model: "gpt-5-mini",
						fastModel: null,
						capableModel: null,
						baseURL: null,
						enabled: true,
						isDefault: true,
						testStatus: "success",
						testError: null,
						testErrorKind: null,
						apiKeyPreview: "••••4f2a",
						apiKeyFingerprint: "storyboard-key",
						recipientVersion: "0".repeat(64),
						lastTestedAt: yesterday,
						lastUsedAt: yesterday,
						createdAt: yesterday,
						updatedAt: yesterday,
					},
				],
		opportunities: empty
			? []
			: [
					{
						id: "opportunity-kiln",
						userId: "alex",
						url: "https://example.org/kiln",
						role: "Senior product designer",
						company: "Kiln Studio",
						location: "Lisbon",
						snippet: "Hybrid",
						discoverySource: null,
						firstSeenAt: at,
						lastSeenAt: at,
						dismissedAt: null,
						trackedApplicationId: null,
						createdAt: at,
						updatedAt: at,
						matches: ["Lisbon", "Hybrid"],
						keywordOverlap: [],
						unknowns: ["salary"],
					},
				],
		versions: empty
			? []
			: [
					{ id: "version-session", kind: "auto", name: null, createdAt: new Date("2026-11-07T18:02:00+01:00") },
					{ id: "version-ai", kind: "ai", name: null, createdAt: new Date("2026-11-07T09:14:00+01:00") },
					{
						id: "version-sent",
						kind: "named",
						name: "Sent to Lumen",
						createdAt: new Date("2026-11-03T14:20:00+01:00"),
					},
				],
		letterVersions: [] as Row[],
		account: {
			id: "alex",
			name: "Alex Morgan",
			username: "alexmorgan",
			displayUsername: "alexmorgan",
			email: "alex@morgan.design",
			image: null,
			emailVerified: true,
			timezone: "Europe/Berlin",
			locale: "en-US",
		},
	};
	completeBoardSeed(result, empty);
	return result;
}
// Maestro flows only (flow-only storyboard presets): the next `times` fake calls of `name`, a write operation or a
// read resource, fail, so error states can be reached. Seeding clears it.
const failures = new Map<string, { left: number; code: string | undefined }>();
export function failFake(name: string, times = 1, code?: string): void {
	failures.set(name, { left: times, code });
}
function failIfAsked(name: string) {
	const failure = failures.get(name);
	if (!failure?.left) return;
	failure.left--;
	throw Object.assign(new Error("Storyboard failure."), failure.code ? { code: failure.code } : {});
}
export function seed(fixture: Fixture): void {
	failures.clear();
	selected = fixture;
	seedVersion++;
	resetFixtureStorage();
	clock();
	state = makeState(fixture);
	for (const version of state.versions)
		Object.assign(version, {
			resumeId: "resume-product",
			data: structuredClone(state.resumes[0]?.data ?? defaultResumeData),
			aiOperationIds: [],
			aiUsage: null,
		});
	generation++;
	for (const listener of listeners) listener();
}
export function selectRealData(): void {
	selected = undefined;
	seedVersion++;
	setNow();
	setTimeZone();
	generation++;
	for (const listener of listeners) listener();
}
if (selected) seed(selected);
export const fakeBackend: Backend = {
	kind: "fake",
	async read<K extends Resource>(resource: K, input: ResourceInput<K>): Promise<ResourceOutput<K>> {
		busy++;
		await Promise.resolve();
		try {
			failIfAsked(resource);
			state ??= makeState(selected ?? "storyboard");
			const fields = (input ?? {}) as Row;
			let value: unknown;
			const extra = fixtureRead(resource, fields, state);
			if (extra) return structuredClone(extra.value) as ResourceOutput<K>;
			// Archived documents read as not found until they are unarchived, as on the server.
			const archived = (type: "resume" | "letter", id: unknown) =>
				state?.documents.some((row) => row.type === type && row.id === id && row.archivedAt) ?? false;
			if (resource === "resume")
				value = archived("resume", fields.id) ? undefined : state.resumes.find((row) => row.id === fields.id);
			else if (resource === "letter")
				value = archived("letter", fields.id) ? undefined : state.letters.find((row) => row.id === fields.id);
			else if (resource === "applications") value = state.applications.filter((row) => !row.trashedAt);
			else if (resource === "application") value = state.applications.find((row) => row.id === fields.id);
			else if (resource === "publicResume") {
				const row = state.resumes.find((row) => row.slug === fields.slug);
				if (fields.username !== "alex" || !row || archived("resume", row.id)) throw new Error("Resume not found.");
				if (!fixturePublicAccess(row.id))
					throw Object.assign(new Error("Enter the resume password."), { code: "NEED_PASSWORD" });
				value = { ...row, name: "" };
			} else if (resource === "documents")
				value = state.documents.filter(
					(row) =>
						(fields.trashed
							? Boolean(row.trashedAt)
							: !row.trashedAt && Boolean(row.archivedAt) === Boolean(fields.archived)) &&
						(!fields.type || fields.type === "all" || row.type === fields.type) &&
						(!fields.q || String(row.name).toLowerCase().includes(String(fields.q).toLowerCase())),
				);
			else if (resource === "applicationTrash")
				value = {
					items: state.applications
						.filter((row) => row.trashedAt)
						.slice(Number(fields.offset ?? 0), Number(fields.offset ?? 0) + Number(fields.limit ?? 100))
						.map((row) => ({ ...row, expiresAt: new Date("2026-12-31T00:00:00Z") })),
					total: state.applications.filter((row) => row.trashedAt).length,
				};
			else if (resource === "opportunities") value = state.opportunities.filter((row) => !row.dismissedAt);
			else if (resource === "facts")
				value = state.facts.filter(
					(row) => !fields.query || row.text.toLowerCase().includes(String(fields.query).toLowerCase()),
				);
			else value = (state as Record<string, unknown>)[resource];
			if (value === undefined) throw new Error("Fixture resource not found.");
			// Fixture dispatch is the sole untyped boundary; resource hooks preserve the real router contract.
			return structuredClone(value) as ResourceOutput<K>;
		} finally {
			busy--;
		}
	},
	async write(operation, input) {
		failIfAsked(operation);
		if (operation === "resume.update" || operation === "coverLetters.update") return invokeFake(operation, input);
		await Promise.resolve();
		state ??= makeState(selected ?? "storyboard");
		const fields = (input ?? {}) as Row;
		const extra = fixtureWrite(operation, fields, state);
		if (extra) {
			generation++;
			for (const listener of listeners) listener();
			return structuredClone(extra.value);
		}
		if (operation === "applicationProfile.save")
			state.profile = {
				data: applicationProfileDataSchema.parse(fields.data),
				reviewedAt: now().toISOString(),
				revision: String(generation + 1),
			};
		else if (operation === "career.updateProfile" || operation === "career.saveProfile")
			state.preferences = { ...state.preferences, ...fields };
		else if (operation === "applications.update") {
			const index = state.applications.findIndex((row) => row.id === fields.id);
			if (index < 0) throw new Error("Fixture application not found.");
			const current = state.applications[index];
			if (!current) throw new Error("Fixture application not found.");
			state.applications[index] = { ...current, ...fields, updatedAt: now() };
		} else if (operation === "documents.rename" || operation === "documents.setTags") {
			const row = state.documents.find((row) => row.id === fields.id && row.type === fields.type);
			if (!row) throw new Error("Fixture document not found.");
			if (row.archivedAt) throw new Error("This document is archived. Unarchive it first.");
			Object.assign(row, fields);
			const document = (fields.type === "letter" ? state.letters : state.resumes).find((item) => item.id === fields.id);
			if (document) Object.assign(document, fields);
		} else if (operation === "career.saveWorkspace") {
			const workspaces = (state as Record<string, unknown>).workspaces as Record<string, Record<string, unknown>>;
			const { applicationId, ...changes } = fields;
			workspaces[String(applicationId)] = { ...EMPTY_WORKSPACE, ...workspaces[String(applicationId)], ...changes };
		} else if (operation === "career.saveFact" || operation === "career.updateFact") {
			const existing = state.facts.find((row) => row.id === fields.id);
			if (existing) Object.assign(existing, fields, { updatedAt: now() });
			else
				state.facts.push({
					...state.facts[0],
					...fields,
					id: `fact-${generation}`,
					userId: "alex",
					text: String(fields.text ?? ""),
					category: String(fields.category ?? "experience"),
					applicationId: null,
					company: null,
					source: (fields.source ?? { kind: "manual", id: "", quote: "" }) as (typeof state.facts)[number]["source"],
					sourceKey: `fixture-${generation}`,
					status: "active",
					revisions: [],
					usedBy: { stories: 0, savedItems: 0 },
					createdAt: now(),
					updatedAt: now(),
				});
		} else if (operation === "career.saveStory") {
			const existing = state.stories.find((row) => row.id === fields.id);
			if (existing) Object.assign(existing.data, fields);
			else
				state.stories.push({
					id: `story-${generation}`,
					userId: "alex",
					applicationId: null,
					data: {
						applicationId: null,
						title: String(fields.title ?? ""),
						situation: String(fields.situation ?? ""),
						task: String(fields.task ?? ""),
						action: String(fields.action ?? ""),
						result: String(fields.result ?? ""),
						reflection: "",
						tags: [],
						factIds: [],
					},
					createdAt: now(),
					updatedAt: now(),
				});
		} else throw new Error(`Fixture mutation not implemented: ${operation}`);
		generation++;
		for (const listener of listeners) listener();
		if (operation === "applicationProfile.save") return structuredClone(state.profile);
		if (operation === "career.updateProfile" || operation === "career.saveProfile")
			return structuredClone(state.preferences);
		if (operation === "career.saveWorkspace")
			return structuredClone(
				((state as Record<string, unknown>).workspaces as Record<string, unknown>)[String(fields.applicationId)],
			);
		if (operation === "applications.update")
			return structuredClone(state.applications.find((row) => row.id === fields.id));
		if (operation === "career.saveFact" || operation === "career.updateFact")
			return structuredClone(state.facts.find((row) => row.id === fields.id) ?? state.facts.at(-1));
		if (operation === "career.saveStory")
			return structuredClone(state.stories.find((row) => row.id === fields.id) ?? state.stories.at(-1));
	},
};

const readPaths: Record<string, Resource> = {
	"documents.list": "documents",
	"resume.getById": "resume",
	"coverLetters.getById": "letter",
	"applications.list": "applications",
	"applications.getById": "application",
	"career.workspace": "workspace",
	"career.facts": "facts",
	"career.stories": "stories",
	"career.profile": "preferences",
	"career.savedItems": "offers",
	"career.schedules": "schedules",
	"auth.getProfile": "account",
	"applicationProfile.get": "profile",
	"aiProviders.list": "aiProviders",
	"career.notifications": "notifications",
	"resume.getBySlug": "publicResume",
	"resume.listVersions": "versions",
	"coverLetters.listVersions": "letterVersions",
	"applications.listTrash": "applicationTrash",
	"career.opportunities": "opportunities",
};
export async function invokeFake(operation: string, input: unknown): Promise<unknown> {
	const resource = readPaths[operation];
	if (resource) return fakeBackend.read(resource, input as ResourceInput<typeof resource>);
	state ??= makeState(selected ?? "storyboard");
	const fields = input as Row;
	if (operation === "resume.verifyPassword") {
		const row = state.resumes.find((row) => row.slug === fields.slug);
		return fields.username === "alex" && !!row && fixtureUnlock(row.id, String(fields.password));
	}
	if (operation === "career.saveSchedule") {
		const current = state.schedules.find((row) => row.id === fields.id);
		const saved = {
			...(current ?? state.schedules[0]),
			...fields,
			id: String(fields.id ?? `schedule-${generation}`),
			userId: "alex",
			updatedAt: now(),
		};
		if (current) Object.assign(current, saved);
		else state.schedules.push(saved as (typeof state.schedules)[number]);
		generation++;
		for (const listener of listeners) listener();
		return saved;
	}
	if (operation === "applications.addNote") {
		const row = state.applications.find((row) => row.id === fields.id);
		if (!row) throw new Error("Fixture application not found.");
		row.activity.push(
			applicationTimelineEntrySchema.parse({
				type: "note",
				id: `note-${generation}`,
				at: now().toISOString(),
				text: fields.text,
			}),
		);
		generation++;
		for (const listener of listeners) listener();
		return structuredClone(row);
	}

	if (operation === "resume.update") {
		const row = state.resumes.find((row) => row.id === fields.id);
		if (!row) throw new Error("Fixture resume not found.");
		if (row.isLocked) throw new Error("Unlock this document before editing.");
		// As on the server: archived documents take no edits, including a queued one replayed later.
		if (state.documents.some((item) => item.type === "resume" && item.id === row.id && item.archivedAt))
			throw new Error("This document is archived. Unarchive it first.");
		if (
			fields.expectedUpdatedAt &&
			new Date(fields.expectedUpdatedAt as Date | string).getTime() !== row.updatedAt.getTime()
		)
			throw Object.assign(new Error("Resume changed."), { code: "RESUME_VERSION_CONFLICT" });
		Object.assign(row, fields, { updatedAt: new Date(Math.max(now().getTime(), row.updatedAt.getTime() + 1)) });
		const summary = state.documents.find((item) => item.id === row.id);
		if (summary) Object.assign(summary, fields, { updatedAt: row.updatedAt });
		return { updatedAt: row.updatedAt };
	}
	if (operation === "coverLetters.update") {
		const row = state.letters.find((row) => row.id === fields.id);
		if (!row) throw new Error("Fixture letter not found.");
		if (row.isLocked) throw new Error("Unlock this document before editing.");
		// As on the server: archived documents take no edits, including a queued one replayed later.
		if (state.documents.some((item) => item.type === "letter" && item.id === row.id && item.archivedAt))
			throw new Error("This document is archived. Unarchive it first.");
		if (fields.expectedRevision !== undefined && fields.expectedRevision !== row.revision)
			throw Object.assign(new Error("Letter changed."), { code: "CONFLICT" });
		// The API takes the links as resumeId and applicationId (the letter stores them as its sources) and the template
		// beside the style it belongs in.
		const { resumeId, applicationId, template, ...rest } = fields;
		Object.assign(row, rest, { revision: row.revision + 1, updatedAt: now() });
		if (template !== undefined) {
			Object.assign(row, { style: { ...row.style, metadata: { ...row.style.metadata, template } } });
		}
		if (resumeId !== undefined) Object.assign(row, { sourceResumeId: resumeId });
		if (applicationId !== undefined) Object.assign(row, { sourceApplicationId: applicationId });
		return structuredClone(row);
	}
	if (operation === "documents.purgeMany") {
		const refs = fields.documents as Row[];
		let deleted = 0;
		for (const ref of refs) {
			const index = state.documents.findIndex((row) => row.id === ref.id && row.type === ref.type && row.trashedAt);
			if (index >= 0) {
				state.documents.splice(index, 1);
				deleted++;
			}
		}
		generation++;
		for (const listener of listeners) listener();
		return { deleted, skipped: refs.length - deleted };
	}
	if (/^documents\.(un)?archive(Many)?$/.test(operation)) {
		const archive = !operation.startsWith("documents.un");
		const refs = (operation.endsWith("Many") ? fields.documents : [fields]) as Row[];
		const changed: Row[] = [];
		for (const ref of refs) {
			const row = state.documents.find((row) => row.id === ref.id && row.type === ref.type);
			if (!row) {
				if (!operation.endsWith("Many")) throw new Error("Document not found.");
				continue;
			}
			if (row.trashedAt) {
				if (archive && !operation.endsWith("Many")) throw new Error("Restore the document from Trash first.");
				continue;
			}
			if (Boolean(row.archivedAt) === archive) continue;
			row.archivedAt = archive ? now() : null;
			// As on the server, every actual archive or unarchive moves a letter's revision on; no-ops don't.
			if (row.type === "letter") {
				const letter = state.letters.find((item) => item.id === row.id);
				if (letter) letter.revision += 1;
			}
			changed.push({ type: ref.type, id: ref.id });
		}
		generation++;
		for (const listener of listeners) listener();
		if (!operation.endsWith("Many")) return archive ? { archived: changed.length > 0 } : undefined;
		return archive ? { archived: changed.length, documents: changed } : { unarchived: changed.length };
	}
	if (/^(documents|applications)\.(trash|restore|purge|emptyTrash)$/.test(operation)) {
		const [kind, action] = operation.split(".");
		const rows = (kind === "documents" ? state.documents : state.applications) as Row[];
		const targets =
			action === "emptyTrash"
				? rows.filter((row) => row.trashedAt)
				: rows.filter((row) => row.id === fields.id && (kind !== "documents" || row.type === fields.type));
		for (const row of targets) {
			if (row.isLocked) throw new Error("Unlock this document before moving it.");
			if (action === "trash") Object.assign(row, { trashedAt: now(), archivedAt: null });
			else if (action === "restore") row.trashedAt = null;
			else if (row.trashedAt) rows.splice(rows.indexOf(row), 1);
		}
		generation++;
		for (const listener of listeners) listener();
		return;
	}
	const result = await fakeBackend.write(operation, input, "storyboard");
	if (operation === "applications.update") {
		const row = state.applications.find((row) => row.id === fields.id);
		if (row && fields.status === "applied") {
			if (fields.resumeId) row.sentResumeVersionId = `sent-${fields.resumeId}-${generation}`;
			if (fields.coverLetterId) row.sentCoverLetterVersionId = `sent-${fields.coverLetterId}-${generation}`;
		}
		return structuredClone(row);
	}
	return result;
}

export function recordFixtureMessages(
	threadId: string,
	message: unknown,
	text?: string,
	proposals?: unknown[],
	sources: Row[] = [],
) {
	state ??= makeState(selected ?? "storyboard");
	const messages = (state.conversationMessages[threadId] ??= []);
	if (message && typeof message === "object" && "id" in message && !messages.some((row) => row.id === message.id))
		messages.push(structuredClone(message) as Row);
	if (message && typeof message === "object" && "id" in message && "parts" in message && Array.isArray(message.parts)) {
		const responseParts = message.parts;
		const stored = messages.find((row) => row.id === message.id);
		if (stored && Array.isArray(stored.parts))
			stored.parts = stored.parts.map((part: Row) => {
				const response = responseParts.find(
					(candidate: Row) =>
						candidate.toolCallId && candidate.toolCallId === part.toolCallId && candidate.state === "output-available",
				);
				return response ? { ...part, state: "output-available", output: response.output } : part;
			});
	}
	const user = messages.findLast((row) => row.role === "user");
	const id = `reply-${String(user?.id ?? threadId)}`;
	const existing = messages.find((row) => row.id === id);
	if (text !== undefined) {
		const reply = {
			id,
			role: "assistant",
			parts: [
				{ type: "text", text },
				...sources,
				...(proposals
					? [
							{
								type: "tool-propose_edits",
								toolCallId: `edits-${id}`,
								state: "output-available",
								output: { edits: proposals },
							},
						]
					: []),
			],
		};
		if (existing) Object.assign(existing, reply);
		else messages.push(reply);
	}
	generation++;
	for (const listener of listeners) listener();
}
