import { expect, it } from "vite-plus/test";
import { STANDARD_RPC_JSON_SERIALIZER_BUILT_IN_TYPES as types, StandardRPCJsonSerializer } from "@orpc/client/standard";

// Guard the wire compatibility of the scalar and date fast paths in patches/@orpc__client.
it("preserves the paths of special values and attachments next to plain JSON fields", () => {
	const serializer = new StandardRPCJsonSerializer();
	const file = new Blob(["sample"]);
	const date = new Date("2026-10-01T00:00:00.000Z");
	const item = { id: "one", count: 0, active: false, label: null, date, values: ["", undefined, Number.NaN, file] };
	const [json, meta, maps, blobs] = serializer.serialize([item]);
	expect(meta).toEqual([
		[types.DATE, 0, "date"],
		[types.UNDEFINED, 0, "values", 1],
		[types.NAN, 0, "values", 2],
	]);
	expect(maps).toEqual([[0, "values", 3]]);
	expect(blobs).toEqual([file]);
	expect(serializer.deserialize(JSON.parse(JSON.stringify(json)), meta, maps, () => file)).toEqual([item]);
});

it("keeps date and attachment paths independent when appending to a caller's path", () => {
	const serializer = new StandardRPCJsonSerializer();
	const path = ["response", 3];
	Object.freeze(path);
	const file = new Blob(["attachment"]);
	const [json, meta, maps, blobs] = serializer.serialize(
		{ entries: [new Date(0), { date: new Date(Number.NaN), file }] },
		path,
	);
	expect(json).toEqual({ entries: ["1970-01-01T00:00:00.000Z", { date: null, file }] });
	expect(meta).toEqual([
		[types.DATE, "response", 3, "entries", 0],
		[types.DATE, "response", 3, "entries", 1, "date"],
	]);
	expect(maps).toEqual([["response", 3, "entries", 1, "file"]]);
	expect(blobs).toEqual([file]);
});

it("gives registered serializers first refusal on scalar and date fields and array entries", () => {
	const serializer = new StandardRPCJsonSerializer({
		customJsonSerializers: [
			{ type: 20, condition: (value) => value === "local", serialize: () => "wire", deserialize: () => "local" },
			{ type: 21, condition: (value) => value instanceof Date, serialize: () => 0, deserialize: () => new Date(0) },
		],
	});
	const input = { name: "local", list: ["local", "plain", new Date(0)] };
	const [json, meta] = serializer.serialize(input);
	expect(json).toEqual({ name: "wire", list: ["wire", "plain", 0] });
	expect(serializer.deserialize(json, meta)).toEqual(input);
});
