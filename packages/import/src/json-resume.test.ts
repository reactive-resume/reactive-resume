// oxlint-disable typescript/no-non-null-assertion -- These tests assert imported section lengths before inspecting the first item.
import { describe, expect, it } from "vite-plus/test";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { stripHtml } from "@reactive-resume/utils/string";
import { parseJSONResume } from "./json-resume";

describe("parseJSONResume", () => {
	it.each(["2024-13", "2024-01-32", "2024-1"])("rejects the malformed date %s and names the entry", (startDate) => {
		const json = JSON.stringify({ work: [{ name: "Acme", position: "Engineer", startDate }] });
		expect(() => parseJSONResume(json)).toThrow("The start date for your role at Acme isn't a date.");
		expect(() => parseJSONResume(json)).not.toThrow(/work\.0/);
	});

	it("keeps the date wording and still reports the file's other invalid fields", () => {
		const json = JSON.stringify({
			basics: { email: "not-an-email" },
			work: [{ name: "Acme", position: "Engineer", startDate: "2024-13" }],
		});
		expect(() => parseJSONResume(json)).toThrow(/The start date for your role at Acme isn't a date\./);
		expect(() => parseJSONResume(json)).toThrow(/Other problem: basics\.email/);
	});

	it("imports a current role whose exporter wrote an empty end date, and empty links", () => {
		const json = JSON.stringify({
			basics: { name: "Jordan Rivera", email: "", url: "" },
			work: [{ name: "Northwind Labs", position: "Engineer", startDate: "2021-03", endDate: "", url: "" }],
			education: [{ institution: "State University", startDate: "", endDate: "" }],
		});

		const result = parseJSONResume(json);
		expect(result.basics.email).toBe("");
		expect(result.sections.experience.items[0]!.dates).toEqual({ start: "2021-03", end: null, present: true });
		expect(result.sections.education.items[0]!.dates).toEqual({ start: null, end: null, present: false });
	});

	it("imports a current role whose exporter wrote a null end date, and null in other fields", () => {
		const json = JSON.stringify({
			basics: { name: "Jordan Rivera", phone: null, url: null, summary: null },
			work: [
				{ name: "Northwind Labs", position: "Engineer", startDate: "2021-03", endDate: null, summary: null },
				{ name: "Acme", position: "Intern", startDate: "2019", endDate: "2020-08", highlights: null },
			],
			education: [{ institution: "State University", startDate: null, endDate: null, score: null }],
			certificates: null,
		});

		const result = parseJSONResume(json);
		expect(result.basics).toMatchObject({ name: "Jordan Rivera", phone: "", website: { url: "" } });
		expect(result.sections.experience.items.map((item) => item.dates)).toEqual([
			{ start: "2021-03", end: null, present: true },
			{ start: "2019", end: "2020-08", present: false },
		]);
		expect(result.sections.education.items[0]).toMatchObject({
			grade: "",
			dates: { start: null, end: null, present: false },
		});
		expect(result.sections.certifications.items).toEqual([]);
	});

	it.each(["2024", "2024-02-29"])("still accepts the valid date %s", (startDate) => {
		const json = JSON.stringify({ work: [{ name: "Acme", position: "Engineer", startDate }] });
		expect(() => parseJSONResume(json)).not.toThrow();
	});

	it("imports basics fields into ResumeData", () => {
		const json = JSON.stringify({
			basics: {
				name: "Jane Doe",
				label: "Engineer",
				email: "jane@example.com",
				phone: "+1 555 123 4567",
				url: "https://janedoe.dev",
				summary: "Software engineer with 10+ years building products.",
				location: { city: "Berlin", region: "BE", countryCode: "DE" },
			},
		});

		const result = parseJSONResume(json);
		expect(result.basics.name).toBe("Jane Doe");
		expect(result.basics.headline).toBe("Engineer");
		expect(result.basics.email).toBe("jane@example.com");
		expect(result.basics.phone).toBe("+1 555 123 4567");
		expect(result.basics.location).toBe("Berlin, BE, DE");
		expect(result.summary.content).toContain("Software engineer");
		expect(result.summary.hidden).toBe(false);
	});

	it("maps work entries into the experience section", () => {
		const json = JSON.stringify({
			work: [
				{
					name: "Acme Corp",
					description: "Industrial automation",
					position: "Senior Engineer",
					location: "Berlin",
					startDate: "2020-01-15",
					endDate: "2024",
					url: "https://acme.example",
					summary: "Built cool stuff.",
					highlights: ["Shipped X", "Improved Y by 30%"],
				},
				// Entry with neither name nor position is filtered out.
				{ startDate: "2010", endDate: "2015" },
			],
		});

		const result = parseJSONResume(json);
		expect(result.sections.experience.items).toHaveLength(1);

		const item = result.sections.experience.items[0]!;
		expect(item.company).toBe("Acme Corp");
		expect(item.companyDescription).toBe("Industrial automation");
		expect(item.position).toBe("Senior Engineer");
		expect(item.location).toBe("Berlin");
		expect(item.dates).toEqual({ start: "2020-01", end: "2024", present: false });
		expect(item.description).toContain("Shipped X");
	});

	it("imports a work entry whose description is null", () => {
		const result = parseJSONResume(JSON.stringify({ work: [{ name: "Acme Corp", description: null }] }));
		expect(result.sections.experience.items[0]).toMatchObject({ company: "Acme Corp", companyDescription: "" });
	});

	it("keeps volunteer positions before the summary and highlights", () => {
		const json = JSON.stringify({
			volunteer: [
				{
					organization: "Code Club",
					position: "Tutor & Mentor",
					summary: "Taught programming.",
					highlights: ["Led weekly workshops"],
				},
				{ organization: "Food Bank", position: "Driver" },
			],
		});

		const items = parseJSONResume(json).sections.volunteer.items;
		expect(items[0]!.description).toBe(
			"<p>Tutor &amp; Mentor</p>\n<p>Taught programming.</p><ul><li>Led weekly workshops</li></ul>",
		);
		expect(items[1]!.description).toBe("<p>Driver</p>");
	});

	it("still imports a volunteer entry with a non-string position", () => {
		const json = JSON.stringify({
			volunteer: [{ organization: "Code Club", position: ["Tutor"], summary: "Taught programming." }],
		});
		expect(parseJSONResume(json).sections.volunteer.items[0]!.description).toBe("<p>Taught programming.</p>");
	});

	it("maps education entries (filters when institution is missing)", () => {
		const json = JSON.stringify({
			education: [
				{
					institution: "MIT",
					studyType: "BS",
					area: "Computer Science",
					startDate: "2010",
					endDate: "2014",
					score: "3.9",
					courses: ["Algorithms", "Distributed Systems"],
				},
				{ studyType: "BS" }, // no institution → filtered
			],
		});

		const result = parseJSONResume(json);
		expect(result.sections.education.items).toHaveLength(1);

		const edu = result.sections.education.items[0]!;
		expect(edu.school).toBe("MIT");
		expect(edu.degree).toBe("BS");
		expect(edu.area).toBe("Computer Science");
		expect(edu.description).toContain("Algorithms");
	});

	it("keeps the study type and the area of study in their own fields, so neither prints twice", () => {
		const result = parseJSONResume(
			JSON.stringify({
				education: [
					{ institution: "MIT", studyType: "BS", area: "Computer Science" },
					{ institution: "Area Only University", area: "Physics" },
					{ institution: "Type Only College", studyType: "Diploma" },
				],
			}),
		);

		expect(result.sections.education.items.map(({ degree, area }) => ({ degree, area }))).toEqual([
			{ degree: "BS", area: "Computer Science" },
			{ degree: "", area: "Physics" },
			{ degree: "Diploma", area: "" },
		]);
	});

	it("applies LinkedIn proficiency labels only to languages", () => {
		const result = parseJSONResume(
			JSON.stringify({
				skills: [{ name: "Drawing", level: "Elementary" }],
				languages: [
					{ language: "English", fluency: "Elementary" },
					{ language: "French", fluency: "Limited working proficiency" },
				],
			}),
		);

		expect(result.sections.skills.items[0]?.level).toBe(2);
		expect(result.sections.languages.items.map((item) => item.level)).toEqual([1, 2]);
	});

	it("maps skills with level parsing", () => {
		const json = JSON.stringify({
			skills: [{ name: "TypeScript", level: "Master", keywords: ["node", "react"] }],
		});

		const result = parseJSONResume(json);
		const skill = result.sections.skills.items[0]!;

		expect(skill.name).toBe("TypeScript");
		expect(skill.keywords).toEqual(["node", "react"]);
		expect(skill.level).toBe(5);
	});

	it("maps profiles from basics.profiles into the profiles section", () => {
		const json = JSON.stringify({
			basics: {
				profiles: [
					{ network: "GitHub", username: "janedoe", url: "https://github.com/janedoe" },
					{ username: "no-network" }, // missing network → filtered
				],
			},
		});

		const result = parseJSONResume(json);
		expect(result.sections.profiles.items).toHaveLength(1);

		const profile = result.sections.profiles.items[0]!;
		expect(profile.network).toBe("GitHub");
		expect(profile.username).toBe("janedoe");
	});

	it("imports a picture URL from basics.image", () => {
		const json = JSON.stringify({
			basics: { image: "https://example.com/pic.jpg" },
		});

		const result = parseJSONResume(json);
		expect(result.picture.url).toBe("https://example.com/pic.jpg");
		expect(result.picture.hidden).toBe(false);
	});

	it("imports projects with description and period", () => {
		const json = JSON.stringify({
			projects: [
				{
					name: "Open source CLI",
					description: "Built a CLI tool",
					highlights: ["10k stars", "Used in production"],
					startDate: "2022",
					endDate: "2023",
					url: "https://github.com/x/y",
				},
				{ description: "no name" }, // filtered
			],
		});

		const result = parseJSONResume(json);
		expect(result.sections.projects.items).toHaveLength(1);

		const project = result.sections.projects.items[0]!;
		expect(project.name).toBe("Open source CLI");
		expect(project.description).toContain("10k stars");
	});

	it("does not leak section data from one import into the next", () => {
		parseJSONResume(JSON.stringify({ work: [{ name: "Acme", position: "Engineer" }] }));
		const next = parseJSONResume("{}");

		expect(next.sections.experience.items).toHaveLength(0);
		expect(defaultResumeData.sections.experience.items).toHaveLength(0);
	});

	it("escapes plain-text fields so markup-like text survives as text", () => {
		const result = parseJSONResume(
			JSON.stringify({
				basics: { summary: "Generics like C<T> & more" },
				work: [{ name: "Acme", summary: "Used List<T>", highlights: ["Wrote <b> tags"] }],
				education: [{ institution: "Uni", courses: ["Types <T>"] }],
				awards: [{ title: "Prize", summary: "Best <T>" }],
			}),
		);

		expect(result.summary.content).toBe("<p>Generics like C&lt;T&gt; &amp; more</p>");
		expect(result.sections.experience.items[0]!.description).toBe(
			"<p>Used List&lt;T&gt;</p><ul><li>Wrote &lt;b&gt; tags</li></ul>",
		);
		expect(result.sections.education.items[0]!.description).toBe("<ul><li>Types &lt;T&gt;</li></ul>");
		expect(result.sections.awards.items[0]!.description).toBe("<p>Best &lt;T&gt;</p>");
	});

	it("keeps each line of a multi-line summary as its own paragraph", () => {
		const result = parseJSONResume(
			JSON.stringify({
				basics: { summary: "First paragraph.\n\nSecond paragraph.\r\n  Third line.  " },
				work: [{ name: "Acme", summary: "Led the team.\nShipped v2.", highlights: ["Cut costs"] }],
			}),
		);

		expect(stripHtml(result.summary.content)).toBe("First paragraph.\nSecond paragraph.\nThird line.");
		expect(result.summary.content).toBe("<p>First paragraph.</p>\n<p>Second paragraph.</p>\n<p>Third line.</p>");
		expect(result.sections.experience.items[0]!.description).toBe(
			"<p>Led the team.</p>\n<p>Shipped v2.</p><ul><li>Cut costs</li></ul>",
		);
	});
});
