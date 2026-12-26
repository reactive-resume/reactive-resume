import { expect, it } from "vite-plus/test";
import { formatFileSize, getDefaultFileName, getExportFileName, sanitizeFileName } from "./file";

it.each([
	["李明", "李明-Resume"],
	["José Álvarez", "José-Álvarez-Resume"],
])("names a resume from its full name: %s", (name, filename) => {
	expect(getDefaultFileName({ name: "acme-tailored-v3", slug: "acme", data: { basics: { name } } })).toBe(filename);
});

it("names a cover letter from its sender and keeps the document name as the fallback", () => {
	expect(
		getDefaultFileName({ name: "acme-tailored-v3", slug: "acme", data: { basics: { name: "李明" } } }, "cover-letter"),
	).toBe("李明-Cover-Letter");
	expect(getDefaultFileName({ name: "Long resume", slug: "long", data: { basics: { name: "" } } })).toBe("Long-resume");
});

it.each(["///", " \t ", "\u202e"])("uses the slug when the document name sanitizes to nothing: %j", (name) => {
	const source = { name, slug: "jordan-resume", data: { basics: { name: "" } } };
	expect(getDefaultFileName(source)).toBe("jordan-resume");
	expect(getDefaultFileName(source, "cover-letter")).toBe("jordan-resume-Cover-Letter");
});

it("removes traversal, separators, control characters and header punctuation", () => {
	expect(sanitizeFileName("../../etc/passwd")).toBe("etcpasswd");
	expect(sanitizeFileName("..\\..\\windows\\evil")).toBe("windowsevil");
	expect(sanitizeFileName("a\r\nb\u0000c")).toBe("abc");
	expect(sanitizeFileName('a"b<c>d:e|f?g*h')).toBe("abcdefgh");
	expect(sanitizeFileName("\u202e李明-Resume.pdf")).toBe("李明-Resume.pdf");
});

it("names the file in the resume's own language", () => {
	const data = (locale: string) => ({ basics: { name: "Layla Haddad" }, metadata: { page: { locale } } });
	expect(getDefaultFileName({ name: "", data: data("de-DE") })).toBe("Layla-Haddad-Lebenslauf");
	expect(getDefaultFileName({ name: "", data: data("de-DE") }, "cover-letter")).toBe("Layla-Haddad-Anschreiben");
	expect(getDefaultFileName({ name: "", data: data("en-US") })).toBe("Layla-Haddad-Resume");
	// A locale without a translation keeps the English word.
	expect(getDefaultFileName({ name: "", data: data("xx-XX") })).toBe("Layla-Haddad-Resume");
});

it("names downloads after the saved file name, falling back to the generated one", () => {
	const source = (fileName?: string) => ({
		name: "",
		data: { basics: { name: "Jordan Lee" }, metadata: { fileName } },
	});
	expect(getExportFileName(source("Jordan-Acme"))).toBe("Jordan-Acme");
	expect(getExportFileName(source(" Jordan/Acme? "))).toBe("JordanAcme");
	expect(getExportFileName(source(""))).toBe("Jordan-Lee-Resume");
	expect(getExportFileName(source())).toBe("Jordan-Lee-Resume");
	expect(getExportFileName(source("..."))).toBe("Jordan-Lee-Resume");
	expect(getExportFileName(source("Jordan-Acme"), "cover-letter")).toBe("Jordan-Lee-Cover-Letter");
});

it.each([
	[0, "1 kB"],
	[999_499, "999 kB"],
	[999_500, "1 MB"],
	[999_999, "1 MB"],
	[1_000_000, "1 MB"],
	[1_540_000, "1.5 MB"],
])("formats %i bytes as %s without a four-digit kB figure", (bytes, expected) => {
	expect(formatFileSize(bytes, "en")).toBe(expected);
});
