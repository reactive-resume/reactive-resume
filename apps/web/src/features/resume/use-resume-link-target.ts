import { useQuery, useQueryClient } from "@tanstack/react-query";
import { orpc } from "@/libs/orpc/client";

/** Share one linked resume title across Fit and the letter panels. Keep the library snapshot’s original expiry. */
export function useResumeLinkTarget(id: string | null | undefined) {
	const client = useQueryClient();
	const library = () => client.getQueryState(orpc.documents.list.queryOptions({ input: { trashed: false } }).queryKey);
	const { data } = useQuery({
		...orpc.resume.getLinkTarget.queryOptions({ input: { id: id ?? "" } }),
		enabled: !!id,
		initialData: () => {
			if (!id) return;
			const list = library();
			if (!list?.data || list.status !== "success" || list.isInvalidated || list.fetchStatus !== "idle") return;
			const resume = list.data.find((item) => item.type === "resume" && item.id === id);
			if (resume) return { id, name: resume.name, isPublic: resume.isPublic };
		},
		initialDataUpdatedAt: () => library()?.dataUpdatedAt,
	});
	return data;
}
