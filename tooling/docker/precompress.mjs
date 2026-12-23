// The Node static handler negotiates precompressed Brotli and gzip files. Leave requests for the
// same script or WASM engine with no compression work to repeat.
// Usage: node tooling/docker/precompress.mjs apps/web/dist
import { readdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const [root] = process.argv.slice(2);
if (!root) throw new Error("Usage: node tooling/docker/precompress.mjs <directory>");

const asBrotli = promisify(brotliCompress);
const asGzip = promisify(gzip);
// HTML pages aren't here: the server rewrites them per request and compresses them then.
const text = new Set([".css", ".js", ".json", ".mjs", ".svg", ".txt", ".webmanifest", ".xml"]);

const entries = await readdir(root, { recursive: true, withFileTypes: true });
const files = entries
	.filter((entry) => entry.isFile() && (text.has(extname(entry.name)) || extname(entry.name) === ".wasm"))
	.map((entry) => join(entry.parentPath, entry.name));

// Share the iterator so only four inputs and their compression buffers are live at once,
// even when the build has hundreds of chunks and language catalogs.
const pending = files.values();
let brotliBytes = 0;
let gzipBytes = 0;
async function compressNext() {
	for (const file of pending) {
		const data = await readFile(file);
		if (data.byteLength < 1024) continue;

		const [br, gz] = await Promise.all([
			asBrotli(data, {
				params: {
					[constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
					[constants.BROTLI_PARAM_MODE]: text.has(extname(file))
						? constants.BROTLI_MODE_TEXT
						: constants.BROTLI_MODE_GENERIC,
					[constants.BROTLI_PARAM_SIZE_HINT]: data.byteLength,
				},
			}),
			asGzip(data, { level: constants.Z_BEST_COMPRESSION }),
		]);

		if (br.byteLength < data.byteLength) {
			await writeFile(`${file}.br`, br);
			brotliBytes += br.byteLength;
		}
		if (gz.byteLength < data.byteLength) {
			await writeFile(`${file}.gz`, gz);
			gzipBytes += gz.byteLength;
		}
	}
}

await Promise.all(Array.from({ length: 4 }, compressNext));
console.log(
	`Prepared ${(brotliBytes / 1e6).toFixed(1)} MB of Brotli and ${(gzipBytes / 1e6).toFixed(1)} MB of gzip assets.`,
);
