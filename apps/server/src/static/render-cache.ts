type Limits<T> = {
	entries: number;
	bytes: number;
	/** A Worker can reuse finished data but another invocation cannot own its downloads. */
	sharePending?: boolean;
	/** Return undefined for a partial render that should be retried on the next visit. */
	size: (value: T) => number | undefined;
};

/**
 * Share identical work, keep only completed output, and evict the least recently used results
 * one at a time. Rendered pages can contain inline images, so a count limit alone isn't enough.
 * Callers must check visibility and redact the document before looking up its content key.
 */
export function createRenderCache<T>({ entries, bytes, size, sharePending = true }: Limits<T>) {
	const ready = new Map<string, { value: T; weight: number }>();
	const pending = sharePending ? new Map<string, Promise<T>>() : undefined;
	let used = 0;
	return (key: string, render: () => Promise<T>): T | Promise<T> => {
		const hit = ready.get(key);
		if (hit) {
			ready.delete(key);
			ready.set(key, hit);
			return hit.value;
		}
		const running = pending?.get(key);
		if (running) return running;

		const task = render()
			.then((value) => {
				const weight = size(value);
				if (weight === undefined || weight > bytes || ready.has(key)) return value;
				for (const [oldest, entry] of ready) {
					if (ready.size < entries && used + weight <= bytes) break;
					ready.delete(oldest);
					used -= entry.weight;
				}
				ready.set(key, { value, weight });
				used += weight;
				return value;
			})
			.finally(() => pending?.delete(key));
		pending?.set(key, task);
		return task;
	};
}
