import { expect, it, vi } from "vite-plus/test";
import { isRedirect } from "@tanstack/react-router";
import { Route } from "./index";

// Exercise route preparation and redirects without rendering the page.
vi.mock("@/features/applications/components/add-application-dialog", () => ({ AddApplicationDialog: () => null }));
vi.mock("@/features/applications/components/board", () => ({ ApplicationBoard: () => null }));
vi.mock("@/features/applications/components/calendar-view", () => ({ ApplicationCalendar: () => null }));
vi.mock("@/features/applications/components/export-applications-sheet", () => ({
	ExportApplicationsSheet: () => null,
}));
vi.mock("@/features/applications/components/import-applications-sheet", () => ({
	ImportApplicationsSheet: () => null,
}));
vi.mock("@/features/applications/components/insights-view", () => ({
	ApplicationInsights: () => null,
	InsightsSkeleton: () => null,
}));
vi.mock("@/features/applications/components/list-view", () => ({ ApplicationList: () => null }));
vi.mock("@/features/applications/components/manage-lanes-sheet", () => ({ ManageLanesSheet: () => null }));
vi.mock("@/components/layout/phone-header-actions", () => ({ PhoneHeaderActions: () => null }));
vi.mock("@/features/career/shared", () => ({ useCareerTime: () => ({}), useNow: () => new Date() }));

type RouteOptions = {
	validateSearch: { parse: (search: unknown) => unknown };
	beforeLoad: (context: never) => { viewReady: Promise<unknown>; addForm?: { ready?: Promise<unknown> } };
	loader: (context: never) => Promise<void>;
};

async function destination(search: Record<string, unknown>) {
	const { options } = Route as unknown as { options: RouteOptions };
	try {
		options.beforeLoad({ search: options.validateSearch.parse(search) } as never);
	} catch (thrown) {
		if (!isRedirect(thrown)) throw thrown;
		const { to, params, search, replace } = thrown.options;
		return { to, params, search, replace };
	}
	return null;
}

it("sends the old one-application address to that application's page, details open", async () => {
	expect(await destination({ applicationId: "app-1", view: "board" })).toEqual({
		to: "/dashboard/applications/$applicationId/{-$tab}",
		params: { applicationId: "app-1" },
		search: { details: true },
		replace: true,
	});
});

it("keeps the list where no application is named", async () => {
	expect(await destination({ view: "calendar", closed: true })).toBeNull();
});

it("prepares the job form with the selected view only on a create link", async () => {
	const { options } = Route as unknown as { options: RouteOptions };
	const prepare = (create: boolean) =>
		options.beforeLoad({ search: options.validateSearch.parse({ create }) } as never);
	const list = prepare(false);
	expect(list.addForm).toBeUndefined();
	const direct = prepare(true);
	expect(direct.addForm?.ready).toBeInstanceOf(Promise);
	await Promise.all([list.viewReady, direct.viewReady, direct.addForm?.ready]);
});

it("waits for a requested form, then clears the fallback timer", async () => {
	const { options } = Route as unknown as { options: RouteOptions };
	let resolve!: () => void;
	const addReady = new Promise<void>((done) => {
		resolve = done;
	});
	const queryClient = { ensureQueryData: vi.fn().mockResolvedValue([]), prefetchQuery: vi.fn() };
	vi.useFakeTimers();
	try {
		const ready = vi.fn();
		const pending = options
			.loader({ context: { queryClient, addForm: { ready: addReady } }, preload: false } as never)
			.then(ready);
		await vi.advanceTimersByTimeAsync(5);
		expect(queryClient.ensureQueryData).toHaveBeenCalledTimes(2);
		expect(queryClient.prefetchQuery).toHaveBeenCalledTimes(4);
		expect(ready).not.toHaveBeenCalled();
		resolve();
		await pending;
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});

it("keeps the one-second limit when the form import stalls", async () => {
	const { options } = Route as unknown as { options: RouteOptions };
	const queryClient = { ensureQueryData: vi.fn().mockResolvedValue([]), prefetchQuery: vi.fn() };
	const addReady = new Promise<void>(() => {});
	vi.useFakeTimers();
	try {
		const ready = vi.fn();
		const pending = options
			.loader({ context: { queryClient, addForm: { ready: addReady } }, preload: true } as never)
			.then(ready);
		await vi.advanceTimersByTimeAsync(999);
		expect(ready).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await pending;
		expect(queryClient.prefetchQuery).not.toHaveBeenCalled();
	} finally {
		vi.useRealTimers();
	}
});
