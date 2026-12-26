import type { RouterOutput } from "@/libs/orpc/client";

export type Application = RouterOutput["applications"]["list"][number];
export type ApplicationSummary = RouterOutput["applications"]["listSummary"][number];
export type DocumentApplication = RouterOutput["applications"]["documentLinks"][number];
export type ApplicationChoice = RouterOutput["applications"]["choices"][number] | ApplicationSummary;
// The list cache holds Dates. An agenda-only read carries epoch milliseconds.
export type AgendaApplication = Omit<RouterOutput["applications"]["agenda"]["items"][number], "appliedAt"> & {
	appliedAt: Date | number;
};
