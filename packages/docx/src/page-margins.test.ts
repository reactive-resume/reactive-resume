import { inflateRawSync } from "node:zlib";
import { expect, it } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { buildDocx } from "./index";

/** Reads word/document.xml through the archive's central directory. */
const documentXml = async (blob: Blob) => {
	const zip = Buffer.from(await blob.arrayBuffer());
	const name = "word/document.xml";
	const entry = zip.lastIndexOf(name) - 46;
	expect(zip.readUInt32LE(entry)).toBe(0x02014b50);
	const local = zip.readUInt32LE(entry + 42);
	const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
	const bytes = zip.subarray(start, start + zip.readUInt32LE(entry + 20));
	return (zip.readUInt16LE(entry + 10) === 0 ? bytes : inflateRawSync(bytes)).toString("utf8");
};

it("sets each page margin from the resume's sides", async () => {
	const data = structuredClone(sampleResumeData);
	Object.assign(data.metadata.page, { marginX: 16, marginY: 18, marginTop: 36, marginLeft: 72 });
	const margins = /<w:pgMar [^>]+>/.exec(await documentXml(await buildDocx(data)))?.[0];
	for (const side of ['top="720"', 'right="320"', 'bottom="360"', 'left="1440"'])
		expect(margins).toContain(`w:${side}`);
});
