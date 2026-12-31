import type { ComponentProps, ComponentType } from "react";
// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createDefaultApplicationLanes } from "@reactive-resume/schema/applications/lanes";
import { Route } from "./index";

const { application } = vi.hoisted(() => ({
	application: {
		id: "app-1",
		status: "saved",
		role: "Platform engineer",
		company: "Fictional Cedar",
		location: "Copenhagen",
		salary: "€70k–€85k",
		appliedAt: new Date("2026-10-01T00:00:00.000Z"),
		createdAt: new Date("2026-10-01T00:00:00.000Z"),
		updatedAt: new Date("2026-10-19T00:00:00.000Z"),
		activity: [],
		contacts: [],
		tags: [],
	},
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useNavigate: () => vi.fn(),
	useRouteContext: () => ({ session: { user: { timezone: "UTC" } } }),
	Link: ({ children }: ComponentProps<"a">) => <a href="/">{children}</a>,
}));
vi.mock("@/components/layout/phone-header-actions", () => ({ PhoneHeaderActions: () => null }));
vi.mock("@reactive-resume/ui/hooks/use-breakpoint", () => ({ useBreakpoint: () => "desktop" }));
vi.mock("@/libs/orpc/client", () => {
	const query = (key: string, data: unknown) => ({
		queryOptions: () => ({ queryKey: [key], queryFn: async () => data }),
		queryKey: () => [key],
	});
	const mutation = { mutationOptions: () => ({ mutationFn: vi.fn() }) };
	return {
		orpc: {
			applications: {
				listSummary: query("applications", [application]),
				list: query("full", []),
				getById: query("detail", null),
				lanes: { get: query("lanes", { lanes: createDefaultApplicationLanes(), revision: 1 }) },
				update: mutation,
				bulkUpdate: mutation,
				trash: mutation,
				bulkTrash: mutation,
			},
			career: { savedItems: query("offers", []) },
		},
	};
});
vi.mock("@/features/applications/use-application-actions", () => ({
	useInvalidateApplications: () => vi.fn(),
	useMoveWithUndo: () => vi.fn(),
	useTrashWithUndo: () => vi.fn(),
	useLogFollowUp: () => ({ isPending: false, mutate: vi.fn() }),
	useApplicationActions: () => ({ logFollowUp: {}, moveTo: vi.fn(), close: vi.fn(), remove: {} }),
}));

async function openPage() {
	const Page = Route.options.component as ComponentType;
	render(
		<QueryClientProvider client={new QueryClient()}>
			<I18nProvider i18n={i18n}>
				<Page />
			</I18nProvider>
		</QueryClientProvider>,
	);
	await screen.findByText("Fictional Cedar");
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("button", { name: "More" }));
	return screen.findByRole("menuitemcheckbox", { name: "Show salary" });
}

async function openLocationMenu(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("button", { name: "More" }));
	return screen.findByRole("menuitemcheckbox", { name: "Show location" });
}

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
	window.localStorage.clear();
	vi.spyOn(Route, "useSearch").mockReturnValue({ q: "", view: "list", closed: false } as never);
	vi.spyOn(Route, "useRouteContext").mockReturnValue(vi.fn() as never);
});
afterEach(() => vi.restoreAllMocks());

it("keeps salaries out of the list until Show salary is on, then remembers either choice", async () => {
	const user = userEvent.setup();
	await openPage();
	expect(screen.queryByText("€70k–€85k")).toBeNull();
	const off = await openMenu(user);
	expect(off).not.toBeChecked();
	await user.click(off);
	expect(await screen.findByText("€70k–€85k")).toBeTruthy();
	cleanup();

	await openPage();
	expect(screen.getByText("€70k–€85k")).toBeTruthy();
	const on = await openMenu(user);
	expect(on).toBeChecked();
	await user.click(on);
	expect(screen.queryByText("€70k–€85k")).toBeNull();
	cleanup();

	await openPage();
	expect(screen.queryByText("€70k–€85k")).toBeNull();
});

it("keeps locations hidden by default and remembers the Show location choice", async () => {
	const user = userEvent.setup();
	await openPage();
	expect(screen.getByText("Platform engineer")).toBeTruthy();
	expect(screen.queryByText("Platform engineer · Copenhagen")).toBeNull();
	const off = await openLocationMenu(user);
	expect(off).not.toBeChecked();
	await user.click(off);
	expect(screen.getByText("Platform engineer · Copenhagen")).toBeTruthy();
	cleanup();

	await openPage();
	expect(screen.getByText("Platform engineer · Copenhagen")).toBeTruthy();
	const on = await openLocationMenu(user);
	expect(on).toBeChecked();
	await user.click(on);
	expect(screen.queryByText("Platform engineer · Copenhagen")).toBeNull();
	expect(screen.getByText("Platform engineer")).toBeTruthy();
	cleanup();

	await openPage();
	expect(screen.queryByText("Platform engineer · Copenhagen")).toBeNull();
});
