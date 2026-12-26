import { lazyRouteComponent } from "@tanstack/react-router";

// The sheet and chat stay off other workspace tabs. Direct conversation links
// can begin loading both while the route resolves the job and its thread list.
export const CoachSheet = lazyRouteComponent(() => import("./workspace/coach-sheet"), "CoachSheet");
export const ChatView = lazyRouteComponent(() => import("./coach-chat"), "ChatView");
