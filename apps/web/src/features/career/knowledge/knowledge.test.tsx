import type { CareerProfileData } from "@reactive-resume/schema/career";
// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useRemoving } from "../removing";

const api = vi.hoisted(() => ({
	data: {} as Record<string, unknown>,
	fail: new Set<string>(),
	read: vi.fn(),
	saveProfile: vi.fn(),
	createOffer: vi.fn(),
	saveStory: vi.fn(),
	saveFact: vi.fn(),
	updateFactUsage: vi.fn(),
	correctFact: vi.fn(),
	proposeResumeFacts: vi.fn(),
	saveResumeFacts: vi.fn(),
	userId: "knowledge-test-user",
	navigate: vi.fn(),
	moveWithUndo: vi.fn(),
}));
vi.mock("@/libs/orpc/client", () => {
	const endpoint = (name: string) => ({
		key: () => [name],
		mutationKey: () => [name],
		queryKey: () => [name],
		queryOptions: () => ({
			queryKey: [name],
			queryFn: async () => {
				api.read(name);
				if (api.fail.has(name)) throw new Error("Offline");
				return (
					api.data[name] ??
					(name === "coachFacts" ? api.data.facts : undefined) ??
					(name === "storyReferences" ? api.data.stories : undefined) ??
					(name === "providers" || name === "documents" ? [] : undefined)
				);
			},
			retry: false,
		}),
		mutationOptions: (options: object = {}) => ({
			...options,
			mutationFn:
				name === "updateFactUsage"
					? api.updateFactUsage
					: name === "createOffer"
						? api.createOffer
						: name === "saveStory"
							? api.saveStory
							: name === "correctFact"
								? api.correctFact
								: name === "saveFact"
									? api.saveFact
									: api.saveProfile,
		}),
	});
	return {
		orpc: {
			applications: { addNote: endpoint("addNote") },
			agent: { threads: endpoint("threads") },
			ai: { usage: endpoint("usage") },
			aiProviders: { list: endpoint("providers") },
			documents: { choices: endpoint("documents") },
			career: {
				factList: endpoint("facts"),
				answers: { key: () => ["answers"], list: endpoint("answers") },
				...Object.fromEntries(
					[
						"facts",
						"coachFacts",
						"generate",
						"fitEvidence",
						"knowledgeSummary",
						"pendingOpportunities",
						"forgottenFacts",
						"stories",
						"storyReferences",
						"profile",
						"savedItems",
						"saveStory",
						"updateProfile",
						"saveFact",
						"suggestTargetRoles",
						"updateFact",
						"updateFactUsage",
						"correctFact",
						"createOffer",
						"updateOffer",
					].map((name) => [name, endpoint(name)]),
				),
			},
		},
		client: {
			career: {
				updateProfile: api.saveProfile,
				proposeResumeFacts: api.proposeResumeFacts,
				saveResumeFacts: api.saveResumeFacts,
			},
		},
	};
});
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useNavigate: () => api.navigate,
	createLink: (component: unknown) => component,
	useRouter: () => ({ state: { location: { pathname: "/test" } } }),
	useSearch: () => ({}),
	useRouteContext: () => ({ session: { user: { id: api.userId } } }),
	Link: ({ children }: { children: ReactNode }) => <a href="#test-link">{children}</a>,
}));
vi.mock("../shared", () => ({
	GenerateNotice: () => null,
	useNow: () => new Date("2026-10-08T12:00:00Z"),
	useCareerTime: () => ({
		locale: "en-US",
		timeZone: "Europe/Berlin",
		format: () => "Oct 8",
		date: () => "Oct 8",
		when: () => "Oct 8",
		relative: () => "today",
	}),
	CollapseRow: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	Swap: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	Eyebrow: ({ children }: { children: ReactNode }) => <p>{children}</p>,
	FilterChip: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
		<button onClick={onClick}>{children}</button>
	),
	flash: () => {},
	withUndo: () => {},
}));
vi.mock("@/features/applications/queries", () => {
	const applicationsListQueryOptions = () => ({
		queryKey: ["applications"],
		queryFn: async () => {
			await api.read("applications");
			if (api.fail.has("applications")) throw new Error("Offline");
			return api.data.applications ?? [];
		},
		retry: false,
	});
	return {
		applicationsListQueryOptions,
		useApplicationChoices: () => useQuery(applicationsListQueryOptions()),
		useApplicationAgenda: () => useQuery({ ...applicationsListQueryOptions(), select: (items) => ({ items }) }),
		applicationsListQueryKey: () => ["applications"],
		savedOffersQueryOptions: () => ({
			queryKey: ["savedItems"],
			queryFn: async () => api.data.savedItems ?? [],
			retry: false,
		}),
	};
});
vi.mock("@/features/applications/use-application-actions", () => ({
	useMoveWithUndo: () => api.moveWithUndo,
	useInvalidateApplications: () => vi.fn(),
}));
vi.mock("@/features/applications/use-application-lanes", async () => {
	const { createDefaultApplicationLanes } = await import("@reactive-resume/schema/applications/lanes");
	return { useApplicationLanes: () => ({ lanes: createDefaultApplicationLanes(), mode: "lanes" }) };
});
vi.mock("@reactive-resume/ui/components/toast", () => ({ toast: { add: vi.fn() } }));

import { isolate } from "@reactive-resume/utils/string";
import { OfferEntry } from "../offer-entry";
import { OffersPage } from "../offers";
import { FactsPage } from "./facts";
import { PreferencesPage } from "./preferences";
import { ResumeFacts } from "./resume-facts";
import { StoriesPage } from "./stories";
import { setAccountScope } from "@/libs/auth/account-scope";

const profile = (): CareerProfileData => ({
	targetRoles: [],
	locations: [],
	priorities: "",
	minBase: { amount: 95000, currency: "EUR", period: "year" },
	maxOfficeDays: 2,
	noticeWeeks: 8,
	memoryMode: "auto",
});
const clients: QueryClient[] = [];
const mount = (children: ReactNode) => {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	clients.push(client);
	return render(
		<QueryClientProvider client={client}>
			<I18nProvider i18n={i18n}>{children}</I18nProvider>
		</QueryClientProvider>,
	);
};
beforeEach(() => {
	vi.clearAllMocks();
	api.fail.clear();
	api.userId = "knowledge-test-user";
	api.data = {
		facts: [],
		forgottenFacts: [],
		stories: [],
		profile: profile(),
		savedItems: [],
		knowledgeSummary: { factCount: 0, storyCount: 0 },
	};
	api.saveProfile.mockResolvedValue(profile());
	sessionStorage.clear();
	localStorage.clear();
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
});
afterEach(() => {
	cleanup();
	clients.splice(0).forEach((client) => client.clear());
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

// Preferences' minimum salary prefills EUR; opening the ~170-option list to pick it again only costs time.
const currencyPrefilled = () =>
	waitFor(() => expect(screen.getByRole("combobox", { name: "Currency" }).textContent).toContain("EUR"));

async function chooseCurrency(code: string) {
	fireEvent.click(screen.getByRole("combobox", { name: "Currency" }));
	const input = await screen.findByPlaceholderText("Search…");
	fireEvent.change(input, { target: { value: code } });
	fireEvent.click(await screen.findByRole("option", { name: new RegExp(`^${code}(?: |$)`) }));
}

it("keeps the complete correction after a failed save and retries its reviewed type/scope atomically", async () => {
	const fact = {
		id: "correct-me",
		text: "Fictional original",
		category: "experience",
		applicationId: null,
		company: null,
		status: "active",
		source: { kind: "manual", quote: "Fictional original" },
		revisions: [],
		createdAt: new Date(),
		usedBy: { stories: 0, savedItems: 0 },
	};
	api.data.facts = [fact];
	api.data.applications = [{ id: "cedar", company: "Fictional Cedar", role: "Engineer" }];
	api.correctFact
		.mockRejectedValueOnce(new Error("Older server has no correction route"))
		.mockResolvedValueOnce(undefined);
	mount(<FactsPage highlight={undefined} />);
	fireEvent.click(await screen.findByRole("button", { name: "Correct" }));
	const dialog = within(await screen.findByRole("dialog", { name: "Correct this fact" }));
	fireEvent.change(dialog.getByLabelText("Fact"), { target: { value: "Fictional private correction" } });
	fireEvent.change(dialog.getByLabelText("Type"), { target: { value: "skill" } });
	await waitFor(() => expect(dialog.getByLabelText("Used for")).not.toBeDisabled());
	fireEvent.change(dialog.getByLabelText("Used for"), { target: { value: "cedar" } });
	fireEvent.click(dialog.getByRole("button", { name: "Save correction" }));
	await waitFor(() => expect(api.correctFact).toHaveBeenCalledTimes(1));
	await waitFor(() => expect(dialog.getByRole("button", { name: "Save correction" })).not.toBeDisabled());
	expect(dialog.getByLabelText("Fact")).toHaveValue("Fictional private correction");
	expect(dialog.getByLabelText("Used for")).toHaveValue("cedar");
	fireEvent.click(dialog.getByRole("button", { name: "Save correction" }));
	await waitFor(() => expect(screen.queryByRole("dialog", { name: "Correct this fact" })).not.toBeInTheDocument());
	expect(api.correctFact.mock.calls.map(([input]) => input)).toEqual(
		Array.from({ length: 2 }, () => ({
			id: fact.id,
			before: { text: fact.text, category: fact.category, applicationId: null },
			text: "Fictional private correction",
			category: "skill",
			applicationId: "cedar",
		})),
	);
});

it("discards cancelled and old-account resume reviews without saving or exposing late excerpts", async () => {
	setAccountScope(api.userId);
	api.data.documents = [{ id: "resume", type: "resume", name: "Private resume" }];
	const review = {
		id: "resume",
		name: "Private resume",
		updatedAt: new Date(),
		omitted: 0,
		proposals: [{ text: "Private career excerpt", quote: "Private career excerpt", category: "experience" }],
	};
	let finish: ((value: typeof review) => void) | undefined;
	api.proposeResumeFacts.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	const view = mount(<ResumeFacts />);
	// Choosing a resume reads it at once: the review has no separate button.
	fireEvent.click(screen.getByRole("button", { name: "Pull from my resume" }));
	await waitFor(() => expect(screen.getByRole("combobox", { name: "Resume" })).toBeEnabled());
	fireEvent.change(screen.getByRole("combobox", { name: "Resume" }), { target: { value: "resume" } });
	await waitFor(() => expect(api.proposeResumeFacts).toHaveBeenCalledTimes(1));
	fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
	fireEvent.click(screen.getByRole("button", { name: "Pull from my resume" }));
	await act(async () => {
		finish?.(review);
	});
	expect(screen.queryByDisplayValue("Private career excerpt")).toBeNull();
	api.proposeResumeFacts.mockResolvedValue(review);
	await waitFor(() => expect(screen.getByRole("combobox", { name: "Resume" })).toBeEnabled());
	fireEvent.change(screen.getByRole("combobox", { name: "Resume" }), { target: { value: "resume" } });
	await screen.findByDisplayValue("Private career excerpt");
	api.userId = "another-account";
	setAccountScope(api.userId);
	const queryClient = clients[0];
	if (!queryClient) throw new Error("Missing query client");
	view.rerender(
		<QueryClientProvider client={queryClient}>
			<I18nProvider i18n={i18n}>
				<ResumeFacts />
			</I18nProvider>
		</QueryClientProvider>,
	);
	expect(screen.queryByDisplayValue("Private career excerpt")).toBeNull();
	expect(screen.getByRole("combobox", { name: "Resume" })).toHaveValue("");
	expect(api.saveResumeFacts).not.toHaveBeenCalled();
});

it("approves only an individually selected forgotten resume fact", async () => {
	setAccountScope(api.userId);
	api.data.documents = [{ id: "resume", type: "resume", name: "Fictional resume" }];
	const forgotten = { text: "Old excerpt", quote: "Old excerpt", category: "experience" };
	api.proposeResumeFacts.mockResolvedValue({
		id: "resume",
		name: "Fictional resume",
		updatedAt: new Date(),
		omitted: 0,
		proposals: [
			{ ...forgotten, forgottenFactId: "previous-fact" },
			{ text: "New excerpt", quote: "New excerpt", category: "skill" },
		],
	});
	api.saveResumeFacts.mockResolvedValue({ saved: 2, skipped: 0 });
	mount(<ResumeFacts />);
	fireEvent.click(screen.getByRole("button", { name: "Pull from my resume" }));
	await waitFor(() => expect(screen.getByRole("combobox", { name: "Resume" })).toBeEnabled());
	fireEvent.change(screen.getByRole("combobox", { name: "Resume" }), { target: { value: "resume" } });
	const restore = await screen.findByRole("checkbox", { name: "Re-add this forgotten fact: Old excerpt" });
	expect(restore).toHaveAttribute("aria-checked", "false");
	fireEvent.click(screen.getByRole("button", { name: "Deselect new facts" }));
	fireEvent.click(screen.getByRole("button", { name: "Select new facts" }));
	expect(restore).toHaveAttribute("aria-checked", "false");
	fireEvent.click(restore);
	fireEvent.click(screen.getByRole("button", { name: "Save 2 facts" }));
	await waitFor(() =>
		expect(api.saveResumeFacts).toHaveBeenCalledWith(
			expect.objectContaining({
				proposals: [forgotten, { text: "New excerpt", quote: "New excerpt", category: "skill" }],
				restoreForgottenFactIds: ["previous-fact"],
			}),
			expect.anything(),
		),
	);
});

it("retries failed application refreshes even when an empty result remains cached", async () => {
	api.data.applications = [];
	mount(<OfferEntry />);
	await screen.findByRole("link", { name: "Add an application first" });
	const client = clients[0];
	if (!client) throw new Error("Missing mounted query client");
	api.fail.add("applications");
	await act(() => client.invalidateQueries({ queryKey: ["applications"] }));
	expect(await screen.findByRole("button", { name: "Try again" })).toBeDefined();
	expect(screen.queryByRole("link", { name: "Add an application first" })).toBeNull();
	api.fail.delete("applications");
	api.data.applications = [{ id: "job-a", company: "Acme", role: "Engineer" }];
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	expect(await screen.findByRole("button", { name: "Add offer" })).toBeDefined();
});

it("follows saved preference pay periods until the offer period is explicitly chosen", async () => {
	api.data.profile = { ...profile(), minBase: { amount: 8000, currency: "EUR", period: "month" } };
	mount(<OfferEntry application={{ id: "job-a", company: "Acme", role: "Engineer" }} />);
	fireEvent.click(screen.getByRole("button", { name: "Add offer" }));
	const period = screen.getByLabelText("Pay period") as HTMLSelectElement;
	await waitFor(() => expect(period.value).toBe("month"));
	await act(() => {
		clients.at(-1)?.setQueryData(["profile"], {
			...profile(),
			minBase: { amount: 100, currency: "EUR", period: "hour" },
		});
	});
	await waitFor(() => expect(period.value).toBe("hour"));
	fireEvent.change(period, { target: { value: "year" } });
	await act(async () => {
		clients.at(-1)?.setQueryData(["profile"], {
			...profile(),
			minBase: { amount: 8000, currency: "EUR", period: "month" },
		});
		// Query observers hear about new data on a later macrotask; let it arrive before checking it was ignored.
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	expect(period.value).toBe("year");
});

it("prefills currency when an offer arrives after an initially empty saved-offers result", async () => {
	mount(<OfferEntry application={{ id: "job-a", company: "Acme", role: "Engineer" }} />);
	fireEvent.click(screen.getByRole("button", { name: "Add offer" }));
	const client = clients[0];
	if (!client) throw new Error("Missing mounted query client");
	await waitFor(() => expect(client.getQueryState(["savedItems"])?.status).toBe("success"));
	const currency = screen.getByRole("combobox", { name: "Currency" });
	// Before any saved offer, the currency of the minimum salary in Preferences.
	expect(currency.textContent).toContain("EUR");
	await act(() => {
		client.setQueryData(
			["savedItems"],
			[{ id: "late", createdAt: new Date("2026-11-01"), data: { kind: "offer", currency: "GBP" } }],
		);
	});
	await waitFor(() => expect(currency.textContent).toContain("GBP"));
	await chooseCurrency("EUR");
	await act(async () => {
		client.setQueryData(
			["savedItems"],
			[{ id: "later", createdAt: new Date("2026-11-02"), data: { kind: "offer", currency: "USD" } }],
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	expect(currency.textContent).toContain("EUR");
});

it("keeps an unfinished story after navigating away and remounting, until Cancel explicitly discards it", async () => {
	let view = mount(<StoriesPage storyId={undefined} edit />);
	const title = await screen.findByRole("textbox", { name: "Title" });
	fireEvent.change(title, { target: { value: "My unfinished customer story" } });
	fireEvent.change(screen.getByRole("textbox", { name: "Situation" }), {
		target: { value: "Customers were blocked." },
	});
	view.unmount();
	view = mount(<StoriesPage storyId={undefined} edit />);
	expect(((await screen.findByRole("textbox", { name: "Title" })) as HTMLTextAreaElement).value).toBe(
		"My unfinished customer story",
	);
	expect((screen.getByRole("textbox", { name: "Situation" }) as HTMLTextAreaElement).value).toBe(
		"Customers were blocked.",
	);
	fireEvent.click(screen.getByRole("button", { name: /^Cancel$/ }));
	view.unmount();
	mount(<StoriesPage storyId={undefined} edit />);
	expect(((await screen.findByRole("textbox", { name: "Title" })) as HTMLTextAreaElement).value).toBe("");
});

it("names a missing story part, focuses it, and preserves the draft", async () => {
	const draft = { situation: "Customers were blocked.", task: " ", action: "I repaired setup." };
	const missing = ["Task"] as const;
	api.saveStory.mockImplementation(async (data) => ({ id: "saved-story", data, updatedAt: new Date() }));
	mount(<StoriesPage storyId={undefined} edit />);
	const title = await screen.findByRole("textbox", { name: "Title" });
	fireEvent.change(title, { target: { value: "Customer setup" } });
	for (const [key, value] of Object.entries(draft)) {
		const label = key.charAt(0).toUpperCase() + key.slice(1);
		const field = screen.getByRole("textbox", { name: label });
		expect(field.getAttribute("aria-required")).toBe("true");
		fireEvent.change(field, { target: { value } });
	}
	fireEvent.change(screen.getByRole("textbox", { name: "Reflection (optional)" }), {
		target: { value: "Check setup sooner next time." },
	});
	fireEvent.click(screen.getByRole("button", { name: "Save story" }));
	expect(api.saveStory).not.toHaveBeenCalled();
	expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual(
		missing.map((label) => `Complete ${label} before saving.`),
	);
	await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: missing[0] })));
	for (const label of missing) {
		const field = screen.getByRole("textbox", { name: label });
		expect(field.getAttribute("aria-invalid")).toBe("true");
		expect(document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
			`Complete ${label} before saving.`,
		);
	}
	expect((title as HTMLTextAreaElement).value).toBe("Customer setup");
	expect((screen.getByRole("textbox", { name: "Reflection (optional)" }) as HTMLTextAreaElement).value).toBe(
		"Check setup sooner next time.",
	);
	for (const label of missing) {
		fireEvent.change(screen.getByRole("textbox", { name: label }), {
			target: { value: `${label} detail` },
		});
	}
	fireEvent.change(screen.getByRole("textbox", { name: "Reflection (optional)" }), { target: { value: "" } });
	fireEvent.click(screen.getByRole("button", { name: "Save story" }));
	await waitFor(() =>
		expect(api.saveStory).toHaveBeenCalledWith(
			expect.objectContaining({ result: "", reflection: "" }),
			expect.anything(),
		),
	);
	expect(screen.queryByRole("alert")).toBeNull();
});

it("focuses a missing story title before missing parts and associates its error", async () => {
	mount(<StoriesPage storyId={undefined} edit />);
	const title = await screen.findByRole("textbox", { name: "Title" });
	fireEvent.click(screen.getByRole("button", { name: "Save story" }));
	await waitFor(() => expect(document.activeElement).toBe(title));
	expect(document.getElementById(title.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
		"Give the story a title before you can save.",
	);
	expect(api.saveStory).not.toHaveBeenCalled();
});

it("does not show another story for a missing explicit story ID", async () => {
	api.data.stories = [
		{
			id: "existing",
			updatedAt: new Date(),
			data: {
				title: "Unrelated story",
				situation: "S",
				task: "T",
				action: "A",
				result: "",
				reflection: "",
				tags: [],
				factIds: [],
			},
		},
	];
	mount(<StoriesPage storyId="deleted" edit={false} />);
	await screen.findByRole("heading", { name: "Story not found" });
	expect(screen.queryByRole("button", { name: /^Edit$/ })).toBeNull();
});

it.each([
	["facts", () => <FactsPage highlight={undefined} />],
	["coachFacts", () => <StoriesPage storyId={undefined} edit={false} />],
	["stories", () => <StoriesPage storyId={undefined} edit={false} />],
	["profile", () => <PreferencesPage />],
	["savedItems", () => <OffersPage a={undefined} b={undefined} />],
] as const)("shows a recoverable error for failed %s, then loads after retry", async (key, page) => {
	api.fail.add(key);
	mount(page());
	await screen.findByRole("alert");
	expect(screen.queryByText("No offers to compare yet")).toBeNull();
	api.fail.delete(key);
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
	expect(api.read.mock.calls.filter(([name]) => name === key).length).toBeGreaterThan(1);
});

it("checks only the most recent correction for the Stories warning, even after a later status change", async () => {
	api.data.coachFacts = [
		{
			id: "a",
			status: "active",
			text: "First example",
			applicationId: null,
			correction: { at: "2026-01-01", updatedAt: new Date("2026-01-15") },
		},
		{
			id: "b",
			status: "active",
			text: "Second example",
			applicationId: null,
			correction: { at: "2026-01-10", updatedAt: new Date("2026-01-15") },
		},
	];
	api.data.stories = ["a", "b"].map((id) => ({
		id,
		updatedAt: new Date("2026-01-05"),
		data: {
			title: "Story " + id,
			situation: "S",
			task: "T",
			action: "A",
			result: "",
			reflection: "",
			tags: [],
			factIds: [id],
		},
	}));
	mount(<StoriesPage storyId="a" edit={false} />);
	expect(await screen.findByText("First example")).toBeTruthy();
	expect(screen.getAllByText("A fact changed. Review this story.")).toHaveLength(1);
	expect(api.read).not.toHaveBeenCalledWith("facts");
	expect(api.read.mock.calls.filter(([name]) => name === "coachFacts")).toHaveLength(1);
});

it("loads just the counts on Preferences and hides a pending story until Undo", async () => {
	api.data.knowledgeSummary = { factCount: 517, storyCount: 13 };
	api.data.stories = Array.from({ length: 13 }, (_, i) => ({ id: String(i) }));
	mount(<PreferencesPage />);
	expect(await screen.findByText("517")).toBeTruthy();
	expect(await screen.findByText("13")).toBeTruthy();
	expect(api.read).not.toHaveBeenCalledWith("facts");
	expect(api.read).not.toHaveBeenCalledWith("stories");
	act(() => useRemoving.getState().add("1"));
	try {
		expect(await screen.findByText("12")).toBeTruthy();
	} finally {
		act(() => useRemoving.getState().drop("1"));
	}
	expect(await screen.findByText("13")).toBeTruthy();
	expect(api.read.mock.calls.filter(([name]) => name === "knowledgeSummary")).toHaveLength(1);
});

it("does not claim an Ask first privacy default when the saved memory setting fails to load", async () => {
	api.fail.add("profile");
	mount(<FactsPage highlight={undefined} />);
	await screen.findByRole("alert");
	expect(screen.queryByRole("radio", { name: "Ask first" })).toBeNull();
});

const savedFact = {
	id: "coaching",
	text: "Built a dashboard",
	applicationId: null,
	company: null,
	status: "active",
	category: "skill",
	source: { kind: "manual", id: "manual", quote: "Built a dashboard" },
	revisions: [],
	createdAt: new Date(),
	updatedAt: new Date(),
	usedBy: { stories: 1, savedItems: 2 },
};
const usageFact = {
	...savedFact,
	source: { kind: "manual", id: "manual" },
	createdAt: savedFact.createdAt.getTime(),
	updatedAt: savedFact.updatedAt.getTime(),
};
it("keeps long lists keyboard accessible and mounts only the hovered row's shortcuts", async () => {
	api.data.facts = Array.from({ length: 80 }, (_, i) => ({ ...usageFact, id: String(i), text: `Project ${i}` }));
	mount(<FactsPage highlight={undefined} />);
	const first = await screen.findByRole("button", { name: "Project 0" });
	const last = screen.getByRole("button", { name: "Project 79" });
	expect(screen.queryByText("Correct")).toBeNull();
	fireEvent.pointerOver(first, { pointerType: "mouse" });
	expect(screen.getAllByText("Correct")).toHaveLength(1);
	fireEvent.pointerOut(first);
	last.focus();
	fireEvent.click(last);
	expect(last.getAttribute("aria-expanded")).toBe("true");
	expect(screen.getAllByText("Correct")).toHaveLength(2);
	expect(screen.getAllByText("Forget")).toHaveLength(2);
});

it("applies the committed fact without fetching the whole library and refreshes dependent evidence", async () => {
	api.data.facts = [usageFact];
	const updatedAt = new Date(Date.now() + 100);
	api.updateFactUsage.mockResolvedValueOnce({ ...savedFact, status: "excluded", updatedAt });
	mount(<FactsPage highlight={undefined} />);
	const control = await screen.findByRole("checkbox", { name: /Use in coaching/ });
	const keys = ["fitEvidence", "knowledgeSummary", "savedItems", "answers", "threads"];
	for (const key of keys) clients[0]?.setQueryData([key], {});
	fireEvent.click(control);
	await waitFor(() =>
		expect(clients[0]?.getQueryData(["facts"])).toEqual([
			{ ...usageFact, status: "excluded", updatedAt: updatedAt.getTime() },
		]),
	);
	for (const key of keys) expect(clients[0]?.getQueryState([key])?.isInvalidated).toBe(true);
	expect(api.read).not.toHaveBeenCalledWith("stories");
	for (const key of ["facts", "storyReferences", "profile"])
		expect(api.read.mock.calls.filter(([name]) => name === key)).toHaveLength(1);
});

it("recovers the saved fact if a quick edit fails", async () => {
	api.data.facts = [usageFact];
	api.updateFactUsage.mockRejectedValueOnce(new Error("Offline"));
	mount(<FactsPage highlight={undefined} />);
	fireEvent.click(await screen.findByRole("checkbox", { name: /Use in coaching/ }));
	await waitFor(() => expect(api.read.mock.calls.filter(([name]) => name === "facts")).toHaveLength(2));
	await waitFor(() => expect(clients[0]?.getQueryData(["facts"])).toEqual([usageFact]));
});

it("keeps the last of two fast fact toggles while the first save settles", async () => {
	api.data.facts = [usageFact];
	let complete: () => void = () => {
		throw new Error("No pending save");
	};
	api.updateFactUsage
		.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					complete = () => resolve({ ...savedFact, status: "excluded" });
				}),
		)
		.mockResolvedValueOnce(savedFact);
	mount(<FactsPage highlight={undefined} />);
	const box = await screen.findByRole("checkbox", { name: /Use in coaching/ });
	fireEvent.click(box);
	await waitFor(() => expect(api.updateFactUsage).toHaveBeenCalledOnce());
	fireEvent.click(box);
	expect(api.updateFactUsage).toHaveBeenCalledOnce();
	await act(async () => complete());
	await waitFor(() => expect(api.updateFactUsage).toHaveBeenCalledTimes(2));
	expect(api.updateFactUsage.mock.calls.map(([input]) => input.status)).toEqual(["excluded", "active"]);
	expect(clients[0]?.getQueryData(["facts"])).toEqual([usageFact]);
});

it("saves only memory consent from Facts, preserving other cached preferences", async () => {
	api.saveProfile.mockResolvedValueOnce({ ...profile(), targetRoles: ["older concurrent value"], memoryMode: "off" });
	mount(<FactsPage highlight={undefined} />);
	fireEvent.click(await screen.findByRole("button", { name: "Change" }));
	fireEvent.click(await screen.findByRole("radio", { name: "Never" }));
	await waitFor(() => expect(api.saveProfile).toHaveBeenCalledWith({ memoryMode: "off" }, expect.anything()));
	expect(clients[0]?.getQueryData(["profile"])).toEqual({ ...profile(), memoryMode: "off" });
});

it("adds a manual fact without crypto.randomUUID (HTTP LAN origins)", async () => {
	vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
	api.saveFact.mockResolvedValue({ ...savedFact, id: "added-fact" });
	mount(<FactsPage highlight={undefined} />);
	fireEvent.click(await screen.findByRole("button", { name: "Add a fact" }));
	fireEvent.change(await screen.findByLabelText(/New fact/), {
		target: { value: "I mentored two associate PMs in 2025" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Add" }));
	await waitFor(() => expect(api.saveFact).toHaveBeenCalledTimes(1));
	expect(api.saveFact.mock.lastCall?.[0]).toEqual({
		applicationId: null,
		text: "I mentored two associate PMs in 2025",
		category: "accomplishment",
		source: { kind: "manual", id: expect.any(String), quote: "I mentored two associate PMs in 2025" },
	});
});

it.each([false, true])("serializes rapid memory choices, including an earlier failed save (%s)", async (fails) => {
	api.data.profile = { ...profile(), memoryMode: "ask" };
	let resolveFirst: (() => void) | undefined;
	let rejectFirst: ((error: Error) => void) | undefined;
	let resolveLast: (() => void) | undefined;
	api.saveProfile
		.mockImplementationOnce(
			() =>
				new Promise<CareerProfileData>((resolve, reject) => {
					resolveFirst = () => resolve({ ...profile(), memoryMode: "auto" });
					rejectFirst = reject;
				}),
		)
		.mockImplementationOnce(
			() =>
				new Promise<CareerProfileData>((resolve) => {
					resolveLast = () => resolve({ ...profile(), memoryMode: "off" });
				}),
		);
	mount(<FactsPage highlight={undefined} />);
	fireEvent.click(await screen.findByRole("button", { name: "Change" }));
	fireEvent.click(await screen.findByRole("radio", { name: "Automatically" }));
	await waitFor(() => expect(api.saveProfile).toHaveBeenCalledTimes(1));
	await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Never" })));
	expect(api.saveProfile).toHaveBeenCalledTimes(1);
	await act(async () => {
		if (fails) rejectFirst?.(new Error("Offline"));
		else resolveFirst?.();
	});
	await waitFor(() => expect(api.saveProfile).toHaveBeenCalledTimes(2));
	expect(api.saveProfile.mock.calls.map(([input]) => input)).toEqual([{ memoryMode: "auto" }, { memoryMode: "off" }]);
	await act(async () => resolveLast?.());
	expect(clients[0]?.getQueryData(["profile"])).toEqual({ ...profile(), memoryMode: "off" });
});

it("rejects salary shorthand without autosaving a different number, and accepts a full amount", async () => {
	mount(<PreferencesPage />);
	const input = await screen.findByRole("textbox", { name: "Minimum base salary" });
	fireEvent.focus(input);
	fireEvent.change(input, { target: { value: "95k" } });
	fireEvent.blur(input);
	expect(input.getAttribute("aria-invalid")).toBe("true");
	expect((input as HTMLInputElement).value).toBe("95k");
	expect(api.saveProfile).not.toHaveBeenCalled();
	fireEvent.focus(input);
	fireEvent.change(input, { target: { value: "96,000" } });
	fireEvent.blur(input);
	// Blurring the next field commits the completed amount immediately.
	fireEvent.blur(screen.getByRole("spinbutton", { name: "Notice period" }));
	await waitFor(() =>
		expect(api.saveProfile).toHaveBeenCalledWith(
			expect.objectContaining({ minBase: { amount: 96000, currency: "EUR", period: "year" } }),
		),
	);
	expect(input.getAttribute("aria-invalid")).toBeNull();
	expect(api.saveProfile.mock.calls.at(-1)?.[0].memoryMode).toBeUndefined();
});

it("lets an existing office-day requirement return to unspecified", async () => {
	mount(<PreferencesPage />);
	const any = await screen.findByRole("radio", { name: /^Any$/ });
	fireEvent.click(any);
	fireEvent.blur(screen.getByRole("spinbutton", { name: "Notice period" }));
	await waitFor(() => expect(api.saveProfile).toHaveBeenCalledWith(expect.objectContaining({ maxOfficeDays: null })));
});

it("preserves company recipients in copied offer questions", async () => {
	const terms = {
		kind: "offer",
		version: "written",
		currency: "EUR",
		period: "year",
		base: 100000,
		variable: null,
		variableConditions: "",
		equity: "",
		location: "Berlin",
		officeDays: 2,
		leave: "30 days",
		learning: 1000,
		other: "Pension",
		respondBy: null,
	};
	api.data.savedItems = [
		{ id: "a", createdAt: new Date(), application: { company: "Acme", role: "Lead" }, data: terms },
		{
			id: "b",
			createdAt: new Date(),
			application: { company: "Birch", role: "Lead" },
			data: { ...terms, variable: 10000, variableConditions: "Targets" },
		},
	];
	const writeText = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
	mount(<OffersPage a="a" b="b" />);
	fireEvent.click(await screen.findByRole("button", { name: "Copy all questions" }));
	await waitFor(() => expect(writeText).toHaveBeenCalled());
	const copied = writeText.mock.calls[0]?.[0] as string;
	expect(copied).toContain("Is there a bonus, and what does it depend on? · Ask Acme");
	expect(copied).toContain("How is the bonus decided, and how much of it was paid out last year? · Ask Birch");
});

it("hands the selected story to Practise for the next interview", async () => {
	api.data.applications = [
		{
			id: "next-application",
			company: "Next Co",
			role: "Engineer",
			status: "interview",
			activity: [
				{
					id: "next-interview",
					type: "interview",
					at: new Date("2026-10-09T12:00:00Z"),
					kind: "technical",
					durationMinutes: 60,
					location: "",
					notes: "",
					participants: [],
					audience: "hiring-manager",
					timezone: "UTC",
				},
			],
		},
	];
	api.data.facts = [
		{ id: "backing-fact", status: "active", applicationId: null, revisions: [], updatedAt: new Date("2026-10-01") },
	];
	api.data.stories = [
		{
			id: "chosen-story",
			updatedAt: new Date(),
			data: {
				title: "Story to practise",
				situation: "S",
				task: "T",
				action: "A",
				result: "",
				reflection: "",
				tags: [],
				factIds: ["backing-fact"],
			},
		},
	];
	mount(<StoriesPage storyId="chosen-story" edit={false} />);
	const button = await screen.findByRole("button", { name: /^Practice for Next Co$/ });
	fireEvent.click(button);
	expect(api.navigate).toHaveBeenCalledWith(
		expect.objectContaining({
			params: { applicationId: "next-application", tab: "practise" },
			search: { speak: true, story: "chosen-story", round: "next-interview" },
		}),
	);
});

it("loads stories and facts only on switching from general questions to practice with a story", async () => {
	mount(<StoriesPage storyId="chosen-story" edit={false} practice />);
	const choose = await screen.findByRole("button", { name: "Practice this story" });
	expect(api.read).not.toHaveBeenCalledWith("stories");
	expect(api.read).not.toHaveBeenCalledWith("coachFacts");
	fireEvent.click(choose);
	await waitFor(() => expect(api.read).toHaveBeenCalledWith("stories"));
	expect(api.read).toHaveBeenCalledWith("coachFacts");
	expect(await screen.findByText("This story is unavailable or uses facts that are switched off.")).toBeVisible();
	fireEvent.click(screen.getByRole("button", { name: "Practice general questions" }));
	expect(screen.getByText("Question 1 of 3 · simulated")).toBeVisible();
});

it("opens a backed story for practice with no application when no interviews exist", async () => {
	api.data.applications = [];
	api.data.facts = [
		{ id: "backing-fact", status: "active", applicationId: null, revisions: [], updatedAt: new Date("2026-10-01") },
	];
	api.data.stories = [
		{
			id: "chosen-story",
			updatedAt: new Date(),
			data: {
				title: "Story to practise",
				situation: "S",
				task: "T",
				action: "A",
				result: "",
				reflection: "",
				tags: [],
				factIds: ["backing-fact"],
			},
		},
	];
	mount(<StoriesPage storyId="chosen-story" edit={false} />);
	const button = await screen.findByRole("button", { name: /^Practice$/ });
	expect(button).not.toHaveAttribute("aria-disabled", "true");
	fireEvent.click(button);
	expect(api.navigate).toHaveBeenCalledWith(
		expect.objectContaining({
			to: "/dashboard/career/knowledge/stories/{-$storyId}",
			params: { storyId: "chosen-story" },
			search: { practice: true },
		}),
	);
});

it("doesn't offer Practice for a story with no facts to back it (L6-07)", async () => {
	api.data.applications = [
		{
			id: "next-application",
			company: "Next Co",
			role: "Engineer",
			status: "interview",
			activity: [
				{
					id: "next-interview",
					type: "interview",
					at: new Date("2026-10-09T12:00:00Z"),
					kind: "technical",
					durationMinutes: 60,
					location: "",
					notes: "",
					participants: [],
					audience: "hiring-manager",
					timezone: "UTC",
				},
			],
		},
	];
	api.data.stories = [
		{
			id: "unbacked-story",
			updatedAt: new Date(),
			data: {
				title: "Story without facts",
				situation: "S",
				task: "T",
				action: "A",
				result: "",
				reflection: "",
				tags: [],
				factIds: [],
			},
		},
	];
	mount(<StoriesPage storyId="unbacked-story" edit={false} />);
	const button = await screen.findByRole("button", { name: /^Practice$/ });
	expect(api.read).not.toHaveBeenCalledWith("applications");
	expect(button).toHaveAttribute("aria-disabled", "true");
	fireEvent.click(button);
	expect(api.navigate).not.toHaveBeenCalled();
});

// Locale formats themselves belong to parseAmount's own tests; this proves the page parses in the interface locale.
it("saves salary entered using the interface locale's separators without changing magnitude", async () => {
	i18n.loadAndActivate({ locale: "de-DE", messages: {} });
	mount(<PreferencesPage />);
	const input = await screen.findByRole("textbox", { name: "Minimum base salary" });
	fireEvent.focus(input);
	fireEvent.change(input, { target: { value: "96.000,50" } });
	fireEvent.blur(input);
	fireEvent.blur(screen.getByRole("spinbutton", { name: "Notice period" }));
	await waitFor(() =>
		expect(api.saveProfile).toHaveBeenCalledWith(
			expect.objectContaining({ minBase: { amount: 96000.5, currency: "EUR", period: "year" } }),
		),
	);
});

it("validates manual amounts and retains the draft after a failed save", async () => {
	api.data.applications = [
		{ id: "job-a", company: "Acme", role: "Engineer" },
		{ id: "job-b", company: "Birch", role: "Engineer" },
	];
	api.createOffer.mockRejectedValueOnce(new Error("Offline"));
	const view = mount(<OfferEntry application={{ id: "job-a", company: "Acme", role: "Engineer" }} />);
	fireEvent.click(screen.getByRole("button", { name: "Add offer" }));
	await currencyPrefilled();
	fireEvent.change(screen.getByLabelText("Base salary"), { target: { value: "95k" } });
	expect(screen.getByLabelText("Base salary").getAttribute("aria-invalid")).not.toBe("true");
	fireEvent.blur(screen.getByLabelText("Base salary"));
	expect(screen.getByLabelText("Base salary").getAttribute("aria-invalid")).toBe("true");
	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
	expect(api.createOffer).not.toHaveBeenCalled();
	fireEvent.change(screen.getByLabelText("Base salary"), { target: { value: "95,000" } });
	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
	await screen.findByText("Couldn't save the offer. Your draft is still here. Try again.");
	expect((screen.getByLabelText("Base salary") as HTMLInputElement).value).toBe("95,000");
	api.createOffer.mockResolvedValue(null);
	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
	await waitFor(() => expect(screen.queryByRole("button", { name: "Save offer" })).toBeNull());
	const first = api.createOffer.mock.calls.at(-1)?.[0];
	expect(first).toMatchObject({
		applicationId: "job-a",
		currency: "EUR",
		period: "year",
		base: 95000,
		variable: null,
		learning: null,
	});
	view.unmount();
});

it("blocks invalid optional learning and skipped DST deadlines without losing the draft", async () => {
	mount(<OfferEntry application={{ id: "job-a", company: "Acme", role: "Engineer" }} />);
	fireEvent.click(screen.getByRole("button", { name: "Add offer" }));
	await currencyPrefilled();
	const learning = screen.getByLabelText("Learning budget");
	fireEvent.change(learning, { target: { value: "95k" } });
	expect(learning.getAttribute("aria-invalid")).not.toBe("true");
	expect(screen.queryByText("Enter a full amount, such as 95000, or leave blank.")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
	expect(learning.getAttribute("aria-invalid")).toBe("true");
	expect(api.createOffer).not.toHaveBeenCalled();
	expect((learning as HTMLInputElement).value).toBe("95k");
	fireEvent.change(learning, { target: { value: "" } });
	fireEvent.change(screen.getByLabelText("Respond by"), { target: { value: "2027-03-28" } });
	fireEvent.change(screen.getByLabelText("Time"), { target: { value: "02:30" } });
	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
	expect(api.createOffer).not.toHaveBeenCalled();
	expect(screen.getByText("Choose a valid date and time in Europe/Berlin, or clear the deadline.")).toBeTruthy();
	expect((screen.getByLabelText("Time") as HTMLInputElement).value).toBe("02:30");
	fireEvent.change(screen.getByLabelText("Respond by"), { target: { value: "" } });
	api.createOffer.mockResolvedValue(null);
	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
	await waitFor(() =>
		expect(api.createOffer).toHaveBeenCalledWith(
			expect.objectContaining({ base: null, variable: null, learning: null, respondBy: null }),
			expect.anything(),
		),
	);
});

it("publishes target roles to search consumers only after a successful preference save", async () => {
	const write: { resolve?: (value: ReturnType<typeof profile>) => void } = {};
	api.saveProfile.mockReturnValueOnce(
		new Promise<ReturnType<typeof profile>>((resolve) => {
			write.resolve = resolve;
		}),
	);
	mount(<PreferencesPage />);
	const field = await screen.findByRole("textbox", { name: "Target roles" });
	act(() => clients.at(-1)?.setQueryData(["profile"], { ...profile(), memoryMode: "off" }));
	fireEvent.change(field, { target: { value: "Reviewed platform engineer" } });
	fireEvent.keyDown(field, { key: "Enter" });
	fireEvent.blur(field);
	await waitFor(() => expect(api.saveProfile).toHaveBeenCalled());
	expect(clients.at(-1)?.getQueryData(["profile"])).toMatchObject({ targetRoles: [] });
	write.resolve?.({ ...profile(), targetRoles: ["Reviewed platform engineer"] });
	await waitFor(() =>
		expect(clients.at(-1)?.getQueryData(["profile"])).toMatchObject({
			targetRoles: ["Reviewed platform engineer"],
			memoryMode: "off",
		}),
	);
});

it("moves an Applied job to Offer with Undo once its offer is saved, and keeps the terms in view (J2-06)", async () => {
	const terms = {
		kind: "offer",
		version: "written",
		currency: "EUR",
		period: "year",
		base: 182000,
		variable: null,
		variableConditions: "",
		equity: "",
		location: "",
		officeDays: null,
		leave: "",
		learning: null,
		other: "",
		respondBy: null,
	};
	api.createOffer.mockResolvedValue({ id: "offer-1", applicationId: "job-a", createdAt: new Date(), data: terms });
	const done = vi.fn();
	const view = mount(
		<OfferEntry
			application={{ id: "job-a", company: "Fieldnote", role: "VP of Engineering", status: "applied" }}
			initialOpen
			onDone={done}
		/>,
	);
	await currencyPrefilled();
	fireEvent.change(screen.getByLabelText("Base salary"), { target: { value: "182000" } });
	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));

	await waitFor(() =>
		expect(api.moveWithUndo).toHaveBeenCalledWith(
			expect.objectContaining({
				applications: [{ id: "job-a" }],
				lane: expect.objectContaining({ category: "offer" }),
				description: `Offer saved. ${isolate("Fieldnote")} moved to Offer.`,
			}),
		),
	);
	expect(done).toHaveBeenCalled();
	const summary = await screen.findByRole("status");
	expect(summary.textContent).toContain("Written offer");
	expect(summary.textContent).toContain("€182,000 a year");
	expect(screen.getByRole("button", { name: "Add a newer offer" })).toBeTruthy();
	const client = clients.at(-1);
	if (!client) throw new Error("Missing mounted query client");
	view.rerender(
		<QueryClientProvider client={client}>
			<I18nProvider i18n={i18n}>
				<OfferEntry application={{ id: "job-b", company: "Other Co", role: "Engineer", status: "offer" }} />
			</I18nProvider>
		</QueryClientProvider>,
	);
	expect(screen.queryByRole("status")).toBeNull();
	expect(screen.getByRole("button", { name: "Add offer" })).toBeDefined();
});

it("leaves an application already at Offer where it is", async () => {
	api.createOffer.mockResolvedValue(null);
	mount(<OfferEntry application={{ id: "job-a", company: "Acme", role: "Engineer", status: "offer" }} initialOpen />);
	await currencyPrefilled();
	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
	await waitFor(() => expect(api.createOffer).toHaveBeenCalled());
	expect(api.moveWithUndo).not.toHaveBeenCalled();
});

it("leads to adding an application when there is none, and opens Add offer in a sheet over the empty state", async () => {
	api.data.applications = [];
	const view = mount(<OffersPage a={undefined} b={undefined} />);
	await screen.findByText("No offers to compare yet");
	expect(await screen.findByText("Add an application first")).toBeDefined();
	expect(screen.queryByRole("button", { name: "Add offer" })).toBeNull();
	view.unmount();

	api.data.applications = [{ id: "job-a", company: "Acme", role: "Engineer" }];
	mount(<OffersPage a={undefined} b={undefined} />);
	fireEvent.click(await screen.findByRole("button", { name: "Add offer" }));
	const sheet = await screen.findByRole("dialog", { name: "Add offer" });
	expect(within(sheet).getByRole("button", { name: "Save offer" })).toBeDefined();
});

it("starts in the last offer's currency, keeps the rarer terms under More terms and the timezone with the time", async () => {
	api.data.savedItems = [
		{ id: "old", createdAt: new Date("2026-09-01"), data: { kind: "offer", currency: "USD" } },
		{ id: "new", createdAt: new Date("2026-10-01"), data: { kind: "offer", currency: "GBP" } },
	];
	api.createOffer.mockResolvedValue(null);
	mount(<OfferEntry application={{ id: "job-a", company: "Acme", role: "Engineer" }} />);
	fireEvent.click(screen.getByRole("button", { name: "Add offer" }));

	const currency = screen.getByRole("combobox", { name: "Currency" });
	await waitFor(() => expect(currency.textContent).toContain("GBP"));
	await act(async () => {
		clients
			.at(-1)
			?.setQueryData(
				["savedItems"],
				[{ id: "later", createdAt: new Date("2026-11-01"), data: { kind: "offer", currency: "EUR" } }],
			);
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	expect(currency.textContent).toContain("GBP");
	expect(currency.getAttribute("placeholder")).toBeNull();
	expect(currency.getAttribute("aria-describedby")).toBeTruthy();
	expect(screen.getByRole("button", { name: "More terms" }).getAttribute("aria-expanded")).toBe("false");
	expect(screen.queryByText("Times are shown in Europe/Berlin.")).toBeNull();
	fireEvent.change(screen.getByLabelText("Respond by"), { target: { value: "2026-11-02" } });
	expect(screen.getByText("Times are shown in Europe/Berlin.")).toBeDefined();

	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
	await waitFor(() => expect(api.createOffer).toHaveBeenCalled());
	expect(api.createOffer.mock.calls.at(-1)?.[0]).toMatchObject({
		currency: "GBP",
		respondBy: "2026-11-02T16:00:00.000Z",
	});

	fireEvent.click(screen.getByRole("button", { name: "Add offer" }));
	fireEvent.click(screen.getByRole("combobox", { name: "Currency" }));
	fireEvent.click(await screen.findByRole("option", { name: /^USD$/ }));
	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
	await waitFor(() => expect(api.createOffer.mock.calls.at(-1)?.[0]).toMatchObject({ currency: "USD" }));
});

it("requires an explicit currency when no prior offer or salary preference supplies one", async () => {
	api.data.savedItems = [];
	api.data.profile = { minBase: { amount: null, currency: "", period: "year" } };
	mount(<OfferEntry application={{ id: "job-a", company: "Acme", role: "Engineer" }} />);
	fireEvent.click(screen.getByRole("button", { name: "Add offer" }));
	fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
	expect(screen.getByLabelText("Currency").getAttribute("aria-invalid")).toBe("true");
	expect(api.createOffer).not.toHaveBeenCalled();
});

it("waits for application metadata before offering an empty-account action", async () => {
	let release: (() => void) | undefined;
	api.read.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
	api.data.applications = [];
	mount(<OfferEntry />);
	expect(screen.queryByRole("button", { name: "Add offer" })).toBeNull();
	expect(screen.queryByText("Add an application first")).toBeNull();
	await act(async () => release?.());
	expect(await screen.findByText("Add an application first")).toBeDefined();
});

it.each(["pending", "error"])("keeps saved offers visible while application metadata is %s", async (mode) => {
	let release: (() => void) | undefined;
	api.read.mockImplementation((name) =>
		name === "applications" && mode === "pending"
			? new Promise<void>((resolve) => {
					release = resolve;
				})
			: undefined,
	);
	if (mode === "error") api.fail.add("applications");
	api.data.savedItems = [
		{
			id: "retained",
			applicationId: "saved-job",
			application: { company: "Retained Co", role: "Engineer", status: "offer" },
			createdAt: new Date("2026-10-08"),
			data: {
				kind: "offer",
				version: "written",
				currency: "EUR",
				period: "year",
				base: 100000,
				variable: null,
				variableConditions: "",
				equity: "",
				location: "Berlin",
				officeDays: 2,
				leave: "30 days",
				learning: null,
				other: "",
				respondBy: null,
			},
		},
	];
	mount(<OffersPage a="retained" b={undefined} />);
	await screen.findAllByText("Retained Co");
	expect(screen.getByRole("heading", { name: /Terms/ })).toBeDefined();
	expect(screen.queryByText("No offers to compare yet")).toBeNull();
	if (mode === "error") await screen.findByRole("alert");
	api.data.applications = [{ id: "new-job", company: "New Terms Co", role: "Engineer", status: "offer" }];
	api.read.mockImplementation(() => undefined);
	api.fail.delete("applications");
	if (mode === "error") fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	else await act(async () => release?.());
	await screen.findByText("New Terms Co");
	expect(screen.getAllByText("Retained Co").length).toBeGreaterThan(0);
	expect(api.read.mock.calls.filter(([name]) => name === "savedItems")).toHaveLength(1);
});

it("keeps an open global offer draft mounted when application metadata refresh fails", async () => {
	api.data.applications = [{ id: "job-a", company: "Acme", role: "Engineer", status: "saved" }];
	mount(<OffersPage a={undefined} b={undefined} />);
	fireEvent.click(await screen.findByRole("button", { name: "Add offer" }));
	fireEvent.change(screen.getByLabelText("Base salary"), { target: { value: "123456" } });
	api.fail.add("applications");
	await act(async () => clients.at(-1)?.invalidateQueries({ queryKey: ["applications"] }));
	await screen.findAllByRole("alert");
	expect(screen.getByLabelText("Base salary")).toHaveValue("123456");
	expect(screen.queryByText("No offers to compare yet")).toBeNull();
	expect(api.createOffer).not.toHaveBeenCalled();
	api.fail.delete("applications");
	fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0] as HTMLElement);
	await waitFor(() => expect(screen.queryAllByRole("alert")).toHaveLength(0));
	expect(screen.getByLabelText("Base salary")).toHaveValue("123456");
});

it("keeps an amount-only job salary annual beside monthly Preferences", async () => {
	api.data.profile = { ...profile(), minBase: { amount: 8000, currency: "EUR", period: "month" } };
	mount(
		<OfferEntry
			application={{ id: "salary-job", company: "Fictional Salary", role: "Engineer", salary: "$120k–140k" }}
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Add offer" }));
	await waitFor(() => expect((screen.getByLabelText("Pay period") as HTMLSelectElement).value).toBe("year"));
	expect((screen.getByLabelText("Base salary") as HTMLInputElement).value).toBe("120000");
});
