import { t } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";
import { ArchivePage } from "@/features/archive/archive-page";
import { getPageTitle } from "@/libs/seo";

export const Route = createFileRoute("/dashboard/archive")({
	head: () => ({ meta: [{ title: getPageTitle(t`Archive`) }] }),
	component: ArchivePage,
});
