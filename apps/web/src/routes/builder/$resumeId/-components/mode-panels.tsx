import type { EditorMode } from "@/features/resume/editor/store";
import { Suspense } from "react";
import { CheckPanel, DesignPanel, SharePanel } from "./panels";
import { OfflineBanner } from "@/features/resume/editor/save-status";
import { WritePanel } from "@/features/resume/editor/write/write-panel";

export function ModePanel({ mode }: { mode: EditorMode }) {
	return (
		<>
			{/* The one notice while offline, at the top of whichever panel is open. */}
			<OfflineBanner className="mx-6 mt-4 w-auto shrink-0" />
			{mode === "design" ? (
				<Suspense>
					<DesignPanel />
				</Suspense>
			) : mode === "check" ? (
				<Suspense>
					<CheckPanel />
				</Suspense>
			) : mode === "share" ? (
				<Suspense>
					<SharePanel />
				</Suspense>
			) : (
				<WritePanel />
			)}
		</>
	);
}
