import { describe, expect, it } from "vite-plus/test";
import { parseReactiveResumeV4JSON } from "./reactive-resume-v4-json";

// Minimal v4 resume JSON to use as base in all tests.
// V4 layout is Array<Array<string[]>>: [ [mainColumn, sidebarColumn] ]
function makeV4Base(overrides: Record<string, unknown> = {}) {
	return {
		basics: {
			name: "Jane Doe",
			headline: "",
			email: "jane@example.com",
			phone: "",
			location: "",
			url: { label: "", href: "" },
			customFields: [],
			picture: {
				url: "",
				size: 64,
				aspectRatio: 1,
				borderRadius: 0,
				effects: { hidden: false, border: false, grayscale: false },
			},
		},
		sections: {
			summary: { name: "Summary", columns: 1, separateLinks: false, visible: false, id: "summary", content: "" },
			awards: { name: "Awards", columns: 1, separateLinks: false, visible: false, id: "awards", items: [] },
			certifications: {
				name: "Certifications",
				columns: 1,
				separateLinks: false,
				visible: false,
				id: "certifications",
				items: [],
			},
			education: {
				name: "Education",
				columns: 1,
				separateLinks: false,
				visible: false,
				id: "education",
				items: [],
			},
			experience: {
				name: "Experience",
				columns: 1,
				separateLinks: false,
				visible: false,
				id: "experience",
				items: [],
			},
			volunteer: {
				name: "Volunteer",
				columns: 1,
				separateLinks: false,
				visible: false,
				id: "volunteer",
				items: [],
			},
			interests: {
				name: "Interests",
				columns: 1,
				separateLinks: false,
				visible: false,
				id: "interests",
				items: [],
			},
			languages: {
				name: "Languages",
				columns: 1,
				separateLinks: false,
				visible: false,
				id: "languages",
				items: [],
			},
			profiles: {
				name: "Profiles",
				columns: 1,
				separateLinks: false,
				visible: false,
				id: "profiles",
				items: [],
			},
			projects: {
				name: "Projects",
				columns: 1,
				separateLinks: false,
				visible: false,
				id: "projects",
				items: [],
			},
			publications: {
				name: "Publications",
				columns: 1,
				separateLinks: false,
				visible: false,
				id: "publications",
				items: [],
			},
			references: {
				name: "References",
				columns: 1,
				separateLinks: false,
				visible: false,
				id: "references",
				items: [],
			},
			skills: { name: "Skills", columns: 1, separateLinks: false, visible: false, id: "skills", items: [] },
			...overrides,
		},
		metadata: {
			template: "onyx",
			layout: [[["experience", "education"], ["skills"]]],
			css: { value: "", visible: false },
			page: { margin: 14, format: "a4" as const, options: { breakLine: false, pageNumbers: false } },
			theme: { background: "#ffffff", text: "#000000", primary: "#dc2626" },
			typography: {
				font: { family: "IBM Plex Serif", subset: "latin", variants: ["regular"], size: 14.67 },
				lineHeight: 1.5,
				hideIcons: false,
				underlineLinks: false,
			},
			notes: "",
		},
	};
}

describe("parseReactiveResumeV4JSON – hand-edited values", () => {
	it("imports the file when plain-text fields hold numbers, null or a single keyword string", () => {
		const base = makeV4Base({
			projects: {
				items: [
					{ id: "p1", name: "CLI", description: 2024, summary: "<p>Built it</p>", keywords: "Go, Rust" },
					{ id: "p2", name: "App", description: null, summary: null, keywords: ["", "Go", null, " "] },
				],
			},
			volunteer: { items: [{ id: "v1", organization: "Org", position: 7, summary: "" }] },
		});
		const v4 = { ...base, basics: { ...base.basics, customFields: [{ id: "c1", icon: "", name: "Age", value: 30 }] } };

		const result = parseReactiveResumeV4JSON(JSON.stringify(v4));
		expect(result.sections.projects.items.map((item) => item.description)).toEqual([
			"<p>2024</p>\n<p>Built it</p>\n<p>Go, Rust</p>",
			"<p>Go</p>",
		]);
		expect(result.sections.volunteer.items[0]?.description).toBe("<p>7</p>");
		expect(result.basics.customFields[0]?.text).toBe("Age: 30");
	});

	it("keeps the text of a custom field that starts with a URL but isn't one", () => {
		const base = makeV4Base();
		const value = "https://a.example.com and https://b.example.com";
		const v4 = { ...base, basics: { ...base.basics, customFields: [{ id: "c1", icon: "", name: "Sites", value }] } };

		const result = parseReactiveResumeV4JSON(JSON.stringify(v4));
		expect(result.basics.customFields[0]).toMatchObject({ text: `Sites: ${value}`, link: "" });
	});
});

// ─── Bug #2726-A: Custom section items without a name ("description-only") ───

describe("parseReactiveResumeV4JSON – custom section description-only items", () => {
	it.each(["", "<p></p>"])(
		"puts description in the body (not the title) when name is empty and summary is %j",
		(summary) => {
			const v4 = makeV4Base({
				custom: {
					techstack: {
						name: "Tech Stack",
						columns: 1,
						separateLinks: false,
						visible: true,
						id: "techstack",
						items: [
							{
								id: "item-1",
								visible: true,
								// A description-only item: v4 exports the empty name and summary too
								name: "",
								description: "React, TypeScript & GraphQL",
								summary,
							},
						],
					},
				},
			});

			const result = parseReactiveResumeV4JSON(JSON.stringify(v4));
			const section = result.customSections[0];
			expect(section).toBeDefined();

			const item = section?.items[0] as { company: string; position: string; description: string };
			// company is a required field on experience items; #1 is the expected fallback for nameless items
			expect(item.company).toBe("#1");
			// The description content must appear in the BODY field (not silently discarded)
			expect(item.description).toBe("<p>React, TypeScript &amp; GraphQL</p>");
			// position (subtitle) must be empty — description IS the whole content, not a subtitle
			expect(item.position).toBe("");
		},
	);

	it("uses name as title and description as subtitle when item has a name", () => {
		const v4 = makeV4Base({
			custom: {
				awards: {
					name: "Recognitions",
					columns: 1,
					separateLinks: false,
					visible: true,
					id: "custom-awards",
					items: [
						{
							id: "item-2",
							visible: true,
							name: "Best Developer Award",
							description: "Received for outstanding contributions",
						},
					],
				},
			},
		});

		const result = parseReactiveResumeV4JSON(JSON.stringify(v4));
		const section = result.customSections[0];
		const item = section?.items[0] as { company: string; position: string; description: string };

		expect(item.company).toBe("Best Developer Award");
		expect(item.position).toBe("Received for outstanding contributions");
	});

	it("uses the summary as the body and the description as the subtitle when both are present", () => {
		const v4 = makeV4Base({
			custom: {
				extra: {
					name: "Extra",
					columns: 1,
					separateLinks: false,
					visible: true,
					id: "extra",
					items: [
						{
							id: "item-3",
							visible: true,
							name: "",
							description: "Plain text line",
							summary: "<p>Rich HTML content</p>",
							keywords: ["Go", "Rust"],
						},
					],
				},
			},
		});

		const result = parseReactiveResumeV4JSON(JSON.stringify(v4));
		const item = result.customSections[0]?.items[0] as { position: string; description: string };
		expect(item.position).toBe("Plain text line");
		expect(item.description).toBe("<p>Rich HTML content</p>\n<p>Go, Rust</p>");
	});

	it("defaults item to visible when 'visible' field is missing in v4 data", () => {
		const v4 = makeV4Base({
			custom: {
				test: {
					name: "Test",
					columns: 1,
					separateLinks: false,
					visible: true,
					id: "test",
					items: [
						{
							id: "item-no-vis",
							// 'visible' intentionally omitted
							name: "Some Item",
						},
					],
				},
			},
		});

		const result = parseReactiveResumeV4JSON(JSON.stringify(v4));
		const item = result.customSections[0]?.items[0] as { hidden: boolean };
		// Should default to visible (hidden=false), consistent with all other sections
		expect(item.hidden).toBe(false);
	});

	it("preserves hidden items as hidden=true instead of dropping them", () => {
		const v4 = makeV4Base({
			custom: {
				test: {
					name: "Test",
					columns: 1,
					separateLinks: false,
					visible: true,
					id: "test",
					items: [
						{ id: "visible-item", visible: true, name: "Visible Item" },
						{ id: "hidden-item", visible: false, name: "Hidden Item" },
					],
				},
			},
		});

		const result = parseReactiveResumeV4JSON(JSON.stringify(v4));
		const section = result.customSections[0];
		// Both items must migrate — hidden items must NOT be dropped
		expect(section?.items).toHaveLength(2);
		const hiddenItem = section?.items.find((i) => (i as { id: string }).id === "hidden-item") as
			| { hidden: boolean }
			| undefined;
		expect(hiddenItem?.hidden).toBe(true);
	});
});

// ─── Bug #2726-B: Skill / Language levels incorrectly clamped to max ──────────

describe("parseReactiveResumeV4JSON – skill levels (v4 and v5 both use 0-5)", () => {
	function makeWithSkills(items: Array<{ id: string; visible: boolean; name: string; level: number }>) {
		return makeV4Base({
			skills: {
				name: "Skills",
				columns: 1,
				separateLinks: false,
				visible: true,
				id: "skills",
				items,
			},
		});
	}

	it("keeps level 4 as 4", () => {
		const result = parseReactiveResumeV4JSON(
			JSON.stringify(makeWithSkills([{ id: "s2", visible: true, name: "React", level: 4 }])),
		);
		expect(result.sections.skills.items[0]?.level).toBe(4);
	});

	it("keeps level 5 as 5", () => {
		const result = parseReactiveResumeV4JSON(
			JSON.stringify(makeWithSkills([{ id: "s4", visible: true, name: "Node", level: 5 }])),
		);
		expect(result.sections.skills.items[0]?.level).toBe(5);
	});

	it("clamps level above 5 to 5", () => {
		const result = parseReactiveResumeV4JSON(
			JSON.stringify(makeWithSkills([{ id: "s7", visible: true, name: "C++", level: 7 }])),
		);
		expect(result.sections.skills.items[0]?.level).toBe(5);
	});
});

describe("parseReactiveResumeV4JSON – language levels (v4 and v5 both use 0-5)", () => {
	function makeWithLanguages(items: Array<{ id: string; visible: boolean; name: string; level: number }>) {
		return makeV4Base({
			languages: {
				name: "Languages",
				columns: 1,
				separateLinks: false,
				visible: true,
				id: "languages",
				items,
			},
		});
	}

	it("keeps level 3 as 3", () => {
		const result = parseReactiveResumeV4JSON(
			JSON.stringify(makeWithLanguages([{ id: "l2", visible: true, name: "French", level: 3 }])),
		);
		expect(result.sections.languages.items[0]?.level).toBe(3);
	});
});

// ─── Guard: non-v4 JSON must fail with a readable error, not a raw TypeError ───

describe("parseReactiveResumeV4JSON – rejects non-v4 input gracefully", () => {
	it("throws a readable error (not a TypeError) for an empty object", () => {
		expect(() => parseReactiveResumeV4JSON("{}")).toThrow(/v4/i);
	});

	it("throws for a current-format export whose metadata.layout is not a v4 array", () => {
		const currentFormat = {
			basics: { name: "Jane" },
			sections: {},
			metadata: { layout: { sidebarWidth: 35, pages: [] } },
		};
		expect(() => parseReactiveResumeV4JSON(JSON.stringify(currentFormat))).toThrow(/v4/i);
	});
});
