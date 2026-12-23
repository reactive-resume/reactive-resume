import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { useLayoutEffect, useRef } from "react";
import { cn } from "@reactive-resume/utils/style";

type TagChipsProps = {
	tags: readonly string[];
	/** When set, a chip filters by its tag; without it, chips are labels only (for example inside a drag overlay). */
	onSelect?: ((tag: string) => void) | undefined;
	className?: string;
	fit?: boolean;
};

// Observe the list together. A column resize can affect every row, and font changes
// can resize just a chip. Use the delivered sizes and read gaps before writing styles.
const widths = new Map<Element, number>();
let observer: ResizeObserver | undefined;

function fitChips(entries: ResizeObserverEntry[]) {
	const rows = new Set<Element>();
	for (const entry of entries) {
		const element = entry.target;
		if (!widths.has(element)) continue;
		widths.set(element, entry.borderBoxSize?.[0]?.inlineSize ?? element.getBoundingClientRect().width);
		const row = element.hasAttribute("data-tag") ? element.parentElement : element;
		if (row) rows.add(row);
	}

	const changes = new Map<HTMLElement, boolean>();
	for (const row of rows) {
		const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
		const available = Math.round(widths.get(row) ?? 0);
		let used = 0;
		for (const chip of row.children) {
			if (!(chip instanceof HTMLElement)) continue;
			used += (widths.get(chip) ?? 0) + (used ? gap : 0);
			const hide = used > available;
			if (hide !== (chip.style.visibility === "hidden")) changes.set(chip, hide);
		}
	}
	for (const [chip, hide] of changes) {
		chip.style.visibility = hide ? "hidden" : "";
		if (hide) chip.setAttribute("tabindex", "-1");
		else chip.removeAttribute("tabindex");
	}
}

/** Up to two of an application's tags, as small chips beside its company; the rest are counted. */
export function TagChips({ tags, onSelect, className, fit = false }: TagChipsProps) {
	const container = useRef<HTMLSpanElement>(null);
	const interactive = Boolean(onSelect);
	useLayoutEffect(() => {
		const element = container.current;
		if (!fit || !element) return;
		const targets = [element, ...element.children];
		observer ??= new ResizeObserver(fitChips);
		for (const target of targets) {
			widths.set(target, 0);
			observer.observe(target, { box: "border-box" });
		}
		return () => {
			for (const target of targets) {
				observer?.unobserve(target);
				widths.delete(target);
				if (target instanceof HTMLElement && target.style.visibility === "hidden") {
					target.style.visibility = "";
					target.removeAttribute("tabindex");
				}
			}
			if (!widths.size) {
				observer?.disconnect();
				observer = undefined;
			}
		};
	}, [fit, tags, interactive]);
	if (tags.length === 0) return null;
	return (
		<span ref={container} className={cn("ms-1.5 inline-flex items-center gap-1 align-middle", className)}>
			{tags.slice(0, 2).map((tag) =>
				onSelect ? (
					<button
						key={tag}
						data-tag
						type="button"
						dir="auto"
						aria-label={t`Filter by ${tag}`}
						onClick={(event) => {
							// The row (and board card) opens on click; filtering is its own action.
							event.stopPropagation();
							onSelect(tag);
						}}
						className="touch-target relative shrink-0 rounded-sm bg-sunken px-1.5 text-xs leading-4 whitespace-nowrap text-ink-2 transition-colors duration-quick hover:bg-hover hover:text-ink"
					>
						{tag}
					</button>
				) : (
					<span
						key={tag}
						data-tag
						dir="auto"
						className="shrink-0 rounded-sm bg-sunken px-1.5 text-xs leading-4 whitespace-nowrap text-ink-2"
					>
						{tag}
					</span>
				),
			)}
			{!fit && tags.length > 2 && <span className="text-xs leading-4 text-ink-3">+{i18n.number(tags.length - 2)}</span>}
		</span>
	);
}
