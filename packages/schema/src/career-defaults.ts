import type { CareerWorkspace } from "./career";
import z from "zod";

/** The workspace tabs of one application, in the order a search happens. */
export const WORKSPACE_TABS = ["fit", "apply", "prepare", "practise", "debrief", "messages", "saved"] as const;
export const workspaceTabSchema = z.enum(WORKSPACE_TABS);
export type WorkspaceTab = z.infer<typeof workspaceTabSchema>;

export const MAX_RESUME_FACT_CHARACTERS = 2000;

export const EMPTY_WORKSPACE: CareerWorkspace = {
	answers: [],
	checklist: [],
	questions: [],
	evidence: {},
	ticks: {},
	message: "",
};
