import type { CompileWorkerContext, CompileWorkerRequest, CompileWorkerResponse } from "./protocol";
import type { StylesheetSource } from "@reactive-resume/schema/resume/stylesheet";

type Pending<T> = {
	resolve(value: T): void;
	reject(error: Error): void;
};

export function createCompileWorkerClient() {
	const worker = new Worker(new URL("./stylesheet.worker.ts", import.meta.url), {
		type: "module",
		name: "semantic-css-compiler",
	});
	const pending = new Map<number, Pending<CompileWorkerResponse>>();
	let previousContext: CompileWorkerContext | undefined;
	let latestRequestId = 0;

	const onMessage = ({ data }: MessageEvent<unknown>) => {
		const response = data as CompileWorkerResponse;
		if (response?.type !== "compile_result") return;
		const request = pending.get(response.requestId);
		if (!request) return;
		pending.delete(response.requestId);
		// The editor ignores responses after the corresponding effect has been cleaned up.
		request.resolve(response);
	};
	const onError = (event: ErrorEvent) => {
		previousContext = undefined;
		const error = new Error(event.message || "Stylesheet compiler worker failed to load.");
		for (const request of pending.values()) request.reject(error);
		pending.clear();
	};
	worker.addEventListener("message", onMessage);
	worker.addEventListener("error", onError);

	return {
		compile(source: StylesheetSource, context: CompileWorkerContext): Promise<CompileWorkerResponse> {
			const requestId = ++latestRequestId;
			const request: CompileWorkerRequest = { type: "compile", requestId, source };
			// Messages to this editor's dedicated worker are processed in order.
			if (context !== previousContext) request.context = context;
			return new Promise((resolve, reject) => {
				worker.postMessage(request);
				previousContext = context;
				pending.set(requestId, { resolve, reject });
			});
		},
		destroy() {
			previousContext = undefined;
			worker.removeEventListener("message", onMessage);
			worker.removeEventListener("error", onError);
			worker.terminate();
			for (const request of pending.values()) request.reject(new Error("Stylesheet compiler worker was terminated."));
			pending.clear();
		},
	};
}
