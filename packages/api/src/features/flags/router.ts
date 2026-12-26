import z from "zod";
import { publicProcedure } from "../../context";
import { getFeatureFlags } from "./index";

export const flagsRouter = {
	get: publicProcedure
		.route({
			method: "GET",
			path: "/flags",
			tags: ["Feature Flags"],
			operationId: "getFeatureFlags",
			summary: "Get feature flags",
			description:
				"Returns the current feature flags for this Reactive Resume instance. Feature flags control instance-wide settings such as whether new user signups or email-based authentication are disabled. No authentication required.",
			successDescription: "The current feature flags for this instance.",
		})
		.input(z.object({}).optional())
		.output(
			z.object({
				fontMirrorUrl: z
					.string()
					.optional()
					.describe(
						"Operator-configured mirror for catalog font requests in current clients; older mobile apps ignore it.",
					),
				disableSignups: z.boolean().describe("Whether new user signups are disabled on this instance."),
				disableEmailAuth: z.boolean().describe("Whether email-based authentication is disabled on this instance."),
				allowGuestLogin: z.boolean().describe("Whether visitors can continue as a guest on this instance."),
				smtpEnabled: z.boolean().describe("Whether outbound email (SMTP) is configured on this instance."),
				careerSchedulingEnabled: z
					.boolean()
					.describe("Whether scheduled career work is configured on this deployment."),
				appUrl: z.string().describe("The app's own address, where sign-in and the editor live."),
				aliasUrl: z
					.string()
					.optional()
					.describe(
						"A second domain serving the same public pages, when configured. Shared resume links use it instead of appUrl.",
					),
				customDomains: z.boolean().describe("Whether accounts can open their primary resume at their own domain."),
				olacvSuggestion: z
					.boolean()
					.describe("Whether accounts without a custom domain see a suggestion to register one at OlaCV."),
			}),
		)
		.handler(getFeatureFlags),
};
