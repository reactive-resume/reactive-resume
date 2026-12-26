// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";

const context = vi.hoisted(() => ({
	query: vi.fn(),
	params: {} as { resumeId?: string; coverLetterId?: string },
	search: {} as { applicationId?: string },
	letter: null as { id: string; sourceApplicationId: string | null } | null,
	resume: null as { id: string; applicationId?: string | null } | null,
	applications: [
		{ id: "job-a", company: "Lumen", resumeId: "shared", coverLetterId: "letter-a" },
		{ id: "job-b", company: "Orbit", resumeId: "shared", coverLetterId: "letter-b" },
	],
}));
vi.mock("@tanstack/react-router", () => ({
	useParams: () => context.params,
	useSearch: () => context.search,
	Link: ({
		to,
		search = {},
		children,
		...props
	}: {
		to: string;
		search?: { applicationId?: string };
		children?: ReactNode;
	}) => (
		<a {...props} href={to + (search.applicationId ? `?applicationId=${search.applicationId}` : "")}>
			{children}
		</a>
	),
}));
vi.mock("@/features/applications/queries", () => ({
	useDocumentApplications: (id?: string, resumeId?: string) => {
		context.query(id, resumeId);
		return id ? context.applications : undefined;
	},
}));
vi.mock("@/features/letters/store", () => ({
	useLetterEditorStore: (select: (state: { letter: typeof context.letter }) => unknown) =>
		select({ letter: context.letter }),
}));
vi.mock("@/features/resume/builder/draft", () => ({
	useResumeStore: (select: (state: { resume: typeof context.resume }) => unknown) => select({ resume: context.resume }),
}));
const { BackLink } = await import("./chrome");
afterEach(cleanup);
it.each([
	{
		name: "resume opened from an application",
		params: { resumeId: "shared" },
		search: { applicationId: "job-b" },
		company: "Orbit",
		href: "/dashboard/applications?applicationId=job-b",
	},
	{
		name: "cover letter opened from an application",
		params: { coverLetterId: "letter-a" },
		search: { applicationId: "job-a" },
		company: "Lumen",
		href: "/dashboard/applications?applicationId=job-a",
	},
	{
		name: "linked resume opened from Documents",
		params: { resumeId: "shared" },
		search: {},
		company: null,
		href: "/dashboard/documents",
	},
	{
		name: "linked cover letter opened from Documents",
		params: { coverLetterId: "letter-a" },
		search: {},
		company: null,
		href: "/dashboard/documents",
	},
	{
		name: "application that does not own the document",
		params: { coverLetterId: "letter-a" },
		search: { applicationId: "job-b" },
		company: null,
		href: "/dashboard/documents",
	},
])("$name: back goes to $href", ({ params, search, company, href }) => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	context.params = params;
	context.search = search;
	// A stored link between the open document and a job must not steal navigation.
	context.letter = { id: "letter-a", sourceApplicationId: "job-a" };
	context.resume = { id: "shared", applicationId: "job-a" };
	render(<BackLink />);
	expect(context.query).toHaveBeenLastCalledWith(
		search.applicationId,
		search.applicationId ? params.resumeId : undefined,
	);
	expect(screen.getByRole("link", { name: company ? `Back to ${company}` : "Back to documents" })).toHaveAttribute(
		"href",
		href,
	);
});
