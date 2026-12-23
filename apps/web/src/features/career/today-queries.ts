import { orpc } from "@/libs/orpc/client";

export const todayNotifications = () => orpc.career.notifications.queryOptions({ input: {} });
export const recentDocuments = () => orpc.documents.list.queryOptions({ input: { sort: "edited", limit: 2 } });
