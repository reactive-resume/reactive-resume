import { createResumeDataJsonSchema } from "@reactive-resume/schema/resume/json-schema";
import { publicJson } from "./public-json";

export const handleSchemaJson = publicJson(createResumeDataJsonSchema, {
	"Content-Type": "application/schema+json; charset=utf-8",
	"Cache-Control": "public, max-age=86400, immutable",
	"Surrogate-Control": "max-age=86400",
	"X-Content-Type-Options": "nosniff",
	"X-Robots-Tag": "index, follow",
	Vary: "Accept",
});
