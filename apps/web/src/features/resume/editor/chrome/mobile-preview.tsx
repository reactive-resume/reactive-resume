import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { cn } from "@reactive-resume/utils/style";
import { usePreviewPausedStore } from "@/features/resume/builder/draft";

type MobilePreviewProps = { visible: boolean; children: ReactNode };

/** Phones start on a panel. Mount the page on first use and then keep its zoom and scroll position. */
export function MobilePreview({ visible, children }: MobilePreviewProps) {
	const [visited, setVisited] = useState(visible);
	if (visible && !visited) setVisited(true);
	const setPaused = usePreviewPausedStore((state) => state.setPaused);
	useEffect(() => {
		setPaused(!visible);
		return () => setPaused(false);
	}, [visible, setPaused]);

	return (
		<main id="main-content" className={cn("h-full", !visible && "invisible")}>
			{visited && children}
		</main>
	);
}
