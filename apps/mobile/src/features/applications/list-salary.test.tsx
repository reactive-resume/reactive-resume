import type { ApplicationRow } from "./model";
import { fireEvent } from "@testing-library/react-native";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Slot } from "expo-router";
import { renderRouter } from "expo-router/testing-library";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { ApplicationsScreen } from "./ApplicationsScreen";
import { resetFixtureStorage } from "@/data/storage";

const mockRow = (fields: Partial<ApplicationRow>) =>
	({
		role: "Designer",
		status: "saved",
		closedReason: null,
		location: null,
		salary: null,
		activity: [],
		contacts: [],
		tags: [],
		appliedAt: new Date("2026-11-04T12:00:00Z"),
		createdAt: new Date("2026-10-24T12:00:00Z"),
		followUpAt: null,
		followUpNote: null,
		...fields,
	}) as ApplicationRow;
const mockRows = [
	mockRow({ id: "paid", company: "Paid Co", location: "Lisbon", salary: "€70k–€85k" }),
	mockRow({ id: "none", company: "None Co" }),
	mockRow({ id: "blank", company: "Blank Co", salary: "  " }),
];

jest.mock("react-native-safe-area-context", () => ({
	...jest.requireActual("react-native-safe-area-context"),
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("expo-sqlite/kv-store", () => ({ __esModule: true, default: {} }));
// Exercise the real scroll owner without needing the dock navigator.
jest.mock("@/ui/Dock", () => ({ DockScene: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("./actions", () => ({ useApplicationActions: () => ({}), nextStage: () => null }));
jest.mock("./import-csv", () => ({ useCsvImport: () => jest.fn() }));
jest.mock("@/data/scope", () => ({ assertDataScope: jest.fn() }));
jest.mock("@/data/provider", () => ({ useDataBackend: () => ({ scope: "storyboard" }) }));
jest.mock("@/data/platform", () => ({}));
jest.mock("@/data/application-tools", () => ({}));
jest.mock("@/data/local-state", () => ({}));
jest.mock("@/data/connectivity", () => ({}));
jest.mock("@/data/today", () => ({}));
jest.mock("@/data/trash", () => ({}));
jest.mock("@/data/search", () => ({}));
// The settings are the real ones, over storage; everything else is a fixed answer.
jest.mock("@/data", () => ({
	useSettings: () => jest.requireActual("@/data/collections").useSettings(),
	useApplications: () => ({ data: mockRows, refetch: jest.fn() }),
	useCareerOffers: () => ({ data: [] }),
	useApplicationTags: () => ({}),
	useAccount: () => ({ data: { name: "Alex Morgan" } }),
}));

function openTab() {
	const client = new QueryClient({ defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } } });
	function Root() {
		return (
			<I18nProvider i18n={i18n}>
				<QueryClientProvider client={client}>
					<KeyboardProvider>
						<Slot />
					</KeyboardProvider>
				</QueryClientProvider>
			</I18nProvider>
		);
	}
	return renderRouter({ _layout: Root, index: ApplicationsScreen });
}

beforeEach(() => resetFixtureStorage());

test("salaries stay out of the list until asked for, then show and are read out only where there is one", async () => {
	const view = await openTab();
	expect(view.queryByText("€70k–€85k")).toBeNull();
	expect(view.getByTestId("application-row-paid").props.accessibilityValue?.text).toBeUndefined();

	await fireEvent.press(await view.findByText("Show salary"));
	expect((await view.findByText("€70k–€85k")).props.numberOfLines).toBe(1);
	expect(view.getByTestId("application-row-paid").props.accessibilityValue.text).toBe("Salary, €70k–€85k");
	for (const id of ["none", "blank"])
		expect(view.getByTestId(`application-row-${id}`).props.accessibilityValue?.text).toBeUndefined();
});

test("the salary choice survives reopening the app, on and off again", async () => {
	const first = await openTab();
	await fireEvent.press(await first.findByText("Show salary"));
	await first.findByText("€70k–€85k");
	await first.unmount();

	const second = await openTab();
	await second.findByText("€70k–€85k");
	await fireEvent.press(second.getByText("Hide salary"));
	await second.findByText("Show salary");
	await second.unmount();

	const third = await openTab();
	await third.findByText("Show salary");
	expect(third.queryByText("€70k–€85k")).toBeNull();
});

test("locations are hidden by default, and the choice survives reopening the app", async () => {
	const first = await openTab();
	expect(first.queryByText("Lisbon")).toBeNull();
	expect(first.getByTestId("application-row-paid").props.accessibilityValue?.text).toBeUndefined();
	await fireEvent.press(await first.findByText("Show location"));
	expect(await first.findByText("Lisbon")).toBeTruthy();
	expect(first.getByTestId("application-row-paid").props.accessibilityValue.text).toBe("Location, Lisbon");
	await first.unmount();

	const second = await openTab();
	await second.findByText("Hide location");
	expect(await second.findByText("Lisbon")).toBeTruthy();
	await fireEvent.press(second.getByText("Hide location"));
	await second.findByText("Show location");
	expect(second.queryByText("Lisbon")).toBeNull();
	await second.unmount();

	const third = await openTab();
	await third.findByText("Show location");
	expect(third.queryByText("Lisbon")).toBeNull();
});
