import type { PullListProps } from "./PullToRefresh";
import { FlashList, type FlashListProps, type FlashListRef } from "@shopify/flash-list";
import { type ReactElement, type Ref, type RefObject, useMemo } from "react";
import { useWindowDimensions } from "react-native";
import Animated, { type AnimatedProps } from "react-native-reanimated";
import { STORYBOARD } from "@/dev/storyboard/harness";

export type ListSection<T> = {
	key: string;
	heading?: ReactElement;
	items: readonly T[];
};

export type SectionedListProps<T> = {
	sections: readonly ListSection<T>[];
	keyOf: (item: T) => string;
	typeOf?: (item: T) => string;
	renderRow: (item: T, last: boolean) => ReactElement;
	footer?: ReactElement | null;
};

type Cell<T> = { heading: ReactElement; key: string } | { item: T; last: boolean };

export type SectionedListRef<T> = FlashListRef<Cell<T>>;

// Reanimated erases the item type when wrapping a generic component. Keep it through the ref and row renderer.
const AnimatedList = Animated.createAnimatedComponent(FlashList) as <T>(
	props: AnimatedProps<FlashListProps<T>> & { ref: Ref<FlashListRef<T>> },
) => ReactElement;

/** One scroll owner for the header, variable-height rows and footer. Only create views inside the window. */
export function SectionedList<T>({
	list,
	header,
	bottomPadding = 24,
	pull,
	listRef,
}: {
	list: SectionedListProps<T>;
	header: ReactElement;
	bottomPadding?: number;
	pull?: PullListProps;
	listRef?: RefObject<SectionedListRef<T> | null>;
}) {
	const { height } = useWindowDimensions();
	const { sections, keyOf, typeOf, renderRow, footer } = list;
	const cells = useMemo(() => {
		const result: Cell<T>[] = [];
		for (const { key, heading, items } of sections) {
			if (heading) result.push({ key, heading });
			items.forEach((item, index) => result.push({ item, last: index === items.length - 1 }));
		}
		return result;
	}, [sections]);
	return (
		<AnimatedList<Cell<T>>
			{...pull}
			ref={listRef ?? null}
			data={cells}
			keyExtractor={(cell) => ("heading" in cell ? `heading:${cell.key}` : `row:${keyOf(cell.item)}`)}
			renderItem={({ item }) => ("heading" in item ? item.heading : renderRow(item.item, item.last))}
			ListHeaderComponent={header}
			ListFooterComponent={footer ?? undefined}
			contentContainerStyle={{ paddingBottom: bottomPadding }}
			showsVerticalScrollIndicator={!STORYBOARD}
			keyboardShouldPersistTaps="handled"
			drawDistance={height * 0.65}
			getItemType={(cell) => ("heading" in cell ? "heading" : (typeOf?.(cell.item) ?? "row"))}
			maintainVisibleContentPosition={{ disabled: true }}
		/>
	);
}
