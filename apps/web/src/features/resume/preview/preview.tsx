import type { ResumePreviewProps } from "./preview.shared";
import { Suspense } from "react";
import { useResumeData } from "../builder/draft";
import { ResumePreviewClient } from "./client";
import { ResumePreviewLoader } from "./preview.shared";
import { getResumePreviewPageCount } from "./preview.shared.utils";

export type { ResumePreviewProps };

export function ResumePreview(props: ResumePreviewProps) {
	return props.data ? <Preview {...props} /> : <DraftPreview {...props} />;
}

// Standalone previews (letters, history and template choices) have their own snapshot. Only
// the live resume subscribes to keystrokes in the builder.
function DraftPreview(props: ResumePreviewProps) {
	const data = useResumeData();
	return <Preview {...props} data={data} />;
}

function Preview(props: ResumePreviewProps) {
	const pageCount = getResumePreviewPageCount(props.data);

	return (
		<Suspense fallback={<ResumePreviewLoader {...props} pageCount={pageCount} />}>
			<ResumePreviewClient {...props} />
		</Suspense>
	);
}
