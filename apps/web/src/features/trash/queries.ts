import { orpc } from "@/libs/orpc/client";

/** How many rows of each kind Trash loads at a time (the server's page size). */
export const TRASH_PAGE = 100;

/** Only the Trash page needs the rows. The dashboard reads their total with the document counts. */
export const trashedApplicationsQueryOptions = (offset = 0) =>
	orpc.applications.listTrash.queryOptions({ input: { limit: TRASH_PAGE, offset } });
