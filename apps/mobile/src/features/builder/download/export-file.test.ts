jest.mock("@reactive-resume/utils/file", () => ({ sanitizeFileName: (value: string) => value }));
jest.mock("uuid", () => ({ validate: () => false, v5: () => "test", v7: () => "test" }));
jest.mock("@/render/page-renderer", () => ({ pageRenderer: { render: jest.fn() } }));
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

test("two-file export picks one folder and writes both files", async () => {
	const createFile = jest.fn((name: string) => ({ uri: `file:///selected/${name}` }));
	jest.mocked(Directory.pickDirectoryAsync).mockResolvedValue({ createFile } as unknown as Directory);
	const resume = { name: "Resume.pdf", type: "application/pdf", copy: jest.fn() } as unknown as File;
	const letter = { name: "Letter.pdf", type: "application/pdf", copy: jest.fn() } as unknown as File;
	await deliverExports([resume, letter], true);
	expect(Directory.pickDirectoryAsync).toHaveBeenCalledTimes(1);
	expect(resume.copy).toHaveBeenCalledWith({ uri: "file:///selected/Resume.pdf" });
	expect(letter.copy).toHaveBeenCalledWith({ uri: "file:///selected/Letter.pdf" });
});
test("a cancelled folder picker never claims or writes a saved file", async () => {
	jest.mocked(Directory.pickDirectoryAsync).mockRejectedValue(new Error("cancelled"));
	const copy = jest.fn();
	await expect(
		deliverExports([{ name: "Resume.pdf", type: "application/pdf", copy } as unknown as File], true),
	).rejects.toThrow("cancelled");
	expect(copy).not.toHaveBeenCalled();
});

test("a letter's Markdown export leads with the sender block, like the other formats", async () => {
	const written: string[] = [];
	jest.mocked(File).mockImplementation(() => ({ write: (text: string) => written.push(text) }) as unknown as File);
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
	const letter = coverLetterSchema.parse({
		id: "letter-1",
		name: "Engine letter",
		recipient: "",
		content: "<p>I build analytical engines.</p>",
		greeting: "Dear Dana,",
		signOff: "Kind regards,\nAda Lovelace",
		style: copyCoverLetterStyle(sender),
		sourceResumeId: null,
		sourceApplicationId: null,
		senderLinked: false,
		designLinked: false,
		isLocked: false,
		revision: 1,
		createdAt: new Date(0),
		updatedAt: new Date(0),
	});
	await prepareExport(letter, "letter", "md", "Engine letter");
	expect(written).toHaveLength(1);
	const [text] = written;
	if (text === undefined) throw new Error("Missing exported Markdown");
	expect(text).toContain("# Ada Lovelace");
	expect(text).toContain("_Analytical Engineer_");
	for (const value of ["ada@example.com", "+44 1234 567890", "London", "Portfolio", "Ada on GitHub"]) {
		expect(text).toContain(value);
	}
	expect(text.indexOf("# Ada Lovelace")).toBeLessThan(text.indexOf("Dear Dana,"));
	expect(text.endsWith("I build analytical engines.\n\nKind regards,\nAda Lovelace")).toBe(true);
});
