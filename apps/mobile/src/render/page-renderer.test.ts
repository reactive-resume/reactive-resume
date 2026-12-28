let mockScope: string | null = null;
const mockFiles = new Map<string, string | Uint8Array>();
const pdfResponse = (status = 200) => ({ ok: status === 200, status, arrayBuffer: async () => new ArrayBuffer(4) });
const mockRest = jest.fn(async (_path: string, _init?: unknown) => pdfResponse());
jest.mock("@/auth/session", () => ({ getAccountScope: () => mockScope, getServer: () => "https://example.org" }));
jest.mock("@/api/client", () => ({ rest: (path: string, init?: unknown) => mockRest(path, init) }));
jest.mock("@/data/client", () => ({ dataClient: {} }));
jest.mock("expo/fetch", () => ({ fetch: async () => pdfResponse() }));
const mockRender = jest.fn(async (uri: string, output: string, index: number) => {
	if (!mockFiles.has(uri)) throw new Error("Opened before writing PDF");
	const indices =
		output === "pdf" ? [] : output === "thumbnail" ? [0] : output === "page" ? [Math.min(index, 1)] : [0, 1];
	return {
		pageCount: 2,
		pages: indices.map((page) => {
			const image = uri.replace("document.pdf", output === "thumbnail" ? "thumbnail.png" : `${page}.png`);
			mockFiles.set(image, "png");
			return { index: page, uri: image, width: 595, height: 842 };
		}),
	};
});
jest.mock("../../modules/pdf-pages", () => ({
	pdfPages: { render: (uri: string, output: string, index: number) => mockRender(uri, output, index) },
}));
jest.mock("@/data/fixtures", () => ({ isFake: () => false }));
jest.mock("expo-asset", () => ({ Asset: {} }));
jest.mock("expo-crypto", () => ({
	CryptoDigestAlgorithm: { SHA256: "sha256" },
	digestStringAsync: async (_kind: string, value: string) => encodeURIComponent(value),
}));
jest.mock("expo-file-system", () => {
	const uriOf = (parts: unknown[]) =>
		parts.map((part) => (typeof part === "string" ? part : (part as { uri: string }).uri)).join("/");
	class Directory {
		uri: string;
		constructor(...parts: unknown[]) {
			this.uri = uriOf(parts);
		}
		create() {}
		get name() {
			return this.uri.split("/").pop();
		}
		list() {
			const prefix = this.uri + "/";
			const names = [...mockFiles.keys()]
				.filter((key) => key.startsWith(prefix))
				.map((key) => key.slice(prefix.length).split("/")[0]);
			return [...new Set(names)].map((name) => new Directory(this, name));
		}
		get exists() {
			return [...mockFiles.keys()].some((key) => key.startsWith(this.uri + "/"));
		}
		delete() {
			for (const key of mockFiles.keys()) if (key.startsWith(this.uri + "/")) mockFiles.delete(key);
		}
	}
	class File {
		uri: string;
		constructor(...parts: unknown[]) {
			this.uri = uriOf(parts);
		}
		get exists() {
			return mockFiles.has(this.uri);
		}
		async text() {
			const value = mockFiles.get(this.uri);
			if (typeof value !== "string") throw new Error("No file");
			return value;
		}
		async write(value: string | Uint8Array) {
			await Promise.resolve();
			mockFiles.set(this.uri, value);
		}
		copy(target: File) {
			const value = mockFiles.get(this.uri);
			if (!value) throw new Error("No source");
			mockFiles.set(target.uri, value);
		}
	}
	return { Directory, File, Paths: { cache: "file://cache" } };
});
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { clearRenderCache, pageRenderer } from "./page-renderer";
beforeEach(() => {
	mockScope = null;
	mockRest.mockClear();
	mockRender.mockClear();
	mockFiles.clear();
});
test("signed-out public resume data renders and last good pages remain available offline", async () => {
	await expect(pageRenderer.render({ kind: "resume", id: "private", revision: 1 })).rejects.toThrow("Sign in");
	const request = { kind: "resume" as const, id: "public-resume", revision: 1, public: true, data: defaultResumeData };
	const first = await pageRenderer.render(request);
	expect(first.pageCount).toBe(2);
	mockRest.mockRejectedValueOnce(new Error("Offline"));
	const offline = await pageRenderer.render({ ...request, revision: 2 });
	expect(offline.pdfFile).toBe(first.pdfFile);
	expect(offline.stale).toBe(true);
	expect(offline.revision).toBe(1);
});
test("a render completing after account change cannot return old account's PDF", async () => {
	mockScope = "alex";
	mockRest.mockImplementationOnce(async () => {
		mockScope = "other";
		return pdfResponse();
	});
	await expect(
		pageRenderer.render({ kind: "resume", id: "owned", revision: 1, data: defaultResumeData }),
	).rejects.toThrow("account changed");
});
test("historical previews never fall back to another version's last good PDF", async () => {
	mockScope = "alex";
	const request = {
		kind: "resume" as const,
		id: "history",
		revision: "first",
		data: defaultResumeData,
		snapshot: true,
	};
	await pageRenderer.render(request);
	mockRest.mockRejectedValueOnce(new Error("Offline"));
	await expect(pageRenderer.render({ ...request, revision: "second" })).rejects.toThrow("Offline");
});
test("a server without preview renders shows the saved resume's PDF", async () => {
	mockScope = "alex";
	mockRest.mockResolvedValueOnce(pdfResponse(404));
	const result = await pageRenderer.render({ kind: "resume", id: "draft", revision: 1, data: defaultResumeData });
	expect(mockRest.mock.calls.slice(-2).map(([path]) => path)).toEqual(["/resumes/pdf-renders", "/resumes/draft/pdf"]);
	expect(result).toMatchObject({ pageCount: 2, stale: false });
	expect(result.pages.map((page) => page.uri)).toEqual([
		expect.stringMatching(/0\.png$/),
		expect.stringMatching(/1\.png$/),
	]);
});

const draft = { kind: "resume", id: "draft", revision: "saved", data: defaultResumeData } as const;

test("simultaneous thumbnail, file and page requests share one PDF without rasterizing unused pages", async () => {
	mockScope = "alex";
	const [thumb, duplicate, file, page] = await Promise.all([
		pageRenderer.render({ ...draft, output: "thumbnail", fixture: "page-resume-B1" }),
		pageRenderer.render({ ...draft, output: "thumbnail", fixture: "thumb-resume-B11" }),
		pageRenderer.render({ ...draft, output: "pdf" }),
		pageRenderer.render({ ...draft, output: "page", page: 1 }),
	]);
	expect(thumb.pageCount).toBe(2);
	expect(thumb.pages.map((item) => item.index)).toEqual([0]);
	expect(thumb.pages[0]?.uri).toMatch(/thumbnail.png$/);
	expect(duplicate).toEqual(thumb);
	expect(file.pages).toEqual([]);
	expect(page.pages.map((item) => item.index)).toEqual([1]);
	expect(page.pdfFile).toBe(file.pdfFile);
	expect(mockRest).toHaveBeenCalledTimes(1);
	expect(mockRender.mock.calls.map(([, output, index]) => [output, index])).toEqual([
		["thumbnail", 0],
		["page", 1],
	]);
	const full = await pageRenderer.render({ ...draft, output: "page", page: 0 });
	expect(full.pages[0]?.uri).toMatch(/0\.png$/);
	const small = await pageRenderer.render({ ...draft, output: "thumbnail" });
	expect(small.pages[0]?.uri).toBe(thumb.pages[0]?.uri);
	const all = await pageRenderer.render(draft);
	expect(all.pages.map((item) => item.index)).toEqual([0, 1]);
	expect(mockRest).toHaveBeenCalledTimes(1);
	expect(mockRender).toHaveBeenCalledTimes(3);
});

test("file-only renders validate and count pages, then upgrade offline from the exact cached file", async () => {
	mockScope = "alex";
	const file = await pageRenderer.render({ ...draft, output: "pdf" });
	expect(file).toMatchObject({ pageCount: 2, pages: [] });
	expect(mockRender).toHaveBeenCalledWith(file.pdfFile, "pdf", 0);
	const page = await pageRenderer.render({ ...draft, output: "page", page: 4 });
	expect(page.pages[0]?.index).toBe(1);
	expect(page.stale).toBe(false);
	expect(page.pdfFile).toBe(file.pdfFile);
	mockFiles.delete(page.pages[0]?.uri ?? "");
	await pageRenderer.render({ ...draft, output: "page", page: 1 });
	expect(mockRender).toHaveBeenCalledTimes(3);
	expect(mockRest).toHaveBeenCalledTimes(1);
});

test("different drafts with the same saved revision cannot share output, and exports never fall back", async () => {
	mockScope = "alex";
	const first = await pageRenderer.render(draft);
	const other = structuredClone(defaultResumeData);
	other.basics.name = "Different draft";
	const edited = await pageRenderer.render({ ...draft, data: other });
	expect(edited.pdfFile).not.toBe(first.pdfFile);
	mockRest.mockRejectedValueOnce(new Error("Offline"));
	await expect(pageRenderer.render({ ...draft, revision: "next", output: "pdf" })).rejects.toThrow("Offline");
	mockRest.mockRejectedValueOnce(new Error("Offline"));
	await expect(pageRenderer.render({ ...draft, public: true, revision: "public" })).rejects.toThrow("Offline");
});

test("evicting the account while the native renderer is working cannot resurrect its files", async () => {
	mockScope = "alex";
	mockRender.mockImplementationOnce(async () => {
		await clearRenderCache("alex");
		return { pageCount: 2, pages: [] };
	});
	await expect(pageRenderer.render({ ...draft, output: "pdf" })).rejects.toThrow("account changed");
	expect(mockFiles.size).toBe(0);
});

test("a slow older draft cannot replace the latest offline preview", async () => {
	mockScope = "alex";
	const began = Promise.withResolvers<void>();
	const delayed = Promise.withResolvers<ReturnType<typeof pdfResponse>>();
	mockRest.mockImplementationOnce(() => {
		began.resolve();
		return delayed.promise;
	});
	const older = pageRenderer.render({ ...draft, revision: "first" });
	await began.promise;
	const recent = await pageRenderer.render({ ...draft, revision: "newer" });
	delayed.resolve(pdfResponse());
	await older;
	mockRest.mockRejectedValueOnce(new Error("Offline"));
	const fallback = await pageRenderer.render({ ...draft, revision: "next", output: "page", page: 1 });
	expect(fallback).toMatchObject({ pdfFile: recent.pdfFile, revision: "newer", stale: true });
	expect(fallback.pages.map((page) => page.index)).toEqual([1]);
});

test("a public fallback never reveals fields removed from the latest public data", async () => {
	const resume = { ...draft, public: true };
	const other = structuredClone(defaultResumeData);
	other.basics.name = "Published";
	await pageRenderer.render({ ...resume, data: other });
	mockRest.mockRejectedValueOnce(new Error("Offline"));
	await expect(pageRenderer.render(resume)).rejects.toThrow("Offline");
});

test("hanging requests are aborted at the deadline", async () => {
	jest.useFakeTimers();
	try {
		mockScope = "alex";
		const started = Promise.withResolvers<AbortSignal>();
		mockRest.mockImplementationOnce(async (_path, init) => {
			started.resolve((init as { signal: AbortSignal }).signal);
			return new Promise(() => {});
		});
		const failed = expect(pageRenderer.render(draft)).rejects.toThrow("Couldn't render");
		const signal = await started.promise;
		expect(signal.aborted).toBe(false);
		await jest.advanceTimersByTimeAsync(60_000);
		expect(signal.aborted).toBe(true);
		await failed;
	} finally {
		jest.useRealTimers();
	}
});
