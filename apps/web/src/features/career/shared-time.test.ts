// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { useCareerTime } from "./shared";

vi.mock("@lingui/react", async (importOriginal) => ({
	...(await importOriginal<typeof import("@lingui/react")>()),
	useLingui: () => ({ i18n: { locale: "en-US" } }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useRouteContext: () => ({ session: { user: { timezone: "UTC" } } }),
}));

const now = new Date("2026-03-10T12:00:00Z");
const relative = (ms: number) => renderHook(useCareerTime).result.current.relative(new Date(now.getTime() + ms), now);

it("names the next unit once the rounded value reaches it", () => {
	expect(relative(23 * 3_600_000 + 40 * 60_000)).toBe("Tomorrow");
	expect(relative(59 * 60_000 + 50_000)).toBe("In 1 hour");
	expect(relative(-(59 * 60_000 + 50_000))).toBe("1 hour ago");
});

it("does not call a time later or earlier today tomorrow or yesterday", () => {
	const start = new Date("2026-03-10T00:05:00Z");
	const end = new Date("2026-03-10T23:50:00Z");
	const { relative } = renderHook(useCareerTime).result.current;
	expect(relative(end, start)).toBe("In 24 hours");
	expect(relative(start, end)).toBe("24 hours ago");
});

it("keeps the unit while the rounded value is below the next one", () => {
	expect(relative(23 * 3_600_000)).toBe("In 23 hours");
	expect(relative(59 * 60_000)).toBe("In 59 minutes");
	expect(relative(-40 * 3_600_000)).toBe("2 days ago");
});
