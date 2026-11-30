import { invokeFake, seed, selectRealData } from "./fixtures";

afterEach(() => selectRealData());

// The storyboard follows the server's Archive contract, so its flows reproduce the same refusals and conflicts.
it("moves a letter's revision on for each archive change and refuses edits while archived", async () => {
	seed("storyboard");
	const ref = { type: "letter", id: "letter-0" } as const;
	const revision = async () =>
		((await invokeFake("coverLetters.getById", { id: ref.id })) as { revision: number }).revision;
	const before = await revision();

	await expect(invokeFake("documents.archive", ref)).resolves.toEqual({ archived: true });
	await expect(invokeFake("documents.archive", ref)).resolves.toEqual({ archived: false });
	await expect(invokeFake("coverLetters.getById", { id: ref.id })).rejects.toThrow();
	await expect(invokeFake("documents.rename", { ...ref, name: "Renamed" })).rejects.toThrow("archived");

	await invokeFake("documents.unarchive", ref);
	// Archive and Unarchive each moved it on once; the repeated archive didn't.
	expect(await revision()).toBe(before + 2);
	await expect(
		invokeFake("coverLetters.update", { id: ref.id, expectedRevision: before, name: "Stale" }),
	).rejects.toThrow();
});
