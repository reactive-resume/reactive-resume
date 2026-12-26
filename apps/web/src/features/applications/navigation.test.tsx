// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { QueryClientProvider } from "@tanstack/react-query";
import { ApplicationNavigation, useApplicationNavigation } from "./navigation";
import { getQueryClient } from "@/libs/query/client";

const load = vi.hoisted(() => ({ board: vi.fn(), agenda: vi.fn(), navigation: vi.fn() }));
vi.mock("@/libs/orpc/client", () => ({
	orpc: {
		applications: {
			listSummary: { queryOptions: () => ({ queryKey: ["board"], queryFn: load.board }) },
			agenda: {
				queryOptions: ({ input }: { input: { scope: string } }) => ({
					queryKey: ["agenda", input.scope],
					queryFn: load.agenda,
				}),
			},
			navigation: { queryOptions: () => ({ queryKey: ["navigation"], queryFn: load.navigation }) },
		},
	},
}));

const job = {
	id: "j1",
	status: "saved",
	appliedAt: new Date("2026-01-02"),
	activity: [],
	followUpAt: null,
	resumeId: "resume",
	coverLetterId: "letter",
	sentResumeVersionId: "version",
	sentCoverLetterVersionId: null,
};

function Badge() {
	const data = useApplicationNavigation();
	const sent = data?.sent.get(job.id);
	return (
		<output>
			{data &&
				[data.active, data.attention.length + data.replyDueAt.length, sent?.resumeId, sent?.coverLetterId].join("/")}
		</output>
	);
}

function setup() {
	const client = getQueryClient();
	load.board.mockResolvedValue([job]);
	load.navigation.mockResolvedValue({ active: 3, attention: [], replyDueAt: [], sent: [] });
	const tree = (source: "board" | "today" | "career" | "offers" | "navigation", enabled = true) => (
		<QueryClientProvider client={client}>
			<ApplicationNavigation enabled={enabled} source={source}>
				<Badge />
			</ApplicationNavigation>
		</QueryClientProvider>
	);
	return { client, tree };
}

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

it("uses the small read before the board opens, then reflects optimistic changes and Undo", async () => {
	const { client, tree } = setup();
	const { rerender } = render(tree("navigation"));
	await screen.findByText("3/0//");
	expect(load.board).not.toHaveBeenCalled();
	rerender(tree("board"));
	await screen.findByText("1/0/resume/");
	rerender(tree("navigation"));
	client.setQueryData(["board"], [{ ...job, status: "closed" }]);
	await screen.findByText("0/0/resume/");
	client.setQueryData(["board"], [job]);
	await screen.findByText("1/0/resume/");
	expect(load.navigation).toHaveBeenCalledTimes(1);
	expect(load.board).toHaveBeenCalledTimes(1);
});

it("waits for the requested list and never starts a second read for navigation", async () => {
	const { tree } = setup();
	render(tree("board"));
	await screen.findByText("1/0/resume/");
	expect(load.navigation).not.toHaveBeenCalled();
});

it("does no work for a hidden phone sidebar and picks up the current list on resize", async () => {
	const { client, tree } = setup();
	const { rerender } = render(tree("navigation", false));
	await waitFor(() => expect(client.isFetching()).toBe(0));
	expect(load.board).not.toHaveBeenCalled();
	expect(load.navigation).not.toHaveBeenCalled();
	client.setQueryData(["board"], [{ ...job, status: "applied" }]);
	rerender(tree("navigation"));
	await screen.findByText("1/1/resume/");
	expect(load.navigation).not.toHaveBeenCalled();
});

it("shares Today's agenda including sent dates, then follows the board while it's cached", async () => {
	const { tree } = setup();
	load.agenda.mockResolvedValue({ total: 5, active: 4, items: [job] });
	const { rerender } = render(tree("today"));
	await screen.findByText("4/0/resume/");
	expect(load.board).not.toHaveBeenCalled();
	expect(load.navigation).not.toHaveBeenCalled();
	rerender(tree("board"));
	await screen.findByText("1/0/resume/");
	rerender(tree("today"));
	expect(screen.getByText("1/0/resume/")).toBeTruthy();
	expect(load.agenda).toHaveBeenCalledTimes(1);
});

it("keeps the filtered agenda separate from Career's complete list of job labels", async () => {
	const { tree } = setup();
	load.agenda
		.mockResolvedValueOnce({ total: 2, active: 1, items: [] })
		.mockResolvedValueOnce({ total: 2, active: 1, items: [job] });
	const { rerender } = render(tree("today"));
	await screen.findByText("1/0//");
	rerender(tree("career"));
	await screen.findByText("1/0/resume/");
	rerender(tree("today"));
	await screen.findByText("1/0//");
	expect(load.agenda).toHaveBeenCalledTimes(2);
	expect(load.board).not.toHaveBeenCalled();
	expect(load.navigation).not.toHaveBeenCalled();
});

it("shares the Offers read and keeps its original stages separate from Career", async () => {
	const { tree, client } = setup();
	load.agenda.mockResolvedValue({ total: 1, active: 1, items: [job] });
	render(tree("offers"));
	await screen.findByText("1/0/resume/");
	expect(client.getQueryData(["agenda", "offers"])).toBeDefined();
	expect(client.getQueryData(["agenda", "career"])).toBeUndefined();
	expect(load.board).not.toHaveBeenCalled();
	expect(load.navigation).not.toHaveBeenCalled();
});
