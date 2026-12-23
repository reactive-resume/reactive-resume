import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRouteContext } from "@tanstack/react-router";
import { Suspense, useState } from "react";
import { publicResumeUrl } from "@reactive-resume/resume/sharing";
import { Icon } from "@reactive-resume/ui/components/icon";
import { SegmentedControl, SegmentedControlItem } from "@reactive-resume/ui/components/segmented-control";
import { Spinner } from "@reactive-resume/ui/components/spinner";
import { cn } from "@reactive-resume/utils/style";
import { useShareOrigin } from "./use-share-origin";
import { useCurrentBuilderResumeSelector } from "@/features/resume/builder/draft";
import { ZoomBar } from "@/features/resume/editor/chrome";
import { useEditorStore } from "@/features/resume/editor/store";
import { PublicPreview } from "@/features/resume/preview/client";

type Device = "desktop" | "phone";

/**
 * Share's canvas: the web page as visitors see it, at a computer's width or a phone's. It follows the draft, so
 * Design changes show here before they're saved.
 */
export function WebPagePreview() {
	const id = useCurrentBuilderResumeSelector((resume) => resume.id);
	const slug = useCurrentBuilderResumeSelector((resume) => resume.slug);
	const isPublic = useCurrentBuilderResumeSelector((resume) => resume.isPublic ?? false);
	const [device, setDevice] = useState<Device>("desktop");
	const { session } = useRouteContext({ from: "/builder/$resumeId" });
	const origin = useShareOrigin();
	const address = publicResumeUrl(origin, { username: session?.user.username ?? "", slug }).replace(/^https?:\/\//, "");
	// Never published: Share shows only Publish, so there is no switch to point to.
	const published = useEditorStore((state) => isPublic || state.publishedResumeId === id);
	// The corner zoom, as on the page canvas; "fit" is the page at its own width.
	const zoom = useEditorStore((state) => state.zoom);
	const scale = zoom === "fit" ? 1 : zoom;

	return (
		<div
			data-design="canvas"
			className="relative flex h-full min-h-0 flex-col items-center bg-sunken px-4 pt-4 dark:bg-raised"
		>
			<SegmentedControl
				aria-label={t`Preview size`}
				value={device}
				onValueChange={(value) => setDevice(value as Device)}
				className="shrink-0"
			>
				<SegmentedControlItem value="desktop">
					<Icon name="desktop" />
					<Trans>Computer</Trans>
				</SegmentedControlItem>
				<SegmentedControlItem value="phone">
					<Icon name="device-mobile" />
					<Trans>Phone</Trans>
				</SegmentedControlItem>
			</SegmentedControl>
			{/* A browser window, cut by the canvas's lower edge: its bar names the address the page opens at. */}
			<div
				className={cn(
					"mt-4 flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-t-xl border border-b-0 border-line bg-bg shadow-e2 transition-[max-width] duration-standard ease-enter",
					device === "phone" ? "max-w-[390px]" : "max-w-[880px]",
				)}
			>
				<div className="relative flex h-11 shrink-0 items-center gap-1.5 border-b border-line bg-surface px-4">
					<b className="size-2.5 rounded-full bg-line-2" />
					<b className="size-2.5 rounded-full bg-line-2" />
					<b className="size-2.5 rounded-full bg-line-2" />
					<span
						dir="ltr"
						className="absolute start-1/2 flex h-7 max-w-[calc(100%-96px)] -translate-x-1/2 items-center gap-1.5 truncate rounded-sm bg-sunken px-3 t-mono text-ink-2 rtl:translate-x-1/2"
					>
						<Icon name="lock-simple" size={14} />
						{address}
					</span>
				</div>
				<div className="relative min-h-0 flex-1">
					{!isPublic ? (
						<div className="grid size-full place-items-center p-6 text-center">
							<div className="grid justify-items-center gap-1.5">
								<Icon name="eye-slash" size={20} className="text-ink-3" />
								<p className="text-sm font-medium text-ink">
									<Trans>Only you can see this page</Trans>
								</p>
								{published && (
									<p className="t-small text-ink-3">
										<Trans>Turn Public link on to share it.</Trans>
									</p>
								)}
							</div>
						</div>
					) : (
						<Suspense
							fallback={
								<div className="grid size-full place-items-center">
									<Spinner className="size-6" />
								</div>
							}
						>
							<PublicPreview key={id} title={t`Web page preview`} scale={scale} />
						</Suspense>
					)}
				</div>
			</div>
			{isPublic && <ZoomBar fitScale={1} />}
		</div>
	);
}
