// Resume builder modes: Edit, Design, Check, Share. The document's draft is mounted once here for every mode.
import { useIsFocused, useLocalSearchParams } from "expo-router";
import { Tabs, type BottomTabBarProps } from "expo-router/js-tabs";
import { useResumeStore } from "@/data";
import { useCheckReport } from "@/features/builder/check/report";
import { DockDocumentId, BuilderDocument } from "@/features/builder/shared/document";
import { DockTabBar, type DockItemSpec } from "@/ui/Dock";
import { FadeThroughProvider } from "@/ui/motion";

const items: DockItemSpec[] = [
	{ key: "index", label: "Edit", icon: "pencil-simple" },
	{ key: "design", label: "Design", icon: "palette" },
	{ key: "check", label: "Check", icon: "seal-check" },
	{ key: "share", label: "Share", icon: "share-network" },
];

// Only the badge observes the draft. Pushed editors can process keystrokes without re-running
// the full lint or rebuilding the tab navigator underneath them.
function BuilderTabs(props: BottomTabBarProps) {
	const focused = useIsFocused();
	const data = useResumeStore((state) => (focused ? state.data : null));
	const { report } = useCheckReport(data ?? undefined);
	const warn = (report?.findings.length ?? 0) > 0;
	return (
		<DockTabBar
			{...props}
			variant="builder"
			items={warn ? items.map((item) => (item.key === "check" ? { ...item, warn } : item)) : items}
		/>
	);
}

export default function Layout() {
	const { id } = useLocalSearchParams<{ id: string }>();
	return (
		<FadeThroughProvider>
			<BuilderDocument id={id} />
			<DockDocumentId value={id}>
				<Tabs
					activityEnabled
					screenOptions={{ headerShown: false, animation: "none" }}
					tabBar={(props) => <BuilderTabs {...props} />}
				>
					{items.map((item) => (
						<Tabs.Screen key={item.key} name={item.key} />
					))}
				</Tabs>
			</DockDocumentId>
		</FadeThroughProvider>
	);
}
