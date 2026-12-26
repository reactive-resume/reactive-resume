import type { IconName } from "./components/icon";

/** A second SVG for every icon would travel to every page. The web build keeps fill only for these controls. */
export const filledIconNames = [
	"archive",
	"arrow-up",
	"briefcase",
	"check-circle",
	"circle",
	"compass",
	"file-text",
	"files",
	"globe-hemisphere-west",
	"house",
	"house-simple",
	"keyboard",
	"list-checks",
	"magnifying-glass",
	"palette",
	"pause",
	"pencil-simple",
	"play",
	"star",
	"stop",
	"trash",
	"warning-circle",
] as const satisfies readonly IconName[];

export type FilledIconName = (typeof filledIconNames)[number];
