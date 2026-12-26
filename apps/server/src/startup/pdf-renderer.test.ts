import { expect, it } from "vite-plus/test";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { createPdfRenderer } from "./pdf-renderer";

it("keeps error causes and each caller's file across the worker boundary", async () => {
	const render = createPdfRenderer(new URL("./fixtures/pdf-worker.mjs", import.meta.url));
	await expect(render({ data: defaultResumeData, filename: "" })).rejects.toMatchObject({
		message: "Missing font",
		cause: "pdf-font-mirror",
	});
	const names = ["Ada", "Grace", "Dorothy"];
	const files = await Promise.all(
		names.map((name) => {
			const data = structuredClone(defaultResumeData);
			data.basics.name = name;
			return render({ data, filename: `${name}.pdf` });
		}),
	);
	for (const [index, file] of files.entries()) {
		expect(file.type).toBe("application/pdf");
		expect(file.name).toBe(`${names[index]}.pdf`);
		expect(await file.text()).toBe(names[index]);
	}
});
