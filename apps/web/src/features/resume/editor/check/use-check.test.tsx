// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";
import { ResumeChecks, useCheck, useOpenIssueCount } from "./use-check";

const mocks = vi.hoisted(() => ({
	draft: { name: "original" },
	analyze: vi.fn(() => ({ findings: [{}] })),
	issues: vi.fn(() => [{ key: "missing" }]),
}));
vi.mock("@/features/resume/builder/draft", () => ({ useResumeData: () => mocks.draft }));
vi.mock("@reactive-resume/resume/ats", () => ({ lintResumeForAts: mocks.analyze }));
vi.mock("./issues", () => ({ buildIssues: mocks.issues }));

function Reader() {
	const count = useOpenIssueCount();
	const check = useCheck();
	return (
		<span>
			{count} {check?.issues[0]?.key ?? "badge"}
		</span>
	);
}

it("shares one analysis across page overlays, generates details only in Check, and updates on edits", () => {
	const renderEditor = (active: boolean) => (
		<ResumeChecks active={active}>
			<Reader />
			<Reader />
			<Reader />
		</ResumeChecks>
	);
	const view = render(renderEditor(false));
	expect(screen.getAllByText("1 badge")).toHaveLength(3);
	expect(mocks.analyze).toHaveBeenCalledOnce();
	expect(mocks.issues).not.toHaveBeenCalled();

	view.rerender(renderEditor(true));
	expect(screen.getAllByText("1 missing")).toHaveLength(3);
	expect(mocks.analyze).toHaveBeenCalledOnce();
	expect(mocks.issues).toHaveBeenCalledOnce();

	mocks.draft = { name: "edited" };
	mocks.analyze.mockReturnValueOnce({ findings: [] });
	mocks.issues.mockReturnValueOnce([]);
	view.rerender(renderEditor(true));
	expect(screen.getAllByText("0 badge")).toHaveLength(3);
	expect(mocks.analyze).toHaveBeenCalledTimes(2);
	expect(mocks.issues).toHaveBeenCalledTimes(2);
	view.unmount();
});
