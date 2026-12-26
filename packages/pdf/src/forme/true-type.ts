export function tableDirectory(font: DataView) {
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

export const CMAP = 0x636d6170;
export const HEAD = 0x68656164;
export const MAXP = 0x6d617870;

/**
 * Verify the sorted character codes against every Unicode map the engine could select.
 * For other formats, missing glyphs or invalid offsets keep the whole stack.
 * https://learn.microsoft.com/en-us/typography/opentype/spec/cmap
 */
export function coversCharacters(bytes: Uint8Array, characters: readonly number[]): boolean {
	const font = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tables = tableDirectory(font);
	const cmap = tables.get(CMAP);
	const maxp = tables.get(MAXP);
	if (!cmap || cmap.length < 12 || !maxp || maxp.length < 6 || font.getUint16(cmap.offset) !== 0) return false;
	const glyphs = font.getUint16(maxp.offset + 4);
	const end = cmap.offset + cmap.length;
	const recordsEnd = cmap.offset + 4 + font.getUint16(cmap.offset + 2) * 8;
	// Windows and Unicode records can share a BMP subtable and a full-repertoire subtable.
	if (recordsEnd > end || recordsEnd > cmap.offset + 4 + 4 * 8) return false;
	let bmp: number | undefined;
	let full: number | undefined;
	for (let record = cmap.offset + 4; record < recordsEnd; record += 8) {
		const encoding = font.getUint32(record);
		const offset = cmap.offset + font.getUint32(record + 4);
		if (offset < recordsEnd || offset + 16 > end) return false;
		if (encoding === 0x00000003 || encoding === 0x00030001) {
			if (font.getUint16(offset) !== 4 || (bmp !== undefined && bmp !== offset)) return false;
			bmp = offset;
		} else if (encoding === 0x00000004 || encoding === 0x0003000a) {
			if (font.getUint32(offset) !== 0x000c0000 || (full !== undefined && full !== offset)) return false;
			full = offset;
		} else return false;
	}

	if (full !== undefined) {
		// Format 12 stores groups with consecutive character codes and glyph IDs.
		const length = font.getUint32(full + 4);
		const groups = font.getUint32(full + 12);
		if (full + length > end || length !== 16 + groups * 12 || groups > glyphs) return false;
		let group = full + 16;
		for (const code of characters) {
			while (group < full + length && font.getUint32(group + 4) < code) group += 12;
			if (group === full + length) return false;
			const start = font.getUint32(group);
			const glyph = font.getUint32(group + 8) + code - start;
			if (code < start || !glyph || glyph >= glyphs) return false;
		}
	}
	if (bmp === undefined) return full !== undefined;
	const map = bmp;
	// Format 4 stores four parallel arrays, in increasing character order.
	const limit = map + font.getUint16(map + 2);
	const width = font.getUint16(map + 6);
	const ends = map + 14;
	const starts = ends + width + 2;
	const deltas = starts + width;
	const ranges = deltas + width;
	if (limit > end || !width || width % 2 || ranges + width > limit) return false;

	let segment = 0;
	for (const code of characters) {
		while (segment < width && font.getUint16(ends + segment) < code) segment += 2;
		if (segment === width) return false;
		const start = font.getUint16(starts + segment);
		if (start > code) return false;
		const range = font.getUint16(ranges + segment);
		let id = code;
		if (range) {
			const offset = ranges + segment + range + 2 * (code - start);
			if (range % 2 || offset < ranges + width || offset + 2 > limit) return false;
			id = font.getUint16(offset);
			if (!id) return false;
		}
		const glyph = (id + font.getUint16(deltas + segment)) & 0xffff;
		if (!glyph || glyph >= glyphs) return false;
	}
	return true;
}
