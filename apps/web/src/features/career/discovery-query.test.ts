import { expect, it } from "vite-plus/test";
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { defaultDiscoveryQuery } from "./discovery-query";

it.each([
	["nothing without preferences", [], [], ""],
	["a role alone", ["Product designer"], [], "Product designer"],
	["a location alone", [], ["Berlin"], "Berlin"],
	["one role and location", ["Product designer"], ["Berlin"], "Product designer Berlin"],
	[
		"only the first of several roles and locations",
		["Product designer", "UX designer", "Design lead"],
		["Berlin", "Lisbon"],
		"Product designer Berlin",
	],
])("searches for %s", (_case, targetRoles, locations, query) => {
	expect(defaultDiscoveryQuery({ targetRoles, locations })).toBe(query);
});

it("stays within the discovery query limit with the longest preferences an account can save", () => {
	const longest = Array.from({ length: 20 }, () => "x".repeat(200));
	const profile = careerProfileDataSchema.parse({ targetRoles: longest, locations: longest });
	expect(defaultDiscoveryQuery(profile).length).toBeLessThanOrEqual(500);
});
