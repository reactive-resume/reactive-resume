import { createFileRoute } from "@tanstack/react-router";
import { MarketingLayout } from "@/features/homepage/marketing-layout";
import { TemplateGallery } from "@/features/templates/gallery";
import { getTemplatesMeta } from "@/libs/seo";

export const Route = createFileRoute("/_home/resume-templates")({
	component: () => (
		<MarketingLayout>
			<TemplateGallery />
		</MarketingLayout>
	),
	head: () => {
		const { title, description } = getTemplatesMeta();
		return { meta: [{ title }, { name: "description", content: description }] };
	},
});
