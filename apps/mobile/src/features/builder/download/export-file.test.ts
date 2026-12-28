let mockScope = "first";
let mockFixture = false;
let mockSession = "signed-in";
const mockExportRequest = jest.fn();
jest.mock("@/api/client", () => ({ rest: (...args: unknown[]) => mockExportRequest(...args) }));
jest.mock("@/data/fixtures", () => ({ isFake: () => mockFixture }));
jest.mock("@/auth/session", () => ({ getAccountScope: () => mockScope, getSession: () => ({ status: mockSession }) }));
jest.mock("@reactive-resume/utils/file", () => ({ sanitizeFileName: (value: string) => value }));
jest.mock("uuid", () => ({ validate: () => false, v5: () => "test", v7: () => "test" }));
jest.mock("@/render/page-renderer", () => ({ pageRenderer: { render: jest.fn() } }));
jest.mock("@/data/client", () => ({ dataClient: { coverLetters: { getById: jest.fn() } } }));
jest.mock("@/i18n/catalog", () => ({ loadCatalog: async () => ({ messages: {} }) }));
jest.mock("expo-file-system", () => ({
	Directory: Object.assign(
		jest.fn(() => ({ create: jest.fn() })),
		{ pickDirectoryAsync: jest.fn() },
	),
	File: jest.fn(),
	Paths: { cache: "file:///cache" },
}));
jest.mock("expo-sharing", () => ({ shareAsync: jest.fn() }));
import { Directory, File } from "expo-file-system";
import { copyCoverLetterStyle } from "@reactive-resume/resume/cover-letter";
import { coverLetterSchema } from "@reactive-resume/schema/cover-letter/data";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { deliverExports, prepareExport } from "./export-file";
import { dataClient } from "@/data/client";

test("two-file export picks one folder and writes both files", async () => {
	const createFile = jest.fn((name: string) => ({ uri: `file:///selected/${name}` }));
	jest.mocked(Directory.pickDirectoryAsync).mockResolvedValue({ createFile } as unknown as Directory);
	const resume = { name: "Resume.pdf", type: "application/pdf", copy: jest.fn() } as unknown as File;
	const letter = { name: "Letter.pdf", type: "application/pdf", copy: jest.fn() } as unknown as File;
	await deliverExports([resume, letter], true);
	expect(Directory.pickDirectoryAsync).toHaveBeenCalledTimes(1);
	expect(resume.copy).toHaveBeenCalledWith({ uri: "file:///selected/Resume.pdf" }, { overwrite: true });
	expect(letter.copy).toHaveBeenCalledWith({ uri: "file:///selected/Letter.pdf" }, { overwrite: true });
});
test("a cancelled folder picker never claims or writes a saved file", async () => {
	jest.mocked(Directory.pickDirectoryAsync).mockRejectedValue(new Error("cancelled"));
	const copy = jest.fn();
	await expect(
		deliverExports([{ name: "Resume.pdf", type: "application/pdf", copy } as unknown as File], true),
	).rejects.toThrow("cancelled");
	expect(copy).not.toHaveBeenCalled();
});

const senderBasics = () => {
	const sender = structuredClone(defaultResumeData);
	Object.assign(sender.basics, {
		name: "Ada Lovelace",
		headline: "Analytical Engineer",
		email: "ada@example.com",
		phone: "+44 1234 567890",
		location: "London",
		website: { url: "https://example.com", label: "Portfolio" },
		customFields: [{ id: "social", icon: "link", text: "Ada on GitHub", link: "https://github.com/example" }],
	});
	return sender;
};

const structuredLetter = (
	style = copyCoverLetterStyle(senderBasics()),
	links: { senderLinked?: boolean; designLinked?: boolean; sourceResumeId?: string | null } = {},
) =>
	coverLetterSchema.parse({
		id: "letter-1",
		name: "Engine letter",
		recipient: "",
		content: "<p>I build analytical engines.</p>",
		greeting: null,
		signOff: null,
		layout: "structured",
		recipientName: "Dana Reyes",
		recipientCompany: "Acme Corp",
		letterDate: "2026-12-18",
		style,
		sourceResumeId: links.sourceResumeId ?? null,
		sourceApplicationId: null,
		senderLinked: links.senderLinked ?? false,
		designLinked: links.designLinked ?? false,
		isLocked: false,
		revision: 1,
		createdAt: new Date(0),
		updatedAt: new Date(0),
	});

const captureMarkdown = async (document: Parameters<typeof prepareExport>[0]) => {
	const written: string[] = [];
	jest.mocked(File).mockImplementation(() => ({ write: (text: string) => written.push(text) }) as unknown as File);
	await prepareExport(document, "letter", "md", "Engine letter");
	expect(written).toHaveLength(1);
	const [text] = written;
	if (text === undefined) throw new Error("Missing exported Markdown");
	return text;
};

describe("editable exports", () => {
	const bytes = Uint8Array.from([0x50, 0x4b, 3, 4, 5, 6]);
	const write = jest.fn();
	beforeEach(() => {
		mockExportRequest.mockReset().mockResolvedValue({ ok: true, arrayBuffer: async () => bytes.buffer });
		write.mockReset();
		jest.mocked(File).mockImplementation(() => ({ write }) as unknown as File);
	});
	afterEach(() => {
		mockScope = "first";
		mockFixture = false;
		mockSession = "signed-in";
	});

	test.each(["docx", "odt"] as const)("downloads %s bytes and localizes the saved letter greeting", async (format) => {
		await prepareExport(structuredLetter(), "letter", format, "Letter");
		const [path, options, scope] = mockExportRequest.mock.lastCall ?? [];
		const url = new URL(path, "https://example.org");
		expect(url.pathname).toBe(`/cover-letters/letter-1/exports/${format}`);
		expect(url.searchParams.get("words[greeting]")).toBe("Dear {name},");
		expect(options.signal.aborted).toBe(false);
		expect(scope).toBe("first");
		expect(write).toHaveBeenCalledWith(bytes);
	});

	test("escapes resume IDs and never writes a web page as a Word file", async () => {
		const resume = { id: "a/b", data: defaultResumeData } as Parameters<typeof prepareExport>[0];
		mockExportRequest.mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([60, 33, 68]).buffer });
		await expect(prepareExport(resume, "resume", "docx", "Resume")).rejects.toThrow("Invalid office document");
		expect(mockExportRequest.mock.calls[0]?.[0]).toBe("/resumes/a%2Fb/exports/docx");
		expect(write).not.toHaveBeenCalled();
	});

	test("does not deliver a response that arrived after switching accounts", async () => {
		mockExportRequest.mockResolvedValue({
			ok: true,
			arrayBuffer: async () => {
				mockScope = "second";
				return bytes.buffer;
			},
		});
		await expect(prepareExport(structuredLetter(), "letter", "odt", "Letter")).rejects.toThrow("account changed");
		expect(write).not.toHaveBeenCalled();
	});

	test("guest and storyboard documents stay off the network", async () => {
		mockSession = "guest";
		await expect(prepareExport(structuredLetter(), "letter", "docx", "Letter")).rejects.toThrow("signed-in");
		mockSession = "signed-in";
		mockFixture = true;
		await expect(prepareExport(structuredLetter(), "letter", "odt", "Letter")).rejects.toThrow("signed-in");
		expect(mockExportRequest).not.toHaveBeenCalled();
	});
});

test("a letter's Markdown export composes like the other formats: sender, recipient, greeting, body, sign-off", async () => {
	const letter = structuredLetter();
	jest.mocked(dataClient.coverLetters.getById).mockResolvedValue(letter);
	const text = await captureMarkdown(letter);
	expect(dataClient.coverLetters.getById).toHaveBeenCalledWith({ id: "letter-1" }, { signal: expect.any(AbortSignal) });
	for (const value of [
		"# Ada Lovelace",
		"_Analytical Engineer_",
		"ada@example.com",
		"+44 1234 567890",
		"London",
		"Portfolio",
		"Ada on GitHub",
		"Dana Reyes",
		"Acme Corp",
		"December 18, 2026",
		"Dear Dana,",
		"I build analytical engines.",
		"Kind regards,",
	]) {
		expect(text).toContain(value);
	}
	const order = ["# Ada Lovelace", "Dana Reyes", "Dear Dana,", "I build analytical engines.", "Kind regards,"];
	for (let index = 1; index < order.length; index++) {
		expect(text.indexOf(order[index - 1] ?? "")).toBeLessThan(text.indexOf(order[index] ?? ""));
	}
});

test("a linked letter's Markdown export takes the server's read, so a linked sender is never stale", async () => {
	// A linked sender comes live from the source resume: the server resolves it on every read, and the
	// letter's own revision does not move when the resume changes.
	const stale = structuredLetter(copyCoverLetterStyle(senderBasics()), {
		senderLinked: true,
		sourceResumeId: "resume-1",
	});
	const freshStyle = copyCoverLetterStyle(senderBasics());
	freshStyle.basics.name = "Grace Hopper";
	const fresh = structuredLetter(freshStyle, { senderLinked: true, sourceResumeId: "resume-1" });
	jest.mocked(dataClient.coverLetters.getById).mockResolvedValue(fresh);
	const text = await captureMarkdown(stale);
	expect(text).toContain("# Grace Hopper");
	expect(text).not.toContain("Ada Lovelace");
});

test("a linked letter's Markdown export keeps the draft's sender while it points at another resume", async () => {
	// The picker changes the draft's source resume before the save lands: the saved letter still resolves
	// the previous resume, whose sender is not this letter's sender.
	const draft = structuredLetter(copyCoverLetterStyle(senderBasics()), {
		senderLinked: true,
		sourceResumeId: "resume-2",
	});
	const freshStyle = copyCoverLetterStyle(senderBasics());
	freshStyle.basics.name = "Grace Hopper";
	jest
		.mocked(dataClient.coverLetters.getById)
		.mockResolvedValue(structuredLetter(freshStyle, { senderLinked: true, sourceResumeId: "resume-1" }));
	const text = await captureMarkdown(draft);
	expect(text).toContain("# Ada Lovelace");
	expect(text).not.toContain("Grace Hopper");
});

test("a letter that owns its sender keeps it even when the saved letter is linked", async () => {
	const draft = structuredLetter();
	const freshStyle = copyCoverLetterStyle(senderBasics());
	freshStyle.basics.name = "Grace Hopper";
	jest
		.mocked(dataClient.coverLetters.getById)
		.mockResolvedValue(structuredLetter(freshStyle, { senderLinked: true, sourceResumeId: "resume-1" }));
	const text = await captureMarkdown(draft);
	expect(text).toContain("# Ada Lovelace");
	expect(text).not.toContain("Grace Hopper");
});

test("a letter's Markdown export keeps this device's text, not the saved copy", async () => {
	// The draft holds an edit the user has not saved: the export is the letter they are writing.
	const draft = structuredLetter();
	draft.content = "<p>What I typed and have not saved.</p>";
	const saved = structuredLetter();
	saved.content = "<p>The copy on the server.</p>";
	jest.mocked(dataClient.coverLetters.getById).mockResolvedValue(saved);
	const text = await captureMarkdown(draft);
	expect(text).toContain("What I typed and have not saved.");
	expect(text).not.toContain("The copy on the server.");
});

test("a letter that owns its sender keeps this device's sender, not the saved copy", async () => {
	const draft = structuredLetter();
	const savedStyle = copyCoverLetterStyle(senderBasics());
	savedStyle.basics.name = "Grace Hopper";
	jest.mocked(dataClient.coverLetters.getById).mockResolvedValue(structuredLetter(savedStyle));
	const text = await captureMarkdown(draft);
	expect(text).toContain("# Ada Lovelace");
	expect(text).not.toContain("Grace Hopper");
});

test("a letter's Markdown export falls back to the draft when the read fails", async () => {
	const letter = structuredLetter();
	jest.mocked(dataClient.coverLetters.getById).mockRejectedValue(new Error("offline"));
	const text = await captureMarkdown(letter);
	expect(text).toContain("# Ada Lovelace");
	expect(text).toContain("Dana Reyes");
});

test("a letter's Markdown export falls back to the draft when the read never answers", async () => {
	jest.useFakeTimers();
	try {
		const letter = structuredLetter();
		jest.mocked(dataClient.coverLetters.getById).mockReturnValue(new Promise(() => {}));
		const pending = captureMarkdown(letter);
		await jest.advanceTimersByTimeAsync(10_000);
		const text = await pending;
		// The deadline also cancels the read, so repeated exports leave nothing pending.
		const signal = jest.mocked(dataClient.coverLetters.getById).mock.calls.at(-1)?.[1]?.signal;
		expect(signal?.aborted).toBe(true);
		expect(text).toContain("# Ada Lovelace");
		expect(text).toContain("Dana Reyes");
	} finally {
		jest.clearAllTimers();
		jest.useRealTimers();
	}
});

test("an account switch during a linked letter read cancels export", async () => {
	const document = structuredLetter(copyCoverLetterStyle(senderBasics()), {
		senderLinked: true,
		sourceResumeId: "resume-1",
	});
	jest.mocked(dataClient.coverLetters.getById).mockImplementationOnce(async () => {
		mockScope = "second";
		return document;
	});
	try {
		await expect(prepareExport(document, "letter", "pdf", "Test")).rejects.toThrow("account changed");
	} finally {
		mockScope = "first";
	}
});
