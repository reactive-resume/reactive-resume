import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { pendingOpportunities } from "@reactive-resume/schema/career-schedule";
import { orpc } from "@/libs/orpc/client";

/** The schedule actions and the list must agree even before an undoable dismissal reaches the server. */
export function useRoleReview(enabled: boolean) {
	const {
		data: rows,
		isError,
		refetch,
	} = useQuery({ ...orpc.career.opportunities.queryOptions({ input: {} }), enabled });
	const [hidden, setHidden] = useState<string[]>([]);
	const [{ query, revision }, setReview] = useState<{ query: string | null; revision: number }>({
		query: null,
		revision: 0,
	});
	const target = useRef<HTMLElement>(null);
	const { roles, queries } = useMemo(() => {
		const result = pendingOpportunities(rows, query, new Set(hidden));
		result.roles.sort(
			(a, b) => new Date(b.firstSeenAt).getTime() - new Date(a.firstSeenAt).getTime() || a.id.localeCompare(b.id),
		);
		return result;
	}, [rows, query, hidden]);

	// Reopening the same search and clearing the filter both start a fresh selection.
	const show = (query: string | null) => setReview((current) => ({ query, revision: current.revision + 1 }));
	useEffect(() => {
		if (!revision) return;
		target.current?.focus({ preventScroll: true });
		target.current?.scrollIntoView({ block: "start" });
	}, [revision]);

	return { rows, isError, refetch, setHidden, roles, queries, query, revision, show, target };
}
