import { expect, it } from "vite-plus/test";
import itemLabelCatalog from "./item-label-catalog.json";
import { formatPositionWithEmploymentType, formatSchoolWithEducationMode } from "./item-labels";

it("prints the employment type after the position, or alone without one", () => {
	expect(formatPositionWithEmploymentType({ position: "Engineer", employmentType: "full-time" }, "en-US")).toBe(
		"Engineer • Full-time",
	);
	expect(formatPositionWithEmploymentType({ position: " ", employmentType: "part-time" }, "en-US")).toBe("Part-time");
	expect(formatPositionWithEmploymentType({ position: "Engineer", employmentType: "" }, "en-US")).toBe("Engineer");
	// Items saved before the field existed, before they are parsed.
	expect(formatPositionWithEmploymentType({ position: "Engineer" }, "en-US")).toBe("Engineer");
});

it("prints the study mode after the school in the resume's locale", () => {
	const catalogs: Record<string, Record<string, string>> = itemLabelCatalog;
	const locale = Object.keys(catalogs).find((key) => catalogs[key]?.Remote !== "Remote") ?? "en-US";
	const remote = catalogs[locale]?.Remote ?? "Remote";

	expect(formatSchoolWithEducationMode({ school: "Open University", educationMode: "remote" }, locale)).toBe(
		`Open University • ${remote}`,
	);
	expect(formatSchoolWithEducationMode({ school: "Open University", educationMode: "e-learning" }, "xx-XX")).toBe(
		"Open University • E-learning",
	);
	expect(formatSchoolWithEducationMode({ school: "Open University", educationMode: "" }, "en-US")).toBe(
		"Open University",
	);
});
