jest.mock("immer", () =>
	jest.requireActual(require.resolve("immer").replace(/immer\.legacy-esm\.js$/, "cjs/index.js")),
);
jest.mock("@reactive-resume/utils/string", () => ({ generateId: () => "session" }));
import { createDraftStore, type DraftAdapter } from "./store";
type Document = { id: string; isLocked: boolean; value: string; revision: number };
function environment() {
	const values = new Map<string, string>();
	return {
		storage: {
			getItemSync: (key: string) => values.get(key) ?? null,
			setItemSync: (key: string, value: string) => {
				values.set(key, value);
			},
			removeItemSync: (key: string) => values.delete(key),
			getAllKeysSync: () => [...values.keys()],
		},
		scope: async () => "alex",
		online: () => false,
		focused: () => false,
	};
}
function adapter(document: Document): DraftAdapter<Document, string> {
	return {
		kind: "resume",
		delay: 500,
		read: async () => document,
		data: (row) => row.value,
		withData: (row, value) => ({ ...row, value }),
		version: (row) => row.revision,
		matches: (a, b) => a.value === b.value,
		merge: (_saved, _submitted, current) => current,
		parse: (value) => {
			const row = value as Document;
			if (typeof row?.id !== "string" || typeof row.value !== "string") throw new Error("Invalid document.");
			return row;
		},
		save: async (row) => row,
		copy: async () => {},
		isConflict: () => false,
	};
}
test.each(["letter", "resume"] as const)(
	"a freshly opened %s is ready to export without making an edit",
	async (kind) => {
		const original = { id: "document", isLocked: false, value: "original", revision: 1 };
		const save = jest.fn(async () => original);
		const { store } = createDraftStore({ ...adapter(original), kind, save }, { ...environment(), online: () => true });
		const state = store.getState;
		await state().open(original.id);
		await state().flush();
		expect(state().status).toBe("saved");
		expect(save).not.toHaveBeenCalled();
		await state().close();
		expect(state().status).toBe("idle");
	},
);

test("offline edits export and restore through the same validated draft engine; locks block edits", async () => {
	jest.useFakeTimers();
	const original = { id: "resume", isLocked: false, value: "saved", revision: 1 };
	const first = createDraftStore(adapter(original), environment());
	await first.store.getState().open("resume");
	first.store.getState().update(() => "kept");
	await first.store.getState().flush();
	const bundle = await first.exportPending();
	expect(bundle).toHaveLength(1);
	expect(bundle[0]?.document.value).toBe("kept");
	expect(() => first.validateImport([bundle[0], bundle[0]])).toThrow("Invalid queued draft");
	const restored = createDraftStore(adapter(original), environment());
	await restored.restorePending(JSON.parse(JSON.stringify(bundle)));
	expect((await restored.listPending())[0]?.value).toBe("kept");
	await expect(restored.restorePending(bundle)).rejects.toThrow("Existing changes");
	const locked = createDraftStore(adapter({ ...original, isLocked: true }), environment());
	await locked.store.getState().open("resume");
	locked.store.getState().update(() => "lost");
	expect(locked.store.getState().data).toBe("saved");
	first.suspend();
	restored.suspend();
	locked.suspend();
	jest.clearAllTimers();
	jest.useRealTimers();
});

describe("coalesced editing", () => {
	const original = { id: "resume", isLocked: false, value: "saved", revision: 1 };
	beforeEach(() => {
		jest.useFakeTimers();
	});
	afterEach(() => {
		jest.clearAllTimers();
		jest.useRealTimers();
	});

	test("publishes one consistent snapshot per keystroke and persists each dirty window only once", async () => {
		const env = environment();
		const write = jest.spyOn(env.storage, "setItemSync");
		const draft = createDraftStore(adapter(original), env);
		const state = draft.store.getState;
		await state().open(original.id);
		const snapshots: [string | null, boolean, boolean, string][] = [];
		draft.store.subscribe((s) => snapshots.push([s.data, s.canUndo, s.canRedo, s.status]));
		for (const text of ["a", "ab", "abc"]) {
			state().update(() => text, { coalesceKey: "name" });
			jest.advanceTimersByTime(100);
		}
		expect(snapshots).toEqual(["a", "ab", "abc"].map((text) => [text, true, false, "offline"]));
		expect(write).toHaveBeenCalledTimes(1);
		state().undo();
		expect(snapshots.at(-1)).toEqual(["saved", false, true, "offline"]);
		state().redo();
		expect(snapshots.at(-1)).toEqual(["abc", true, false, "offline"]);
		jest.advanceTimersByTime(800);
		await draft.blur();
		await state().close();
		expect(write).toHaveBeenCalledTimes(2);
		const reopened = createDraftStore(adapter(original), env);
		await reopened.store.getState().open(original.id);
		expect(reopened.store.getState().data).toBe("abc");
	});

	test("retries a failed local write and flushes the newest edit before suspension", async () => {
		const env = environment();
		const write = jest.spyOn(env.storage, "setItemSync").mockImplementationOnce(() => {
			throw new Error("Full");
		});
		const draft = createDraftStore(adapter(original), env);
		const state = draft.store.getState;
		await state().open(original.id);
		state().update(() => "kept");
		jest.advanceTimersByTime(300);
		expect(state().status).toBe("error");
		await draft.blur();
		expect(write).toHaveBeenCalledTimes(2);
		expect(state().status).toBe("offline");
		state().update(() => "last character");
		draft.suspend();
		const reopened = createDraftStore(adapter(original), env);
		await reopened.store.getState().open(original.id);
		expect(reopened.store.getState().data).toBe("last character");
	});

	test("edits during a save persist against its new revision before the next request", async () => {
		const env = { ...environment(), online: () => true };
		const saving = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		const requests: [string, number][] = [];
		const draft = createDraftStore(
			{
				...adapter(original),
				save: async (row, baseline) => {
					requests.push([row.value, baseline.revision]);
					if (requests.length === 1) {
						started.resolve();
						await saving.promise;
					} else throw new Error("Connection lost");
					return { ...row, revision: baseline.revision + 1 };
				},
			},
			env,
		);
		const state = draft.store.getState;
		await state().open(original.id);
		state().update(() => "first");
		const pending = state().flush();
		await started.promise;
		state().update(() => "later");
		jest.advanceTimersByTime(300);
		saving.resolve();
		await pending;
		expect(requests).toEqual([
			["first", 1],
			["later", 2],
		]);
		const restored = createDraftStore(adapter(original), { ...env, online: () => false });
		expect(await restored.exportPending()).toMatchObject([{ document: { value: "later" }, baseline: { revision: 2 } }]);
	});

	test("ordinary edits carry proposal decisions and undo retains metadata", async () => {
		const draft = createDraftStore(adapter(original), environment());
		const state = draft.store.getState;
		await state().open(original.id);
		state().update(() => "accepted", { newStep: true, applied: [{ id: "edit", after: "accepted" }] });
		state().update(() => "typed", { newStep: true });
		state().updateDocument((row) => {
			row.revision = 5;
		});
		expect(await draft.exportPending()).toMatchObject([{ pendingProposalApplications: { edit: "accepted" } }]);
		state().undo();
		expect(state().document).toMatchObject({ value: "accepted", revision: 5 });
		state().undo();
		expect(await draft.exportPending()).toMatchObject([{ pendingProposalApplications: { edit: false } }]);
		state().redo();
		expect(await draft.exportPending()).toMatchObject([{ pendingProposalApplications: { edit: "accepted" } }]);
	});
});
