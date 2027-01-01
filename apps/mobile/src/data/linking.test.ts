jest.mock("@lingui/core", () => ({ i18n: { locale: "en-US" } }));
jest.mock("@reactive-resume/utils/string", () => ({ fnv1a: () => 42 }));
jest.mock("expo-secure-store", () => ({
	getItemAsync: async () => null,
	setItemAsync: async () => {},
	deleteItemAsync: async () => {},
}));
jest.mock("expo-network", () => ({
	getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: true }),
}));
jest.mock("expo-web-browser", () => ({
	dismissAuthSession: jest.fn(),
	openBrowserAsync: jest.fn(),
}));
jest.mock("expo-auth-session", () => ({}));
jest.mock("@/auth/oauth", () => ({
	appScheme: () => "me.rxresu",
}));
jest.mock("@/auth/session", () => ({
	getServer: () => "https://rxresu.me",
	restoreSession: async () => {},
	signIn: async () => true,
	getAccountScope: () => null,
}));
jest.mock("@/dev/haptics-link", () => ({
	applyHapticsLink: (path: string) => path.includes("/dev/haptics"),
}));
import { redirectSystemPath as nativeRedirectSystemPath } from "../../app/+native-intent";
import { parseDeepLink, redirectSystemPath } from "./linking";

const callback = "me.rxresu:///auth/native-callback?code=abc&state=xyz";

test("recognizes OAuth callbacks in the custom scheme, path and app link forms", () => {
	expect(parseDeepLink(callback, "https://rxresu.me")).toEqual({ kind: "callback" });
	expect(parseDeepLink("/auth/native-callback?code=abc", "")).toEqual({ kind: "callback" });
	expect(parseDeepLink("https://rxresu.me/auth/native-callback?code=abc", "")).toEqual({ kind: "callback" });
	expect(parseDeepLink("https://resume.example.org/auth/native-callback?code=abc", "")).toBeNull();
	expect(parseDeepLink("me.rxresu:///builder/abc", "https://rxresu.me")).toEqual({
		kind: "target",
		server: null,
		href: "/builder/abc",
		public: false,
	});
});

test("redirectSystemPath sends no navigation for an OAuth callback", async () => {
	expect(await redirectSystemPath({ path: callback, initial: true })).toBeNull();
	expect(await redirectSystemPath({ path: "/auth/native-callback?code=abc", initial: false })).toBeNull();
});

test("the native-intent hook sends no navigation for an OAuth callback", () => {
	expect(nativeRedirectSystemPath({ path: callback, initial: true })).toBeNull();
	expect(nativeRedirectSystemPath({ path: "/auth/native-callback?code=abc", initial: false })).toBeNull();
});

test("keeps other system links and haptics behavior", () => {
	expect(nativeRedirectSystemPath({ path: "/builder/abc", initial: false })).toBe("/builder/abc");
	expect(nativeRedirectSystemPath({ path: "me.rxresu:///dev/haptics?overlay=1", initial: false })).toBeNull();
});
