// Date.toJSON runs before a replacer. Only copy branches that contain dates. Most resume
// fields, text and arrays can go straight to JSON.stringify (or from JSON.parse to the client).
function transform(value: unknown, reading: boolean): unknown {
	if (!value || typeof value !== "object") return value;
	if (value instanceof Date) return reading ? value : { $date: value.toISOString() };
	if (Array.isArray(value)) {
		let copy: unknown[] | undefined;
		for (let i = 0; i < value.length; i++) {
			const next = transform(value[i], reading);
			if (next !== value[i]) (copy ??= value.slice())[i] = next;
		}
		return copy ?? value;
	}

	const fields = value as Record<string, unknown>;
	const keys = Object.keys(fields);
	if (reading && keys.length === 1 && keys[0] === "$date" && typeof fields.$date === "string")
		return new Date(fields.$date);
	let copy: Record<string, unknown> | undefined;
	for (const key of keys) {
		const next = transform(fields[key], reading);
		if (next !== fields[key]) (copy ??= { ...fields })[key] = next;
	}
	return copy ?? fields;
}

export const encode = (value: unknown) => transform(value, false);
export const decode = (value: unknown) => transform(value, true);
