import type { StyleProp } from "./style-types";
import type { IconName } from "@reactive-resume/schema/icons";
import common from "./phosphor-icons/common.json";
import { Svg } from "./primitives";
import { flattenStyle, parseColor } from "./style";

export type { IconName };

// Ship the common drawings with the renderer. Drawing any of these can
// finish in one traversal, including a new worker's first preview.
const icons: Readonly<Record<string, string>> = common;
let extra: Readonly<Record<string, string>> | undefined;
let loading: Promise<void> | undefined;
const requested = new Set<string>();

export function loadAllIcons() {
	if (extra) return;
	return (loading ??= import("./phosphor-icons/rest.json")
		.then((module) => {
			extra = module.default;
		})
		.finally(() => {
			loading = undefined;
		}));
}

/** True when a render that missed an icon needs another traversal. */
export async function loadRequestedIcons(): Promise<boolean> {
	if (!requested.size) return false;
	requested.clear();
	await loadAllIcons();
	return true;
}

type PhosphorIconProps = {
	name: IconName | string;
	size?: number | string | undefined;
	color?: string | undefined;
	opacity?: number | string | undefined;
	/** "none" hides the icon, as on react-pdf's SVG. */
	display?: "none" | "flex" | undefined;
	style?: StyleProp | undefined;
	weight?: "regular" | undefined;
};

/**
 * A regular-weight Phosphor icon, drawn as vector paths. Same props as `phosphor-icons-react-pdf`'s `Icon`; an
 * unknown name draws nothing.
 */
export function PhosphorIcon({ name, size = 16, color = "currentColor", opacity, display, style }: PhosphorIconProps) {
	if (display === "none") return null;
	const markup = Object.hasOwn(icons, name)
		? icons[name]
		: extra && Object.hasOwn(extra, name)
			? extra[name]
			: undefined;
	if (!markup) {
		if (name && !extra) requested.add(name);
		return null;
	}
	// "currentColor" means the colour the template set on the icon's style, as in react-pdf.
	const { opacity: styleOpacity, ...flat } = flattenStyle(style);
	// Forme 0.25 lets an SVG's opacity leak into whatever it draws next, so it goes into the paint instead.
	const alpha = Number(opacity ?? styleOpacity ?? 1);
	const paint = svgPaint(
		color === "currentColor" ? (flat.color ?? "#000000") : color,
		Number.isFinite(alpha) ? alpha : 1,
	);
	return (
		<Svg
			viewBox="0 0 256 256"
			width={size}
			height={size}
			content={markup.replaceAll("<path ", `<path ${paint} `)}
			style={flat}
		/>
	);
}

/** SVG fill attributes for a CSS colour: hex, with rgba's alpha times `opacity` as `fill-opacity`. */
function svgPaint(color: string, opacity: number) {
	const { rgb, alpha: colorAlpha } = parseColor(color) ?? { rgb: [0, 0, 0], alpha: 1 };
	const hex = `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
	const alpha = Math.max(0, Math.min(1, colorAlpha * opacity));
	return alpha < 1 ? `fill="${hex}" fill-opacity="${alpha}"` : `fill="${hex}"`;
}
