import { cachedBody, loadOnce } from "./cached-body";

/** Public, deployment-constant JSON only. */
export function publicJson(generate: () => unknown, headers: Record<string, string>) {
	const getDocument = loadOnce(async () => cachedBody(JSON.stringify(await generate())));
	return async (request: Request) => {
		const respond = await getDocument();
		return respond(request, new Headers({ "Content-Type": "application/json", ...headers }));
	};
}
