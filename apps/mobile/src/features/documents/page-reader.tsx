import type { RenderedPage } from "@/render/page-renderer";
import type { ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, HeroTarget, IconButton, Page, PageZoom, type PageZoomHandle, Skeleton, Text, ZoomBar } from "@/ui";

export function fitPage(width: number, height: number, page?: Pick<RenderedPage, "width" | "height">) {
	const aspect = page && page.width > 0 && page.height > 0 ? page.height / page.width : 0;
	const ratio = aspect && Number.isFinite(aspect) ? aspect : 297 / 210;
	const fit = Math.max(0, Math.min(width - 32, (height - 32) / ratio));
	return { width: Math.max(1, Math.floor(fit)), height: Math.max(1, Math.floor(fit * ratio)) };
}

function pageLabel(index: number, count?: number) {
	return t`Page ${index + 1} of ${count ?? 1}`;
}

type PageNavigationProps = {
	index: number;
	count: number;
	onPage?: ((index: number) => void) | undefined;
	loading: boolean;
};

/** Use the title bar where available. Public links already use it for the address. */
export function PageNavigation({ index, count, onPage, loading }: PageNavigationProps) {
	const paged = count > 1 && onPage;
	return (
		<View style={{ flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 4, maxWidth: "100%" }}>
			{paged ? (
				<IconButton
					label={t`Previous page`}
					icon="caret-left"
					disabled={loading || index === 0}
					onPress={() => onPage(index - 1)}
				/>
			) : null}
			<Text
				variant="topBarTitle"
				weight={500}
				numberOfLines={1}
				style={{ flexShrink: 1 }}
				accessibilityLiveRegion="polite"
			>
				{pageLabel(index, count)}
			</Text>
			{paged ? (
				<IconButton
					label={t`Next page`}
					icon="caret-right"
					disabled={loading || index + 1 >= count}
					onPress={() => onPage(index + 1)}
				/>
			) : null}
		</View>
	);
}

type Props = {
	page: RenderedPage | undefined;
	text: ReactNode;
	toggleText: () => void;
	hasFooter: boolean;
	onDismiss?: () => void;
	heroId?: string;
	panel?: ReactNode;
};

/** Reserve space for controls so Fit works in landscape, with a footer and with non-A4 documents. */
export function PageReader({ page, text, toggleText, hasFooter, onDismiss, heroId, panel }: Props) {
	const zoom = useRef<PageZoomHandle>(null);
	const { bottom } = useSafeAreaInsets();
	const [area, setArea] = useState({ width: 0, height: 0 });
	const size = fitPage(area.width, area.height, page);
	const image = page ? <Page source={{ uri: page.uri }} {...size} /> : <Skeleton {...size} />;
	return (
		<View style={{ flex: 1, paddingBottom: hasFooter ? 12 : bottom + 12 }}>
			{text ?? (
				<View
					style={{ flex: 1 }}
					onLayout={({ nativeEvent: { layout } }) => setArea({ width: layout.width, height: layout.height })}
				>
					<PageZoom ref={zoom} pageSize={size} {...(onDismiss ? { onDismiss } : {})}>
						<View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
							{area.width && area.height ? heroId && page ? <HeroTarget id={heroId}>{image}</HeroTarget> : image : null}
						</View>
					</PageZoom>
				</View>
			)}
			{panel}
			{text ? (
				<Button label={t`Show page`} icon="text-aa" onPress={toggleText} />
			) : (
				<ZoomBar
					onZoomIn={() => zoom.current?.zoomIn()}
					onZoomOut={() => zoom.current?.zoomOut()}
					onFit={() => zoom.current?.fit()}
					trailing={{ label: t`Read as text`, icon: "text-aa", onPress: toggleText }}
				/>
			)}
		</View>
	);
}
