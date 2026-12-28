// Pinch zoom of a page (B18 and P1). Follows both fingers around their focal point; past 0.6× and 3×
// it rubber-bands and returns to the limit on release with `release()`. Double-tap toggles fit and 2× about the tap
// point in d2; `selection` when zoom snaps to fit or 2×. At fit a downward swipe dismisses (25% or a fling, as a
// sheet). The ZoomBar (−, Fit, +) and the accessibility actions animate the same way, through the handle.
import { t } from "@lingui/core/macro";
import { type ReactNode, type Ref, useImperativeHandle, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { enter, hapticOnUI, release, rubberBand, sheetShouldDismiss } from "./motion";
import { motion } from "./tokens";

const { min: MIN, max: MAX, doubleTap: DOUBLE } = motion.pinch;
const STEP = 0.5;

export type PageZoomHandle = {
	zoomIn: () => void;
	zoomOut: () => void;
	fit: () => void;
	/** Double-tap at a point in the view (dp). */
	toggleAt: (x: number, y: number) => void;
};

export type PageZoomProps = {
	children: ReactNode;
	/** Dimensions of the centred sheet at fit, before any gestures. */
	pageSize?: { width: number; height: number };
	/** At fit zoom, a downward swipe past 25% of the height (or a fling) calls this. */
	onDismiss?: () => void;
	/** Reports the zoom level after each change settles (for "Fit" / percentage labels). */
	onZoom?: (scale: number) => void;
	ref?: Ref<PageZoomHandle>;
};

/** Clamp with a rubber band beyond the limits. */
export function bandedScale(s: number) {
	"worklet";
	if (s > MAX) return MAX + rubberBand(s - MAX, MAX - 1, 0.55);
	if (s < MIN) return MIN - rubberBand(MIN - s, MIN, 0.55);
	return s;
}

/** Keep a 16 dp margin at each edge. A page smaller than the viewport stays centred on that axis. */
export function pageOffset(offset: number, scale: number, content: number, viewport: number) {
	"worklet";
	const limit = scale > 1 ? Math.max(0, (content * scale - viewport) / 2 + 16) : 0;
	return limit === 0 ? 0 : Math.max(-limit, Math.min(limit, offset));
}

export function PageZoom({ children, pageSize, onDismiss, onZoom, ref }: PageZoomProps) {
	const [size, setSize] = useState({ w: 0, h: 0 });
	const scale = useSharedValue(1);
	const x = useSharedValue(0);
	const y = useSharedValue(0);
	const start = useSharedValue({ scale: 1, x: 0, y: 0, fx: 0, fy: 0 });
	const panning = useSharedValue(false);
	const dismissY = useSharedValue(0);
	const w = size.w;
	const h = size.h;
	const width = pageSize?.width ?? w;
	const height = pageSize?.height ?? h;

	const report = (s: number) => {
		"worklet";
		if (onZoom) runOnJS(onZoom)(s);
	};

	/** Animate to a zoom about a focal point (view coordinates), keeping that point still. */
	const zoomTo = (target: number, fx: number, fy: number) => {
		"worklet";
		const cx = fx - w / 2;
		const cy = fy - h / 2;
		const k = target / scale.value;
		const nx = target === 1 ? 0 : cx - (cx - x.value) * k;
		const ny = target === 1 ? 0 : cy - (cy - y.value) * k;
		const cfg = enter(motion.d2);
		scale.set(withTiming(target, cfg));
		x.set(withTiming(pageOffset(nx, target, width, w), cfg));
		y.set(withTiming(pageOffset(ny, target, height, h), cfg));
		if (target === 1 || target === DOUBLE) hapticOnUI("selection");
		report(target);
	};

	const settle = () => {
		"worklet";
		const s = scale.value;
		const target = Math.min(MAX, Math.max(MIN, s));
		if (target !== s) {
			const cfg = release(Math.abs(target - s), MAX - MIN);
			scale.set(withTiming(target, cfg));
			const k = target / s;
			x.set(withTiming(pageOffset(x.value * k, target, width, w), cfg));
			y.set(withTiming(pageOffset(y.value * k, target, height, h), cfg));
		}
		report(target);
	};

	/** The zoom bar's − and +: half steps from the current zoom, about the centre. */
	const stepBy = (dir: -1 | 1) =>
		zoomTo(Math.min(MAX, Math.max(MIN, Math.round(scale.value / STEP) * STEP + dir * STEP)), w / 2, h / 2);

	useImperativeHandle(ref, () => ({
		zoomIn: () => stepBy(1),
		zoomOut: () => stepBy(-1),
		fit: () => zoomTo(1, w / 2, h / 2),
		toggleAt: (px, py) => zoomTo(Math.abs(scale.value - 1) < 0.01 ? DOUBLE : 1, px, py),
	}));

	const pinch = Gesture.Pinch()
		.onStart((e) => {
			// A second finger can arrive after the pan has already begun. Only the pinch owns the focal point now.
			panning.set(false);
			dismissY.set(0);
			start.set({ scale: scale.value, x: x.value, y: y.value, fx: e.focalX - w / 2, fy: e.focalY - h / 2 });
		})
		.onUpdate((e) => {
			const s0 = start.value;
			const next = bandedScale(s0.scale * e.scale);
			const k = next / s0.scale;
			const fx = e.focalX - w / 2;
			const fy = e.focalY - h / 2;
			scale.set(next);
			x.set(pageOffset(fx - (s0.fx - s0.x) * k, next, width, w));
			y.set(pageOffset(fy - (s0.fy - s0.y) * k, next, height, h));
		})
		.onEnd(() => settle());

	const pan = Gesture.Pan()
		.maxPointers(1)
		.onStart(() => {
			panning.set(true);
			start.set({ ...start.value, x: x.value, y: y.value });
		})
		.onUpdate((e) => {
			if (!panning.value || e.numberOfPointers > 1) return;
			if (Math.abs(scale.value - 1) < 0.01 && onDismiss) {
				dismissY.set(Math.max(0, e.translationY));
				return;
			}
			x.set(pageOffset(start.value.x + e.translationX, scale.value, width, w));
			y.set(pageOffset(start.value.y + e.translationY, scale.value, height, h));
		})
		.onFinalize((e, success) => {
			if (!panning.value) return;
			panning.set(false);
			if (success && Math.abs(scale.value - 1) < 0.01 && onDismiss) {
				if (sheetShouldDismiss(dismissY.value, h, e.velocityY)) {
					runOnJS(onDismiss)();
					return;
				}
			}
			if (dismissY.value) dismissY.set(withTiming(0, release(dismissY.value, h)));
		});

	const doubleTap = Gesture.Tap()
		.numberOfTaps(2)
		.withTestId("page-zoom-double-tap")
		.onEnd((e, ok) => {
			if (ok) zoomTo(Math.abs(scale.value - 1) < 0.01 ? DOUBLE : 1, e.x, e.y);
		});

	const gesture = Gesture.Simultaneous(pinch, pan, doubleTap);
	const style = useAnimatedStyle(() => ({
		// Rotation and switching between different paper sizes can change the bounds without a gesture.
		transform: [
			{ translateX: pageOffset(x.value, scale.value, width, w) },
			{ translateY: pageOffset(y.value, scale.value, height, h) + dismissY.value },
			{ scale: scale.value },
		],
	}));

	return (
		<GestureDetector gesture={gesture}>
			<View
				style={styles.frame}
				onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
				accessible
				accessibilityRole="image"
				accessibilityActions={[
					{ name: "zoomIn", label: t`Zoom in` },
					{ name: "zoomOut", label: t`Zoom out` },
					{ name: "fit", label: t`Fit` },
				]}
				onAccessibilityAction={(e) => {
					const a = e.nativeEvent.actionName;
					if (a === "zoomIn") stepBy(1);
					else if (a === "zoomOut") stepBy(-1);
					else zoomTo(1, w / 2, h / 2);
				}}
			>
				<Animated.View style={[styles.content, style]}>{children}</Animated.View>
			</View>
		</GestureDetector>
	);
}

const styles = StyleSheet.create({
	frame: { flex: 1, overflow: "hidden" },
	content: { flex: 1 },
});
