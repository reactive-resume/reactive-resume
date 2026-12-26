import type { FactCategory } from "@reactive-resume/schema/career";
import { t } from "@lingui/core/macro";
import { factCategorySchema } from "@reactive-resume/schema/career-knowledge";
export const CATEGORIES = factCategorySchema.options;

export function categoryLabel(category: FactCategory) {
	switch (category) {
		case "accomplishment":
			return t`Accomplishment`;
		case "experience":
			return t`Experience`;
		case "skill":
			return t`Skill`;
		case "preference":
			return t`Preference`;
	}
}
