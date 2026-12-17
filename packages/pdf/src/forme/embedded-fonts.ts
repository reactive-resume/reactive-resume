function tableDirectory(font: DataView) {
	const tables = new Map<number, { record: number; offset: number; length: number }>();
	if (font.byteLength < 12 || font.getUint32(0) !== 0x00010000) return tables;
	const end = 12 + font.getUint16(4) * 16;
	if (end > font.byteLength) return tables;
	for (let record = 12; record < end; record += 16) {
		const offset = font.getUint32(record + 8);
		const length = font.getUint32(record + 12);
		if (offset >= end && offset % 4 === 0 && offset + length <= font.byteLength)
			tables.set(font.getUint32(record), { record, offset, length });
	}
	return tables;
}

const CMAP = 0x636d6170;
const HEAD = 0x68656164;
const MAXP = 0x6d617870;
const NAME = 0x6e616d65;

function postScriptName(font: DataView, tables: ReturnType<typeof tableDirectory>) {
	const table = tables.get(NAME);
	if (!table || table.length < 6) return;
	const { offset, length } = table;
	const recordsEnd = offset + 6 + font.getUint16(offset + 2) * 12;
	const strings = offset + font.getUint16(offset + 4);
	if (recordsEnd > strings || strings > offset + length) return;
	for (let record = offset + 6; record < recordsEnd; record += 12) {
		if (font.getUint16(record) !== 3 || font.getUint16(record + 6) !== 6) continue;
		const size = font.getUint16(record + 8);
		const start = strings + font.getUint16(record + 10);
		if (size % 2 !== 0 || start + size > offset + length) continue;
		let name = "";
		for (let at = start; at < start + size; at += 2) name += String.fromCharCode(font.getUint16(at));
		if (name) return name;
	}
}

function checksum(font: DataView, start: number, length: number) {
	let sum = 0;
	// Forme's TrueType data and table offsets are padded to four bytes.
	for (let at = start; at < start + length; at += 4) sum = (sum + font.getUint32(at)) >>> 0;
	return sum;
}

/** Work around Forme 0.34's TrueType subset writer until the engine fixes its embedded font tables. */
export async function repairEmbeddedFonts(pdf: Uint8Array, sourceFonts: readonly Uint8Array[]) {
	const { ParseSpeeds, PDFDocument, PDFDict, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } =
		await import("pdf-lib");
	// Keep the render responsive on large files without waiting on a timer every 50 objects in a normal resume.
	const document = await PDFDocument.load(pdf, { updateMetadata: false, parseSpeed: ParseSpeeds.Fast });
	const profiles = new Map<string, Uint8Array>();
	for (const bytes of sourceFonts) {
		const font = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const tables = tableDirectory(font);
		const maxp = tables.get(MAXP);
		const name = postScriptName(font, tables);
		if (name && maxp && maxp.length >= 32) profiles.set(name, bytes.subarray(maxp.offset + 6, maxp.offset + 32));
	}

	const fontFile = PDFName.of("FontFile2");
	const repaired = new Set<number>();
	for (const [, object] of document.context.enumerateIndirectObjects()) {
		if (!(object instanceof PDFDict)) continue;
		const ref = object.get(fontFile);
		if (!(ref instanceof PDFRef) || repaired.has(ref.objectNumber)) continue;
		const stream = document.context.lookup(ref);
		if (!(stream instanceof PDFRawStream)) continue;
		const bytes = new Uint8Array(decodePDFRawStream(stream).decode());
		if (!repairTrueTypeSubset(bytes, profiles)) continue;
		document.context.assign(ref, document.context.flateStream(bytes, { Length1: bytes.length }));
		repaired.add(ref.objectNumber);
	}
	return repaired.size
		? document.save({
				addDefaultPage: false,
				updateFieldAppearances: false,
				useObjectStreams: false,
				objectsPerTick: ParseSpeeds.Fast,
			})
		: pdf;
}

function repairTrueTypeSubset(bytes: Uint8Array, profiles: ReadonlyMap<string, Uint8Array>) {
	if (bytes.byteLength % 4 !== 0) return false;
	const font = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tables = tableDirectory(font);
	const head = tables.get(HEAD);
	const cmap = tables.get(CMAP);
	const maxp = tables.get(MAXP);
	if (head?.length !== 56 || !cmap || cmap.length < 36 || maxp?.length !== 32) return false;

	// The writer includes checkSumAdjustment in the head directory checksum, unlike a valid sfnt.
	if (
		font.getUint32(head.offset + 8) === 0 ||
		font.getUint32(head.record + 4) !== checksum(font, head.offset, head.length)
	)
		return false;

	// Forme writes a single Windows BMP cmap and omits the two-byte reserved pad from its format 4 length.
	const subtable = cmap.offset + 12;
	if (
		font.getUint32(cmap.offset) !== 1 ||
		font.getUint32(cmap.offset + 4) !== 0x00030001 ||
		font.getUint32(cmap.offset + 8) !== 12 ||
		font.getUint16(subtable) !== 4
	)
		return false;
	const length = font.getUint16(subtable + 2);
	if (length + 14 > cmap.length || length > 0xfffd) return false;
	font.setUint16(subtable + 2, length + 2);
	font.setUint32(cmap.record + 4, checksum(font, cmap.offset, cmap.length));

	// The copied glyph instructions still need the source face's interpreter limits and outline maxima.
	// Keep the new glyph count and IDs. The source maxima remain upper bounds for the smaller glyph set.
	const name = postScriptName(font, tables);
	const profile = name && profiles.get(name);
	if (profile) {
		bytes.set(profile, maxp.offset + 6);
		font.setUint32(maxp.record + 4, checksum(font, maxp.offset, maxp.length));
	}

	font.setUint32(head.record + 12, 54);
	font.setUint32(head.offset + 8, 0);
	font.setUint32(head.record + 4, checksum(font, head.offset, head.length));
	font.setUint32(head.offset + 8, (0xb1b0afba - checksum(font, 0, font.byteLength)) >>> 0);
	return true;
}
