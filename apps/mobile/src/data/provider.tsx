import { QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type PropsWithChildren } from "react";
import { generateId } from "@reactive-resume/utils/string";
import { fakeBackend, fixtureGeneration, isFake, subscribeFixture, seed, selectRealData } from "./fixtures";
import { guestBackend } from "./guest";
import { createAccountQueryClient } from "./query-client";
import { writeQueue, writableOperations, type QueueKind } from "./queue";
import {
	realBackend,
	type Backend,
	type MutationInputs,
	type Resource,
	type ResourceInput,
	type ResourceOutput,
} from "./resources";
import { watchQueue, syncQueued } from "./sync";
import { assertStageGate } from "./write-policy";
import { getAccountScope, useSession } from "@/auth/session";

type DataContext = { backend: Backend; scope: string | null; generation: number };
const Context = createContext<DataContext | null>(null);
export type DataProviderProps = PropsWithChildren<{ backend?: "real" | "fake" }>;
export function DataProvider({ children, backend }: DataProviderProps) {
	const session = useSession();
	const generation = useSyncExternalStore(subscribeFixture, fixtureGeneration);
	const switching = (backend === "fake" && !isFake()) || (backend === "real" && isFake());
	useEffect(() => {
		if (backend === "fake" && !isFake()) seed("storyboard");
		else if (backend === "real" && isFake()) selectRealData();
	}, [backend]);
	const selected =
		session.status === "guest"
			? guestBackend
			: backend === "fake" || (!backend && isFake())
				? fakeBackend
				: realBackend;
	const scope = selected.kind === "fake" ? "storyboard" : getAccountScope();
	const owner = useMemo(
		() => createAccountQueryClient(scope ?? "signed-out", () => !!scope && scope === getAccountScope()),
		[scope],
	);
	useEffect(() => () => owner.dispose(), [owner]);
	useEffect(
		() =>
			scope && selected.kind === "real" && session.status === "signed-in"
				? watchQueue(scope, selected, () => {
						void owner.queryClient.invalidateQueries();
					})
				: undefined,
		[scope, selected, owner, session.status],
	);
	const value = useMemo(() => ({ backend: selected, scope, generation }), [selected, scope, generation]);
	return switching ? null : (
		<Context.Provider value={value}>
			<QueryClientProvider client={owner.queryClient}>{children}</QueryClientProvider>
		</Context.Provider>
	);
}
export function useDataBackend() {
	const value = useContext(Context);
	if (!value) throw new Error("Mount DataProvider before resource hooks.");
	return value;
}
export function useResource<K extends Resource>(resource: K, input: ResourceInput<K>, enabled = true) {
	const { backend, scope, generation } = useDataBackend();
	return useQuery<ResourceOutput<K>>({
		queryKey: [scope, resource, input, backend.kind === "fake" ? generation : 0],
		queryFn: ({ signal }) => backend.read(resource, input, signal),
		// Every fake write bumps the generation: keep showing the same resource's data while it reloads, as a real
		// refetch would, so a screen that waits for data doesn't remount and lose its state. Pull-to-refresh lists
		// show their spinner only for a real refetch (`isPlaceholderData` is true meanwhile).
		placeholderData: (previous, query) =>
			JSON.stringify(query?.queryKey.slice(0, 3)) === JSON.stringify([scope, resource, input]) ? previous : undefined,
		enabled: enabled && (scope !== null || resource === "publicResume" || resource === "feedbackView"),
		...(resource === "documents" && input && "q" in input && input.q ? { gcTime: 30_000 } : {}),
		meta: { persist: scope !== null && backend.kind === "real" },
	});
}
export const useDocuments = (input: ResourceInput<"documents"> = {}, enabled = true) =>
	useResource("documents", input, enabled);
export const useResume = (id: string, enabled = true) => useResource("resume", { id }, !!id && enabled);
export const useLetter = (id: string, enabled = true) => useResource("letter", { id }, !!id && enabled);
export const useApplications = (input: ResourceInput<"applications"> = {}, enabled = true) =>
	useResource("applications", input, enabled);
export const useApplication = (id: string) => useResource("application", { id }, !!id);
export const useApplicationWorkspace = (applicationId: string) =>
	useResource("workspace", { applicationId }, !!applicationId);
export const useCareerFacts = (input: ResourceInput<"facts"> = {}) => useResource("facts", input);
export const useCareerStories = (input: ResourceInput<"stories"> = {}) => useResource("stories", input);
export const useCareerPreferences = () => useResource("preferences", {});
export const useCareerOffers = (input: ResourceInput<"offers"> = { kind: "offer" }) => useResource("offers", input);
export const useCareerSchedules = () => useResource("schedules", {});
export const useAccount = () => useResource("account", {});
export const useProfile = () => useResource("profile", {});
export const useAIProviders = () => useResource("aiProviders", {});
export const useNotifications = () => useResource("notifications", {});
export const usePublicResume = (input: ResourceInput<"publicResume">) => useResource("publicResume", input);
export const useFeedbackView = (token: string) => useResource("feedbackView", { token }, !!token);
export const useResumeVersions = (id: string) => useResource("versions", { resumeId: id }, !!id);
export const useLetterVersions = (id: string) => useResource("letterVersions", { id }, !!id);
export function useQueuedWrites() {
	const context = useDataBackend();
	const snapshot = useMemo(() => {
		if (context.scope) return writeQueue.reader(context.scope);
		const empty = { rows: [], counts: null, saving: false };
		return () => empty;
	}, [context]);
	return useSyncExternalStore<ReturnType<typeof snapshot>>(writeQueue.subscribe, snapshot);
}
export function useDataActions() {
	const { backend, scope } = useDataBackend();
	const queryClient = useQueryClient();
	const flush = async () => {
		if (!scope) throw new Error("Sign in again.");
		await syncQueued(scope, backend);
		await queryClient.invalidateQueries();
	};
	async function writeMany<K extends keyof MutationInputs>(
		operation: K,
		changes: readonly { kind: QueueKind; input: MutationInputs[K] }[],
	) {
		if (!changes.length) return;
		if (!scope || (backend.kind !== "fake" && getAccountScope() !== scope)) throw new Error("Sign in again.");
		if (!(writableOperations as readonly string[]).includes(operation))
			throw new Error("This action requires an online request.");
		for (const { input } of changes) assertStageGate(operation, input);
		if (backend.kind === "guest") {
			try {
				for (const { input } of changes) {
					if (getAccountScope() !== scope) throw new Error("Sign in again.");
					await backend.write(operation, input, scope);
				}
			} finally {
				if (getAccountScope() === scope) await queryClient.invalidateQueries();
			}
			return;
		}
		writeQueue.enqueueMany(
			scope,
			changes.map(({ kind, input }) => ({ id: generateId(), kind, operation, input })),
		);
		await flush();
	}
	return {
		write<K extends keyof MutationInputs>(kind: QueueKind, operation: K, input: MutationInputs[K]) {
			return writeMany(operation, [{ kind, input }]);
		},
		writeMany,
		flush,
	};
}
