import { it, expect } from "vite-plus/test";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { createResumePdfFile } from "../server";
import { repairEmbeddedFonts } from "./embedded-fonts";

it("skips a source font whose name records extend beyond its table", async () => {
	const nameOffset = 28;
	const source = new Uint8Array(nameOffset + 6);
	const font = new DataView(source.buffer);
	font.setUint32(0, 0x00010000); // TrueType
	font.setUint16(4, 1); // One table directory entry
	font.setUint32(12, 0x6e616d65); // name
	font.setUint32(20, nameOffset);
	font.setUint32(24, 6);
	font.setUint16(nameOffset + 2, 2); // Two name records, with no bytes for either
	font.setUint16(nameOffset + 4, 30); // String storage would start after both records

	const document = await PDFDocument.create();
	const pdf = await document.save();
	expect(await repairEmbeddedFonts(pdf, [source])).toBe(pdf);
});

it(
	"exports Lato subsets with valid font checksums, character maps, and hinting limits",
	{ timeout: 60_000 },
	async () => {
		const data = structuredClone(defaultResumeData);
		data.picture.hidden = true;
		data.basics.name = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
		data.summary.content = "<p>abcdefghijklmnopqrstuvwxyz 0123456789</p>";
		data.metadata.layout.pages = [{ fullWidth: true, main: ["summary"], sidebar: [] }];
		data.metadata.typography.heading.fontFamily = "Lato";
		data.metadata.typography.body.fontFamily = "Lato";

		const file = await createResumePdfFile({ data, filename: "resume.pdf" });
		const document = await PDFDocument.load(await file.arrayBuffer());
		const fonts = document.context.enumerateIndirectObjects().flatMap(([, object]) => {
			if (!(object instanceof PDFDict) || !object.get(PDFName.of("FontName"))?.toString().startsWith("/Lato"))
				return [];
			const stream = object.lookup(PDFName.of("FontFile2"));
			return stream instanceof PDFRawStream ? [decodePDFRawStream(stream).decode()] : [];
		});
		expect(fonts).toHaveLength(2);
		for (const bytes of fonts) {
			const font = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
			let checksum = 0;
			for (let at = 0; at < bytes.length; at += 4) checksum = (checksum + font.getUint32(at)) >>> 0;
			expect(checksum).toBe(0xb1b0afba);

			const tables = new Map<string, number>();
			for (let index = 0; index < font.getUint16(4); index++) {
				const record = 12 + index * 16;
				tables.set(String.fromCharCode(...bytes.subarray(record, record + 4)), font.getUint32(record + 8));
			}
			const maxp = tables.get("maxp");
			const cmapOffset = tables.get("cmap");
			if (maxp === undefined || cmapOffset === undefined)
				throw new Error("The exported font is missing a required table.");
			expect(font.getUint16(maxp + 14)).toBe(2); // Lato uses the twilight zone.
			expect(font.getUint16(maxp + 24)).toBeGreaterThan(64);
			expect(font.getUint16(maxp + 26)).toBeGreaterThan(0);

			const cmap = cmapOffset + 12;
			const subtableEnd = cmap + font.getUint16(cmap + 2);
			const segments = font.getUint16(cmap + 6) / 2;
			for (let index = 0; index < segments; index++) {
				const rangeOffset = cmap + 16 + segments * 6 + index * 2;
				const offset = font.getUint16(rangeOffset);
				if (offset === 0) continue;
				const endCode = font.getUint16(cmap + 14 + index * 2);
				const startCode = font.getUint16(cmap + 16 + segments * 2 + index * 2);
				expect(rangeOffset + offset + (endCode - startCode + 1) * 2).toBeLessThanOrEqual(subtableEnd);
			}
		}
	},
);
