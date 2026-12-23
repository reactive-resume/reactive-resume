// A resume can specify any language tag, including private-use variants. Keep room for the supported
// languages without retaining every tag ever submitted to a long-lived server.
const MAX_LOCALES = 64;

export function byLocale<T>(create: (locale: string) => T) {
	const cache = new Map<string, T>();
	return (locale: string) => {
		const cached = cache.get(locale);
		if (cached !== undefined) return cached;

		const value = create(locale);
		if (locale.length > 128) return value;
		if (cache.size >= MAX_LOCALES) {
			const oldest = cache.keys().next().value;
			if (oldest !== undefined) cache.delete(oldest);
		}
		cache.set(locale, value);
		return value;
	};
}
