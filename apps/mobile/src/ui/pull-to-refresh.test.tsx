import type { ReactElement } from "react";
import { render } from "@testing-library/react-native";
import { ScrollView, Text } from "react-native";
import { PullToRefresh, type PullListProps } from "./PullToRefresh";
import { SectionedList } from "./SectionedList";

// Android dispatches vertical drags to the view directly under the Native detector.
// A detector on the recycler's layout wrapper still allows taps but prevents scrolling.
const mockNativeTarget = jest.fn();
jest.mock("react-native-gesture-handler", () => {
	jest.requireActual("react-native-gesture-handler/jestSetup");
	return {
		...jest.requireActual("react-native-gesture-handler"),
		GestureDetector: ({ gesture, children }: { gesture: { handlerName: string }; children: ReactElement }) => {
			if (gesture.handlerName === "NativeViewGestureHandler") mockNativeTarget(children.type);
			return children;
		},
	};
});

test("refresh gestures attach to the inner list scroller and keep it mounted on updates", async () => {
	const onRefresh = jest.fn();
	const renderList = jest.fn((pull: PullListProps) => (
		<SectionedList
			pull={pull}
			header={<Text>Library</Text>}
			list={{
				sections: [{ key: "letters", items: ["First", "Second"] }],
				keyOf: (item) => item,
				renderRow: (item) => <Text>{item}</Text>,
			}}
		/>
	));
	const screen = await render(<PullToRefresh refreshing={false} onRefresh={onRefresh} renderList={renderList} />);
	await screen.findByText("First");
	expect(mockNativeTarget).toHaveBeenCalledWith(ScrollView);
	const scroller = renderList.mock.calls[0]?.[0].renderScrollComponent;
	await screen.rerender(<PullToRefresh refreshing onRefresh={onRefresh} renderList={renderList} />);
	expect(renderList.mock.lastCall?.[0].renderScrollComponent).toBe(scroller);
	expect(screen.getByText("First")).toBeTruthy();
});
