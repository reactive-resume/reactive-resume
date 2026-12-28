import type { ResumeDocument } from "./types";
import { produce } from "immer";
import { syncResumeDates } from "@reactive-resume/schema/resume/dates";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { resumeAdapter } from "./adapters";

jest.mock("immer", () =>
	jest.requireActual(require.resolve("immer").replace(/immer\.legacy-esm\.js$/, "cjs/index.js")),
);
jest.mock("@/data/client", () => ({ dataClient: {} }));
jest.mock("@orpc/client", () => ({ ORPCError: Error }));

function resume() {
	const data = structuredClone(sampleResumeData);
	syncResumeDates(data);
	return { id: "test", name: "Sample", data, tags: [] } as unknown as ResumeDocument;
}

test("editing a company preserves unrelated entries and avoids rebuilding normalized fields", () => {
	const original = resume();
	const next = produce(original.data, (draft) => {
		const first = draft.sections.experience.items[0];
		if (!first) throw new Error("Missing experience");
		first.company = "Changed";
	});
	const updated = resumeAdapter.withData(original, next);
	expect(updated.data).toBe(next);
	expect(updated.data.sections.education).toBe(original.data.sections.education);
	expect(resumeAdapter.matches(updated, original)).toBe(false);
	expect(resumeAdapter.matches(updated, structuredClone(updated))).toBe(true);
	const merged = resumeAdapter.merge({ ...original, isLocked: true }, original, updated);
	expect(merged.data).toBe(next);
	expect(merged.isLocked).toBe(true);
});

test("changing dates, importing legacy text, changing language and undoing match a full date sync", () => {
	const original = resume();
	let document = original;
	function edit(recipe: (draft: ResumeDocument["data"]) => void) {
		const data = produce(document.data, recipe);
		const expected = structuredClone(data);
		syncResumeDates(expected);
		document = resumeAdapter.withData(document, data);
		expect(document.data).toEqual(expected);
	}
	edit((data) => {
		const item = data.sections.experience.items[0];
		if (!item) throw new Error("Missing experience");
		item.dates = { start: "2020-04", end: "2022-03", present: false };
	});
	edit((data) => {
		data.metadata.page.locale = "de-DE";
	});
	edit((data) => {
		data.metadata.page.dateFormat = "numeric";
	});
	edit((data) => {
		data.metadata.page.shortYear = true;
	});
	edit((data) => {
		const item = data.sections.experience.items[0];
		if (!item) throw new Error("Missing experience");
		item.period = "Should be overwritten";
	});
	edit((data) => {
		const item = data.sections.publications.items[0];
		if (!item) throw new Error("Missing publication");
		delete item.dates;
		item.date = "2019";
	});
	expect(resumeAdapter.withData(document, original.data).data).toEqual(original.data);
});
