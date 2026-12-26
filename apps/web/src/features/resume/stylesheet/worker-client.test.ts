import type { CompileWorkerContext, CompileWorkerRequest } from "./protocol";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { createCompileWorkerClient } from "./worker-client";

const context: CompileWorkerContext = {
	semanticTree: { key: "resume", kind: "resume", attributes: {}, roles: [], children: [] },
	baseSettings: { ...defaultResumeData.metadata, picture: defaultResumeData.picture },
	pages: [],
};
const source = { languageVersion: 1, text: "section { color: red; }" };

function stubWorker() {
	const requests: CompileWorkerRequest[] = [];
	const events = new EventTarget();
	const terminate = vi.fn();
	vi.stubGlobal(
		"Worker",
		class {
			addEventListener = events.addEventListener.bind(events);
			removeEventListener = events.removeEventListener.bind(events);
			terminate = terminate;
			postMessage(request: CompileWorkerRequest) {
				requests.push(request);
			}
		},
	);
	const reply = (requestId: number) => {
		const data = { type: "compile_result", requestId, ruleCount: 1, diagnostics: [], colorTokens: [] };
		events.dispatchEvent(new MessageEvent("message", { data }));
	};
	return { requests, reply, terminate, events };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

it("reuses context for text changes and sends a fresh tree on a document change", async () => {
	const { requests, reply } = stubWorker();
	const client = createCompileWorkerClient();
	const next = { ...context, semanticTree: { ...context.semanticTree, key: "next" } };
	const first = client.compile(source, context);
	const edit = client.compile({ ...source, text: "" }, context);
	const changed = client.compile(source, next);
	expect(requests.map((request) => request.context)).toEqual([context, undefined, next]);
	reply(2);
	reply(1);
	reply(3);
	expect((await Promise.all([first, edit, changed])).map((result) => result.requestId)).toEqual([1, 2, 3]);
	client.destroy();
});

it("resends the context after errors and settles pending edits on unmount", async () => {
	const { events, requests, terminate } = stubWorker();
	const client = createCompileWorkerClient();
	const failed = client.compile(source, context);
	events.dispatchEvent(new ErrorEvent("error", { message: "failed" }));
	await expect(failed).rejects.toThrow("failed");
	const retry = client.compile(source, context);
	expect(requests[1]?.context).toBe(context);
	client.destroy();
	await expect(retry).rejects.toThrow("terminated");
	expect(terminate).toHaveBeenCalledOnce();
});
