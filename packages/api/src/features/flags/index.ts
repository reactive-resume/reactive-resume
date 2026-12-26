import { env } from "@reactive-resume/env/server";
import { isCareerSchedulingEnabled } from "../career/runner";
import { isCustomDomainsEnabled } from "../custom-domain/enabled";

export type FeatureFlags = {
	disableSignups: boolean;
	disableEmailAuth: boolean;
	allowGuestLogin: boolean;
	smtpEnabled: boolean;
	careerSchedulingEnabled?: boolean;
	appUrl?: string;
	aliasUrl?: string | undefined;
	customDomains?: boolean;
	olacvSuggestion?: boolean;
	fontMirrorUrl?: string | undefined;
};

// Mirrors isSmtpEnabled() in packages/email/src/transport.ts (kept local to avoid an api -> email dependency).
const isSmtpEnabled = () => Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && env.SMTP_FROM);

/** Public deployment settings shared by the web shell and flags.get. Never include session or account data. */
export const getFeatureFlags = () =>
	({
		fontMirrorUrl: env.FONT_MIRROR_URL,
		disableSignups: env.FLAG_DISABLE_SIGNUPS,
		disableEmailAuth: env.FLAG_DISABLE_EMAIL_AUTH,
		allowGuestLogin: env.FLAG_ENABLE_GUEST_LOGIN && !env.FLAG_DISABLE_SIGNUPS,
		smtpEnabled: isSmtpEnabled(),
		careerSchedulingEnabled: isCareerSchedulingEnabled(),
		appUrl: new URL(env.APP_URL).origin,
		...(env.APP_ALIAS_URL ? { aliasUrl: new URL(env.APP_ALIAS_URL).origin } : {}),
		customDomains: isCustomDomainsEnabled(),
		olacvSuggestion: env.FLAG_OLACV_SUGGESTION,
	}) satisfies FeatureFlags;
