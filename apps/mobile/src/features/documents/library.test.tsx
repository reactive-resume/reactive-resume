import { fireEvent, waitFor } from "@testing-library/react-native";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Slot } from "expo-router";
import { renderRouter } from "expo-router/testing-library";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { LibraryScreen } from "./library";

const mockRows = Array.from({ length: 250 }, (_, index) => ({
	id: String(index),
	name: `Resume ${index}`,
	type: "resume",
	editedAt: new Date(0),
	updatedAt: new Date(0),
}));
const mockRender = jest.fn();
const mockArchive = jest.fn(async () => ({ archived: true }));
jest.mock("@/auth/session", () => ({ getAccountScope: () => "test" }));
jest.mock("@/data", () => ({
	useDataBackend: () => ({ scope: "test", backend: { kind: "real" } }),
	useDocuments: (input?: { trashed?: boolean }) => ({ data: input?.trashed ? [] : mockRows }),
	useAccount: () => ({ data: { name: "Test" } }),
	useArchive: () => ({ data: [] }),
	useDocumentActions: () => ({}),
	archive: (...args: []) => mockArchive(...args),
}));
jest.mock("@/render/page-renderer", () => ({ pageRenderer: { render: () => mockRender() } }));
jest.mock("expo-sqlite/kv-store", () => ({ __esModule: true, default: {} }));
jest.mock("@/ui/Dock", () => ({ DockScene: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("react-native-safe-area-context", () => ({
	...jest.requireActual("react-native-safe-area-context"),
	useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

test("large libraries mount a window without rendering PDFs and batch actions stay accessible", async () => {
	const client = new QueryClient();
	const invalidate = jest.spyOn(client, "invalidateQueries");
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
	const view = await renderRouter({ _layout: Root, index: LibraryScreen });
	await view.findByTestId("document-0");
	expect(view.queryByTestId("document-249")).toBeNull();
	expect(view.getAllByTestId(/^document-\d+$/).length).toBeLessThan(50);
	expect(mockRender).not.toHaveBeenCalled();
	await fireEvent.press(view.getByText("Select"));
	await fireEvent.press(view.getByRole("checkbox", { name: "Resume 0", checked: false }));
	await fireEvent.press(view.getByRole("checkbox", { name: "Resume 1" }));
	expect(view.getByRole("checkbox", { name: "Resume 0", checked: true })).toBeTruthy();
	await fireEvent.press(view.getByLabelText("Archive"));
	await waitFor(() => expect(mockArchive).toHaveBeenCalledTimes(2));
	expect(invalidate).toHaveBeenCalledTimes(1);
	expect(view.queryByRole("checkbox", { name: "Resume 0" })).toBeNull();
	expect(mockRender).not.toHaveBeenCalled();
});
