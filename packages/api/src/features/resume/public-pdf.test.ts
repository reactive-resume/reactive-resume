import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ORPCError } from "@orpc/server";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { createPublicResumePdf } from "./public-pdf";

// The real lookup query, run against a stand-in `pg` client that records the SQL and returns `rows`.
const pg = vi.hoisted(() => ({
	queries: [] as { text: string; params: unknown[] }[],
	rows: [] as unknown[][],
	liveRows: [] as unknown[][],
}));
vi.mock("@reactive-resume/db/client", async () => {
	const { drizzle } = await import("drizzle-orm/node-postgres");
	const client = {
		query: ({ text }: { text: string }, params: unknown[]) => {
			pg.queries.push({ text, params });
			return Promise.resolve({ rows: pg.rows });
		},
	};
	const db = drizzle({ client: client as never });
	db.transaction = (async (callback: (tx: never) => Promise<unknown>) =>
		callback({
			select: () => ({
				from: () => ({ where: () => ({ limit: async () => pg.liveRows }) }),
			}),
		} as never)) as typeof db.transaction;
	return { db };
});

const mocks = vi.hoisted(() => ({
	hasResumeAccess: vi.fn(),
	resolveAuthentication: vi.fn(),
	consume: vi.fn(),
	renderPdf: vi.fn(),
	files: new Map<string, Uint8Array>(),
}));
vi.mock("./access", () => ({ hasResumeAccess: mocks.hasResumeAccess }));
vi.mock("../documents/ownership", () => ({ lockUser: vi.fn() }));
vi.mock("../../context", () => ({ resolveAuthenticationFromRequestHeaders: mocks.resolveAuthentication }));
vi.mock("./public-render-rate-limit", () => ({ publicRenderRateLimiter: { consume: mocks.consume } }));
vi.mock("@reactive-resume/pdf/server", () => ({ createResumePdfFile: mocks.renderPdf }));
// Storage that keeps files in memory, so tests never write to the local data folder.
vi.mock("../storage", () => ({
	getStorageService: () => ({
		list: async (prefix: string) => [...mocks.files.keys()].filter((key) => key.startsWith(prefix)),
		read: async (key: string) => {
			const data = mocks.files.get(key);
			return data ? { data, size: data.byteLength, lastModified: new Date() } : null;
		},
		write: async ({ key, data }: { key: string; data: Uint8Array }) => void mocks.files.set(key, data),
		delete: async (key: string) => mocks.files.delete(key),
	}),
}));

const requestHeaders = new Headers({ "x-forwarded-for": "203.0.113.7" });
const input = {
	username: "jane",
	slug: "resume",
	requestHeaders,
	trustedClient: "203.0.113.9",
};

const buildResume = (overrides: Partial<{ isPublic: boolean; passwordHash: string | null }> = {}) => ({
	id: "resume-1",
	userId: "owner-1",
	data: structuredClone(defaultResumeData),
	isPublic: overrides.isPublic ?? true,
	passwordHash: overrides.passwordHash ?? null,
});

/** Makes the lookup query return `resume`. */
const found = (resume: ReturnType<typeof buildResume>) => {
	// Columns in select order: id, userId, data, isPublic, hideContactDetails, showDownloadButtons, password, allowWordDownload.
	pg.rows = [[resume.id, resume.userId, resume.data, resume.isPublic, false, true, resume.passwordHash, false]];
	pg.liveRows = [[resume.id]];
	return resume;
};

describe("createPublicResumePdf", () => {
	beforeEach(() => {
		pg.queries = [];
		pg.rows = [];
		pg.liveRows = [];
		mocks.files.clear();
		mocks.consume.mockReset();
		mocks.resolveAuthentication.mockReset().mockResolvedValue(undefined);
		mocks.hasResumeAccess.mockReset().mockReturnValue(false);
		mocks.renderPdf.mockReset().mockResolvedValue(new File(["%PDF"], "resume.pdf", { type: "application/pdf" }));
	});

	it("authorizes private and password-protected resumes before budget or render", async () => {
		found(buildResume({ isPublic: false }));
		await expect(createPublicResumePdf(input)).rejects.toMatchObject({ code: "NOT_FOUND" });

		found(buildResume({ passwordHash: "hash" }));
		await expect(createPublicResumePdf(input)).rejects.toMatchObject({ code: "NEED_PASSWORD" });
		expect(mocks.consume).not.toHaveBeenCalled();
		expect(mocks.renderPdf).not.toHaveBeenCalled();
	});

	it.each([true, false])("exempts the owner from the password gate (public: %s)", async (isPublic) => {
		found(buildResume({ isPublic, passwordHash: "hash" }));
		mocks.resolveAuthentication.mockResolvedValue({ user: { id: "owner-1" }, permissions: ["read"] });

		await expect(createPublicResumePdf(input)).resolves.toMatchObject({ filename: "Resume.pdf" });
		expect(mocks.renderPdf).toHaveBeenCalledOnce();
		expect(mocks.hasResumeAccess).not.toHaveBeenCalled();
	});

	it.each([
		{ isPublic: true, code: "NEED_PASSWORD" },
		{ isPublic: false, code: "NOT_FOUND" },
	])("rejects authenticated non-owners with $code", async ({ isPublic, code }) => {
		found(buildResume({ isPublic, passwordHash: "hash" }));
		mocks.resolveAuthentication.mockResolvedValue({ user: { id: "other-user" }, permissions: ["read"] });

		await expect(createPublicResumePdf(input)).rejects.toMatchObject({ code });
		expect(mocks.consume).not.toHaveBeenCalled();
		expect(mocks.renderPdf).not.toHaveBeenCalled();
	});

	it("requires read permission before exempting the owner", async () => {
		found(buildResume({ passwordHash: "hash" }));
		mocks.resolveAuthentication.mockResolvedValue({ user: { id: "owner-1" }, permissions: ["write"] });

		await expect(createPublicResumePdf(input)).rejects.toMatchObject({ code: "NEED_PASSWORD" });
		expect(mocks.renderPdf).not.toHaveBeenCalled();
	});

	it("does not look in Trash, so a trashed resume's link stops serving its PDF", async () => {
		await expect(createPublicResumePdf(input)).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(pg.queries.at(-1)?.text).toContain('"resume"."trashed_at" is null');
	});

	it("matches renamed slugs via resumeSlugRedirect and returns rendered PDF", async () => {
		const resume = buildResume();
		resume.data.basics.name = "Ada Lovelace";
		found(resume);

		const result = await createPublicResumePdf({ ...input, slug: "old-slug" });

		const [query] = pg.queries;
		expect(query?.text).toContain('"resume_slug_redirect"');
		expect(query?.text).toContain('"resume_slug_redirect"."expires_at" > now()');
		expect(query?.text).toContain('"resume_slug_redirect"."user_id" = "resume"."user_id"');
		// A current username, then a current slug, wins over a released username or a previous slug.
		expect(query?.text).toContain('order by "user"."username" = $5 desc, "resume"."slug" = $6 desc');
		expect(query?.params[0]).toBe("old-slug");
		expect(query?.params[1]).toBe("old-slug");
		expect(query?.params[2]).toBe("jane");
		expect(query?.params[3]).toBe("jane");
		expect(query?.params[5]).toBe("old-slug");
		expect(mocks.consume).toHaveBeenCalledWith({ trustedClient: input.trustedClient, resumeId: resume.id });
		expect(mocks.renderPdf).toHaveBeenCalledWith(
			expect.objectContaining({ data: resume.data, filename: "Ada-Lovelace-Resume.pdf" }),
		);
		expect(result.filename).toBe("Ada-Lovelace-Resume.pdf");
		expect(result.body).toBeInstanceOf(File);
	});

	it("names the public PDF with the generated name, never the author's private download name", async () => {
		const resume = buildResume();
		resume.data.basics.name = "Ada Lovelace";
		resume.data.metadata.fileName = "Ada-Acme-final";
		found(resume);

		const result = await createPublicResumePdf(input);

		expect(result.filename).toBe("Ada-Lovelace-Resume.pdf");
		expect(mocks.renderPdf).toHaveBeenCalledWith(expect.objectContaining({ filename: "Ada-Lovelace-Resume.pdf" }));
	});

	it("names the public PDF from the resume's full name instead of its public slug", async () => {
		const resume = buildResume();
		resume.data.basics.name = "李明";
		found(resume);

		const result = await createPublicResumePdf({ ...input, slug: "untitled-resume" });

		expect(result.filename).toBe("李明-Resume.pdf");
		expect(mocks.renderPdf).toHaveBeenCalledWith(
			expect.objectContaining({ data: resume.data, filename: "李明-Resume.pdf" }),
		);
	});

	it("requires password when downloading via renamed slug", async () => {
		found(buildResume({ passwordHash: "hash" }));

		await expect(createPublicResumePdf({ ...input, slug: "old-slug" })).rejects.toMatchObject({
			code: "NEED_PASSWORD",
			data: { username: "jane", slug: "old-slug" },
		});
	});

	it("rejects with NOT_FOUND when redirect or resume does not exist", async () => {
		await expect(createPublicResumePdf({ ...input, slug: "missing-slug" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
	});

	it("renders on demand with canonical public stylesheet source", async () => {
		const resume = buildResume();
		resume.data.basics.name = "Ada Lovelace";
		resume.data.metadata.stylesheet = {
			mode: "semantic",
			source: { languageVersion: 1, text: "@version 1;\nname { color: blue; }\n" },
		};
		found(resume);

		const result = await createPublicResumePdf(input);

		expect(result.filename).toBe("Ada-Lovelace-Resume.pdf");
		expect(mocks.consume).toHaveBeenCalledWith({ trustedClient: input.trustedClient, resumeId: resume.id });
		expect(mocks.renderPdf).toHaveBeenCalledWith(
			expect.objectContaining({ data: resume.data, filename: "Ada-Lovelace-Resume.pdf" }),
		);
	});

	it("does not publish a cache file when deletion wins before cache publication", async () => {
		found(buildResume());
		pg.liveRows = [];

		const result = await createPublicResumePdf(input);

		expect(await result.body?.text()).toBe("%PDF");
		expect(mocks.files.size).toBe(0);
	});

	it("checks each visitor, then shares a cold render even while the first budget check is pending", async () => {
		found(buildResume());
		const gate = Promise.withResolvers<void>();
		mocks.consume.mockReturnValue(gate.promise);
		const visitors = Array.from({ length: 8 }, (_, index) =>
			createPublicResumePdf({ ...input, trustedClient: `192.0.2.${index + 1}` }),
		);
		await vi.waitFor(() => expect(mocks.consume).toHaveBeenCalled());
		gate.resolve();
		const files = await Promise.all(visitors);
		expect(mocks.resolveAuthentication).toHaveBeenCalledTimes(visitors.length);
		expect(mocks.renderPdf).toHaveBeenCalledOnce();
		expect(mocks.consume).toHaveBeenCalledOnce();
		expect(await Promise.all(files.map((file) => file.body?.text()))).toEqual(Array.from({ length: 8 }, () => "%PDF"));
	});

	it("keeps a quota denial local to its visitor and lets a waiting visitor render", async () => {
		found(buildResume());
		const gate = Promise.withResolvers<void>();
		mocks.consume.mockReturnValueOnce(gate.promise);
		const denied = createPublicResumePdf(input);
		await vi.waitFor(() => expect(mocks.consume).toHaveBeenCalledOnce());
		const other = createPublicResumePdf({ ...input, trustedClient: "192.0.2.35" });
		await vi.waitFor(() => expect(mocks.resolveAuthentication).toHaveBeenCalledTimes(2));
		gate.reject(new ORPCError("RATE_LIMIT_EXCEEDED", { status: 429 }));
		await expect(denied).rejects.toMatchObject({ status: 429 });
		expect(await (await other).body?.text()).toBe("%PDF");
		expect(mocks.consume).toHaveBeenLastCalledWith({ trustedClient: "192.0.2.35", resumeId: "resume-1" });
		expect(mocks.renderPdf).toHaveBeenCalledOnce();
	});

	it("clears a failed render so the next visit can retry", async () => {
		found(buildResume());
		mocks.renderPdf.mockRejectedValueOnce(new Error("Font offline"));
		await expect(createPublicResumePdf(input)).rejects.toThrow("Font offline");
		expect(await (await createPublicResumePdf(input)).body?.text()).toBe("%PDF");
		expect(mocks.renderPdf).toHaveBeenCalledTimes(2);
	});

	it("renders a resume once per version: repeat visits get the stored file without spending the render budget", async () => {
		const resume = found(buildResume());

		await createPublicResumePdf(input);
		const again = await createPublicResumePdf(input);

		expect(await again.body?.text()).toBe("%PDF");
		expect(mocks.renderPdf).toHaveBeenCalledTimes(1);
		expect(mocks.consume).toHaveBeenCalledTimes(1);
		const [first] = mocks.files.keys();
		expect(first).toMatch(/^uploads\/owner-1\/pdfs\/resume-1\/v2\/pdf-[0-9a-f]+\.pdf$/);

		// An edit renders the new version and drops the old file.
		resume.data.basics.name = "Ada Lovelace";
		await createPublicResumePdf(input);
		expect(mocks.renderPdf).toHaveBeenCalledTimes(2);
		expect([...mocks.files.keys()]).toHaveLength(1);
		expect(mocks.files.has(first ?? "")).toBe(false);
	});

	it("preserves other deployments' cached PDFs when publishing a new export", async () => {
		const resume = found(buildResume());
		const legacyHash = createHash("sha256").update(JSON.stringify(resume.data)).digest("hex").slice(0, 32);
		const folder = "uploads/owner-1/pdfs/resume-1";
		const legacyKey = `${folder}/public-${legacyHash}.pdf`;
		const nextKey = `${folder}/v3/pdf-example.pdf`;
		const olderPdf = new TextEncoder().encode("%PDF from another version");
		mocks.files.set(legacyKey, olderPdf);
		mocks.files.set(nextKey, olderPdf);

		const { body } = await createPublicResumePdf({
			...input,
			requestHeaders: new Headers({ "if-none-match": `"${legacyHash}"` }),
		});

		expect(await body?.text()).toBe("%PDF");
		const [newKey] = [...mocks.files.keys()].filter((key) => key !== legacyKey && key !== nextKey);
		expect(newKey).toMatch(new RegExp(`^${folder}/v2/pdf-[0-9a-f]+\\.pdf$`));
		expect(newKey?.includes("/public-")).toBe(false);
		expect(mocks.files.get(legacyKey)).toBe(olderPdf);
		expect(mocks.files.get(nextKey)).toBe(olderPdf);
	});

	it("confirms a visitor's copy is current only after the access checks pass", async () => {
		found(buildResume({ passwordHash: "hash" }));
		mocks.hasResumeAccess.mockReturnValue(true);
		const { etag } = await createPublicResumePdf(input);
		const conditional = { ...input, requestHeaders: new Headers({ "if-none-match": `W/${etag}, "other"` }) };

		const current = await createPublicResumePdf(conditional);
		expect(current).toMatchObject({ body: null, etag });
		expect(mocks.renderPdf).toHaveBeenCalledTimes(1);

		// Once the password access lapses, knowing the version reveals nothing.
		mocks.hasResumeAccess.mockReturnValue(false);
		await expect(createPublicResumePdf(conditional)).rejects.toMatchObject({ code: "NEED_PASSWORD" });
	});
});
