import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { expect, it } from "vite-plus/test";

it("produces both encodings of static assets and skips small files, HTML and media", async () => {
	const directory = await mkdtemp(join(tmpdir(), "precompress-"));
	try {
		const assets = join(directory, "assets");
		await mkdir(assets);
		const source = Buffer.from("export const value = 1;\n".repeat(100));
		const names = ["a.js", "b.css", "c.mjs", "d.wasm", "e.json", "f.txt"];
		await Promise.all([...names, "index.html", "photo.webp"].map((name) => writeFile(join(assets, name), source)));
		await writeFile(join(assets, "small.js"), source.subarray(0, 1023));

		await promisify(execFile)(process.execPath, [join(import.meta.dirname, "precompress.mjs"), directory]);

		const files = await readdir(assets);
		expect(files).toHaveLength(names.length * 3 + 3);
		for (const name of names) {
			const file = join(assets, name);
			expect(await readFile(file)).toEqual(source);
			expect(brotliDecompressSync(await readFile(`${file}.br`))).toEqual(source);
			expect(gunzipSync(await readFile(`${file}.gz`))).toEqual(source);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
