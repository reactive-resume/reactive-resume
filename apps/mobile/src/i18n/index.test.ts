import { act, renderHook, waitFor } from "@testing-library/react-native";
import { getDeviceLocale, i18n, useDeviceLanguage } from "./index";

let mockTag = "en-US";
let mockPreference: string | null = null;
const mockLoad = jest.fn(async (_locale: string) => ({ messages: {} }));
jest.mock("./catalog", () => ({ loadCatalog: (locale: string) => mockLoad(locale) }));
jest.mock("./intl", () => ({ loadInterfaceFormats: jest.fn() }));
jest.mock("react-native/Libraries/Settings/Settings", () => ({ __esModule: true, default: { set: jest.fn() } }));
jest.mock("expo-sqlite/kv-store", () => ({ __esModule: true, default: { getItemSync: () => mockPreference } }));
jest.mock("expo-localization", () => ({
	getLocales: () => [{ languageTag: mockTag }],
	useLocales: () => [{ languageTag: mockTag }],
}));

beforeEach(() => {
	mockTag = "en-US";
	mockPreference = null;
	mockLoad.mockClear();
	i18n.loadAndActivate({ locale: mockTag, messages: {} });
});

test("matches native language tags, retaining the Traditional Chinese script", () => {
	expect(getDeviceLocale([{ languageTag: "zh-Hant-TW" }])).toBe("zh-TW");
	expect(getDeviceLocale([{ languageTag: "zh-HK" }])).toBe("zh-TW");
	expect(getDeviceLocale([{ languageTag: "zh-Hans-CN" }])).toBe("zh-CN");
	expect(getDeviceLocale([{ languageTag: "sr" }])).toBe("sr-SP");
	expect(getDeviceLocale([{ languageTag: "zu-ZA" }, { languageTag: "fr-FR" }])).toBe("fr-FR");
});

test("a native app language change loads only the requested catalog and respects a local override", async () => {
	const view = await renderHook(useDeviceLanguage);
	expect(mockLoad).not.toHaveBeenCalled();
	mockTag = "de-DE";
	await view.rerender({});
	await waitFor(() => expect(i18n.locale).toBe("de-DE"));
	mockPreference = "de-DE";
	mockTag = "es-ES";
	await view.rerender({});
	expect(i18n.locale).toBe("de-DE");
	expect(mockLoad).toHaveBeenCalledTimes(1);
});

test("returning to the original language cancels a catalog that is still loading", async () => {
	const pending = Promise.withResolvers<{ messages: object }>();
	mockLoad.mockImplementationOnce(() => pending.promise);
	const view = await renderHook(useDeviceLanguage);
	mockTag = "fr-FR";
	await view.rerender({});
	expect(mockLoad).toHaveBeenCalledWith("fr-FR");
	mockTag = "en-US";
	await view.rerender({});
	await act(async () => {
		pending.resolve({ messages: {} });
		await pending.promise;
	});
	expect(i18n.locale).toBe("en-US");
});
