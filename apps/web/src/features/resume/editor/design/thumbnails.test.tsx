// @vitest-environment happy-dom
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { ReactNode } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { useTemplateThumbnail } from "./thumbnails";

const mocks = vi.hoisted(() => ({ pdf: vi.fn(), image: vi.fn(), current: vi.fn() }));
vi.mock("@/features/resume/preview/editor-preview", () => ({ thumbnailPreview: mocks.current }));
vi.mock("@/features/resume/export/pdf-document", () => ({ createResumePdfBlob: mocks.pdf }));
vi.mock("@/features/resume/preview/pdf-thumbnail", () => ({
	createPdfFirstPageImage: mocks.image,
	releaseThumbnailUrls: vi.fn(),
}));

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
	<QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
	client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	mocks.pdf.mockResolvedValue(new Blob(["%PDF"]));
	mocks.image.mockResolvedValue(new Blob(["png"]));
	vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:personal-preview");
	vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
		queueMicrotask(callback);
		return 1;
	});
});

afterEach(() => {
	cleanup();
	client.clear();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("keeps the sample image when only account details are filled, without queuing an empty-body PDF", async () => {
	const data = {
		...defaultResumeData,
		basics: { ...defaultResumeData.basics, name: "Example User", email: "example@example.test" },
	};
	const { result } = renderHook(() => useTemplateThumbnail("onyx", data, true), { wrapper });
	await waitFor(() => expect(result.current.fetchStatus).toBe("idle"));
	expect(result.current.data).toBeUndefined();
	expect(mocks.pdf).not.toHaveBeenCalled();
});

it("borrows the matching editor PDF only for the current template", async () => {
	const active = Promise.resolve(new Blob(["active"]));
	mocks.current.mockReturnValueOnce(active);
	const data = { ...sampleResumeData, metadata: { ...sampleResumeData.metadata, template: "azurill" as const } };
	const { result, rerender } = renderHook(
		(template: "azurill" | "onyx") => useTemplateThumbnail(template, data, true, "document"),
		{ wrapper, initialProps: "azurill" as "azurill" | "onyx" },
	);
	await waitFor(() => expect(result.current.isSuccess).toBe(true));
	expect(mocks.current).toHaveBeenCalledWith("document", data);
	expect(mocks.image.mock.calls[0]?.[0]).toBe(active);
	expect(mocks.pdf).not.toHaveBeenCalled();
	rerender("onyx");
	await waitFor(() => expect(mocks.pdf).toHaveBeenCalledOnce());
	expect(mocks.current).toHaveBeenCalledOnce();
});

it("renders the user's own content, then drops the previous thumbnail when the resume becomes blank", async () => {
	const original = structuredClone(sampleResumeData);
	const { result, rerender } = renderHook(
		({ data }: { data: ResumeData }) => useTemplateThumbnail("rhyhorn", data, true),
		{ wrapper, initialProps: { data: sampleResumeData } },
	);
	await waitFor(() => expect(result.current.data).toBe("blob:personal-preview"));
	expect(mocks.pdf).toHaveBeenCalledWith(
		{
			...sampleResumeData,
			metadata: { ...sampleResumeData.metadata, template: "rhyhorn" },
		},
		undefined,
		{ previewOnly: true },
	);
	expect(sampleResumeData).toEqual(original);
	rerender({ data: defaultResumeData });
	await waitFor(() => expect(result.current.fetchStatus).toBe("idle"));
	expect(result.current.data).toBeUndefined();
	expect(mocks.pdf).toHaveBeenCalledTimes(1);
});

it("renders a visible picture without text, but keeps the sample for hidden content", async () => {
	const data = structuredClone(defaultResumeData);
	data.picture.url = "https://example.com/photo.png";
	data.summary.content = "<p>Hidden summary</p>";
	data.summary.hidden = true;
	const { result, rerender } = renderHook(
		({ data }: { data: ResumeData }) => useTemplateThumbnail("onyx", data, true),
		{ wrapper, initialProps: { data } },
	);
	await waitFor(() => expect(result.current.data).toBe("blob:personal-preview"));
	rerender({ data: { ...data, picture: { ...data.picture, hidden: true } } });
	await waitFor(() => expect(result.current.fetchStatus).toBe("idle"));
	expect(result.current.data).toBeUndefined();
	expect(mocks.pdf).toHaveBeenCalledTimes(1);
});

it("cancels a queued template when it leaves the gallery viewport and resumes on return", async () => {
	const queue: Array<() => void> = [];
	vi.stubGlobal("requestIdleCallback", (callback: () => void) => queue.push(callback));
	const { result, rerender } = renderHook(
		(visible: boolean) => useTemplateThumbnail("onyx", sampleResumeData, visible, "draft"),
		{ wrapper, initialProps: true },
	);
	await waitFor(() => expect(queue).toHaveLength(1));
	rerender(false);
	queue.shift()?.();
	await waitFor(() => expect(client.isFetching()).toBe(0));
	expect(mocks.pdf).not.toHaveBeenCalled();
	rerender(true);
	await waitFor(() => expect(queue).toHaveLength(1));
	queue.shift()?.();
	await waitFor(() => expect(result.current.data).toBe("blob:personal-preview"));
	expect(mocks.pdf).toHaveBeenCalledTimes(1);
});
