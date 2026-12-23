import { createContext, type ReactNode } from "react";
import { useHasUsableAiProvider } from "@/features/settings/integrations/hooks/use-has-usable-ai-provider";

function useConnection() {
	const state = useHasUsableAiProvider();
	// Match the server: explicit default first, then the oldest usable provider.
	return { ...state, provider: state.usableProviders[0] ?? null };
}

export const WorkspaceConnectionContext = createContext<ReturnType<typeof useConnection> | null>(null);

/** Subscribe once for the workspace, including its generation actions, setup notices and dialogs. */
export function WorkspaceConnection({ children }: { children: ReactNode }) {
	const connection = useConnection();
	return <WorkspaceConnectionContext value={connection}>{children}</WorkspaceConnectionContext>;
}
