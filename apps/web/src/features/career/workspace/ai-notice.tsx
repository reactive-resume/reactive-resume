import type { ReactNode } from "react";
import { Trans } from "@lingui/react/macro";
import { useDefaultProvider } from "../hooks";
import { SetUpAi } from "@/features/ai/set-up-ai";
import { AiProviderLoadState } from "@/features/settings/integrations/ai-provider-load-state";

type AiNoticeProps = { needs?: ReactNode; works?: ReactNode };

/** With no usable AI connection, where to add one; otherwise nothing. Tabs show their AI buttons only when one is set. */
export function AiNotice({ needs = <Trans>This needs AI.</Trans>, works }: AiNoticeProps = {}) {
	const connection = useDefaultProvider();
	if (connection.isUnavailable) return <AiProviderLoadState state={connection} />;
	// N5–N9: the first row under the tab's title.
	if (!connection.provider)
		return (
			<div className="pt-3.5">
				<SetUpAi needs={needs} works={works} />
			</div>
		);
	return null;
}
