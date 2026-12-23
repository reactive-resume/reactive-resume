import type { Application, ApplicationSummary } from "./types";
import type { QueryClient } from "@tanstack/react-query";
import { applicationDetailQueryKey, applicationsListQueryKey } from "./queries";

/** The web app talks to one server, as one account per page load: one scope for its stage baselines. */
export const STAGE_SCOPE = "";

/** An application as this page has it: its list row, or its open detail. */
export const listedApplication = (queryClient: QueryClient, id: string) =>
	queryClient.getQueryData<ApplicationSummary[]>(applicationsListQueryKey())?.find((item) => item.id === id) ??
	queryClient.getQueryData<Application>(applicationDetailQueryKey(id));
