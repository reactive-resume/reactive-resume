// @vitest-environment happy-dom
import type { LetterDraft } from "@/features/letters/store";
import type { CoverLetter } from "@reactive-resume/schema/cover-letter/data";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { copyCoverLetterStyle } from "@reactive-resume/resume/cover-letter";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { getQueryClient } from "@/libs/query/client";

const state = vi.hoisted(() => ({
	letter: null as CoverLetter | null,
	draft: { phase: "idle" } as LetterDraft,
	status: "saved" as "saved" | "saving" | "error" | "conflict",
	changing: false,
	sessionId: "session",
	edit: vi.fn(),
	start: vi.fn(),
	listJobs: vi.fn(async (): Promise<unknown[]> => []),
	change: vi.fn(async (update: (letter: CoverLetter) => Promise<unknown>) => {
		if (!state.letter) throw new Error("Missing test letter");
		return update(state.letter);
	}),
	update: vi.fn(async () => undefined),
	documentLinks: vi.fn(async () => []),
	listResumes: vi.fn(async () => []),
	getLinkTarget: vi.fn(async () => ({ id: "resume", name: "Source CV", isPublic: false })),
	changeBody: undefined as
		| ((
				html: string,
				options?: { newStep?: boolean; aiOperationIds?: string[]; removedAiOperationIds?: string[] },
		  ) => void)
		| undefined,
}));

vi.mock("@/features/letters/store", () => ({
	useLetterEditorStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), {
		getState: () => state,
	}),
	discardLetterDraft: vi.fn(),
	startLetterDraft: state.start,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/features/applications/lanes", () => ({
	getDisplayLane: () => null,
	getLaneLabel: () => "Saved",
}));
vi.mock("@/features/applications/use-application-lanes", () => ({
	useApplicationLanes: () => ({ lanes: [], mode: "stages" }),
}));
vi.mock("@/features/assistant/provider-setup", () => ({ SetUpAi: () => null }));
vi.mock("@/features/letters/compose", () => ({
	useLetterWords: () => ({
		greeting: () => "Hi",
		teamGreeting: "Hi",
		signOff: "Regards",
		formatDate: (date: string) => date,
	}),
}));
vi.mock("@/features/letters/use-letter-mode", () => ({ useLetterMode: () => ["write", vi.fn()] }));
vi.mock("@/features/resume/editor/design/presets", () => ({
	ACCENTS: [],
	FONT_PAIRINGS: [],
	matchFontPairing: () => null,
	rgbaToHex: () => "#000000",
}));
vi.mock("@/features/resume/editor/write/fields", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/features/resume/editor/write/fields")>()),
	TextField: ({ label, disabled }: { label: ReactNode; disabled?: boolean }) => (
		<label>
			{label}
			<input disabled={disabled} />
		</label>
	),
	validateEmail: () => null,
}));
vi.mock("@/features/resume/editor/write/rich-text-editor", () => ({
	RichTextEditor: ({
		label,
		disabled,
		onChange,
	}: {
		label: ReactNode;
		disabled?: boolean;
		onChange: typeof state.changeBody;
	}) => {
		if (label === "Letter body") state.changeBody = onChange;
		return (
			<label>
				{label}
				<textarea disabled={disabled} />
			</label>
		);
	},
}));
vi.mock("@/features/settings/integrations/ai-provider-load-state", () => ({ AiProviderLoadState: () => null }));
vi.mock("@/features/settings/integrations/hooks/use-has-usable-ai-provider", () => ({
	useHasUsableAiProvider: () => ({ hasUsableProvider: false, usableProviders: [], isUnavailable: true }),
}));
vi.mock("@/dialogs/resume/template/data", () => ({
	templates: new Proxy({}, { get: () => ({ name: "Template" }) }),
}));
vi.mock("@/libs/orpc/client", () => ({
	client: { coverLetters: { update: state.update, getById: vi.fn() } },
	orpc: {
		applications: {
			listSummary: { queryOptions: () => ({ queryKey: ["applications"], queryFn: state.listJobs }) },
			choices: { queryOptions: () => ({ queryKey: ["choices"], queryFn: state.listJobs }) },
			documentLinks: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["document-links", input],
					queryFn: state.documentLinks,
				}),
			},
		},
		aiProviders: { list: { queryOptions: () => ({ queryKey: ["providers"], queryFn: async () => [] }) } },
		resume: {
			list: { queryOptions: () => ({ queryKey: ["resumes"], queryFn: state.listResumes }) },
			getLinkTarget: { queryOptions: () => ({ queryKey: ["link-target"], queryFn: state.getLinkTarget }) },
		},
		documents: { list: { queryOptions: () => ({ queryKey: ["documents"], queryFn: async () => [] }) } },
	},
}));
vi.mock("@reactive-resume/ui/components/toast", () => ({ toast: { add: vi.fn() } }));

const { LetterWritePanel } = await import("./write-panel");

const letter: CoverLetter = {
	id: "letter",
	name: "Letter",
	recipient: "<p>Hiring team</p>",
	content: "<p>Saved</p>",
	greeting: "Hello,",
	signOff: "Regards,",
	style: copyCoverLetterStyle(defaultResumeData),
	layout: "structured",
	recipientName: "Rowan",
	recipientCompany: "Example",
	letterDate: "2026-10-31",
	sourceResumeId: "resume",
	sourceApplicationId: null,
	senderLinked: false,
	designLinked: true,
	isLocked: false,
	revision: 1,
	createdAt: new Date(),
	updatedAt: new Date(),
};

beforeEach(() => {
	vi.clearAllMocks();
	i18n.loadAndActivate({ locale: "en", messages: {} });
	state.letter = letter;
	state.draft = { phase: "idle" };
	state.status = "saved";
	state.changing = false;
	state.sessionId = "session";
	state.changeBody = undefined;
});

afterEach(cleanup);

function renderPanel(client = getQueryClient()) {
	return render(
		<QueryClientProvider client={client}>
			<I18nProvider i18n={i18n}>
				<LetterWritePanel />
			</I18nProvider>
		</QueryClientProvider>,
	);
}

it("reuses a library title without confusing same-ID letters or making an old snapshot fresh", () => {
	const client = getQueryClient();
	const updatedAt = Date.now() - 10_000;
	client.setQueryData(
		["documents"],
		[
			{ type: "letter", id: "resume", name: "The letter", isPublic: false },
			{ type: "resume", id: "resume", name: "Library CV", isPublic: true },
		],
		{ updatedAt },
	);
	renderPanel(client);
	expect(screen.getByText(/Use details from “Library CV”/)).toBeTruthy();
	expect(client.getQueryState(["link-target"])?.dataUpdatedAt).toBe(updatedAt);
	expect(state.listResumes).not.toHaveBeenCalled();
	expect(state.getLinkTarget).not.toHaveBeenCalled();
});

it("loads the linked title on its own until the resume chooser opens", async () => {
	renderPanel();
	expect(await screen.findByText(/Use details from “Source CV”/)).toBeTruthy();
	expect(state.listResumes).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Change resume" }));
	await waitFor(() => expect(state.listResumes).toHaveBeenCalledTimes(1));
});

it("shows the chooser without fetching a title when no resume is linked", () => {
	state.letter = { ...letter, sourceResumeId: null, designLinked: false };
	renderPanel();
	expect(state.getLinkTarget).not.toHaveBeenCalled();
	expect(state.listResumes).toHaveBeenCalledTimes(1);
});

it("only loads jobs for an unlinked letter when the linking menu opens", async () => {
	renderPanel();
	expect(state.listJobs).not.toHaveBeenCalled();
	expect(state.documentLinks).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Link an application" }));
	await waitFor(() => expect(state.listJobs).toHaveBeenCalledTimes(1));
	expect(await screen.findByText("No applications yet. Add one in Applications first.")).toBeTruthy();
});

it("prefills the recipient with the first contact from compact choices", async () => {
	state.listJobs.mockResolvedValueOnce([
		{ id: "job", company: "Lumen", role: "Lead", status: "saved", firstContactName: "Sam" },
	]);
	renderPanel();
	fireEvent.click(screen.getByRole("button", { name: "Link an application" }));
	fireEvent.click(await screen.findByText("Lumen"));
	await waitFor(() =>
		expect(state.update).toHaveBeenCalledWith(
			expect.objectContaining({
				applicationId: "job",
				recipientCompany: "Lumen",
				recipientName: "Sam",
			}),
		),
	);
});

it("loads the current job immediately for a linked letter", () => {
	state.letter = { ...letter, sourceApplicationId: "job" };
	renderPanel();
	expect(state.documentLinks).toHaveBeenCalledTimes(1);
	expect(state.listJobs).not.toHaveBeenCalled();
});

it("follows the board cache for linked jobs without an additional read", () => {
	const client = getQueryClient();
	state.letter = { ...letter, sourceApplicationId: "job" };
	client.setQueryData(["applications"], [{ id: "job", company: "Lumen", role: "Lead", status: "saved" }]);
	renderPanel(client);
	expect(screen.getByRole("button", { name: /For Lumen/ })).toBeTruthy();
	expect(state.documentLinks).not.toHaveBeenCalled();
	expect(state.listJobs).not.toHaveBeenCalled();
});

it("stops accepting typing while the letter changed elsewhere, without hiding the existing fields", () => {
	state.status = "conflict";
	renderPanel();

	expect(screen.getByText(/This letter changed in another tab/)).toBeTruthy();
	expect((screen.getByLabelText("Full name") as HTMLInputElement).closest("fieldset")?.disabled).toBe(true);
	expect((screen.getByLabelText("Email") as HTMLInputElement).closest("fieldset")?.disabled).toBe(true);

	cleanup();
	state.status = "saved";
	renderPanel();
	expect(screen.queryByText(/This letter changed in another tab/)).toBeNull();
	expect((screen.getByLabelText("Full name") as HTMLInputElement).closest("fieldset")?.disabled).toBe(false);
});

it("accepts or revises the displayed earlier draft with its own request sources", () => {
	state.draft = {
		phase: "ready",
		text: "Newest draft",
		aiOperationIds: ["new-operation"],
		versions: [{ text: "Earlier draft", aiOperationIds: ["original-operation"] }],
	};
	renderPanel();
	fireEvent.click(screen.getByLabelText("Previous version"));
	fireEvent.click(screen.getByText("Shorter", { selector: "button" }));
	expect(state.start).toHaveBeenCalledWith("shorter", "Earlier draft", ["original-operation"]);
	fireEvent.click(screen.getByText("Accept", { selector: "button" }));
	expect(state.edit).toHaveBeenCalledWith({ content: "<p>Earlier draft</p>", aiOperationIds: ["original-operation"] });
});

it("accepted Improve contributes sources without dropping the letter draft's original sources", () => {
	state.letter = { ...letter, aiOperationIds: ["original-operation"] };
	renderPanel();
	expect(state.changeBody).toBeTypeOf("function");
	state.changeBody?.("<p>Reviewed paragraph</p>", { newStep: true, aiOperationIds: ["reviewed-improve"] });
	expect(state.edit).toHaveBeenCalledExactlyOnceWith({
		content: "<p>Reviewed paragraph</p>",
		aiOperationIds: ["original-operation", "reviewed-improve"],
	});
	state.letter = { ...letter, aiOperationIds: ["original-operation", "reviewed-improve", "later-source"] };
	state.edit.mockClear();
	state.changeBody?.("<p>Saved</p>", { newStep: true, removedAiOperationIds: ["reviewed-improve"] });
	expect(state.edit).toHaveBeenCalledExactlyOnceWith({
		content: "<p>Saved</p>",
		aiOperationIds: ["original-operation", "later-source"],
	});
});

it("late Improve edit cannot write into another letter session", () => {
	renderPanel();
	const captured = state.changeBody;
	state.sessionId = "another-session";
	captured?.("<p>Wrong target</p>", { aiOperationIds: ["reviewed-improve"] });
	expect(state.edit).not.toHaveBeenCalled();
});

it("shows detached sender fields first and keeps changing the source resume available", () => {
	renderPanel();
	expect(screen.getByLabelText("Full name")).toBeTruthy();
	expect(screen.queryByRole("combobox", { name: "Resume" })).toBeNull();
	const change = screen.getByRole("button", { name: "Change resume" });
	expect(change.parentElement?.closest("button")).toBeNull();
	fireEvent.click(change);
	expect(screen.getByRole("combobox", { name: "Resume" })).toBeTruthy();
});
