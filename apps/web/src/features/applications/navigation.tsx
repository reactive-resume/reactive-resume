import type { RouterOutput } from "@/libs/orpc/client";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { createContext, use } from "react";
import { applicationNavigation } from "@reactive-resume/schema/applications/navigation";
import { applicationsListQueryOptions } from "./queries";
import { orpc } from "@/libs/orpc/client";

const Navigation = createContext<ReturnType<typeof indexNavigation> | undefined>(undefined);

function indexNavigation({ active, attention, replyDueAt, sent }: ReturnType<typeof applicationNavigation>) {
	return { active, attention, replyDueAt, sent: new Map(sent.map((entry) => [entry.id, entry])) };
}

const fromBoard = (rows: Parameters<typeof applicationNavigation>[0]) => indexNavigation(applicationNavigation(rows));
const fromAgenda = ({ active, items }: RouterOutput["applications"]["agenda"]) =>
	indexNavigation({ ...applicationNavigation(items), active });

type ApplicationNavigationProps = {
	children: ReactNode;
	enabled: boolean;
	source: "board" | "today" | "career" | "offers" | "navigation";
};

/** Share a single sent-date index across all cards and the menu. If the board is already
 * available, keep following it so optimistic moves and Undo update the sidebar immediately. */
export function ApplicationNavigation({ children, enabled, source }: ApplicationNavigationProps) {
	const { data: board } = useQuery({
		...applicationsListQueryOptions(),
		enabled: (query) => enabled && (source === "board" || query.state.data !== undefined),
		subscribed: enabled,
		select: fromBoard,
	});
	const scope = source === "today" || source === "career" || source === "offers" ? source : undefined;
	const agenda = enabled && !!scope && !board;
	const { data: overview } = useQuery({
		...orpc.applications.agenda.queryOptions({ input: { scope: scope ?? "today" } }),
		enabled: agenda,
		subscribed: agenda,
		select: fromAgenda,
	});
	const compact = enabled && source === "navigation" && !board;
	const { data } = useQuery({
		...orpc.applications.navigation.queryOptions(),
		enabled: compact,
		subscribed: compact,
		gcTime: 60_000,
		select: indexNavigation,
	});
	return <Navigation value={board ?? (scope ? overview : data)}>{children}</Navigation>;
}

export const useApplicationNavigation = () => use(Navigation);
