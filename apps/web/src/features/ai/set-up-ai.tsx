import type { SetUpAiDialogProps } from "./set-up-ai-dialog";
import type { ReactNode } from "react";
import { lazy, useState } from "react";
import { SetUpAiLine } from "@/components/calm/set-up-ai-line";
import { DeferredOverlay } from "@/components/ui/deferred-overlay";
import { useHasUsableAiProvider } from "@/features/settings/integrations/hooks/use-has-usable-ai-provider";

const ConnectionDialog = lazy(() =>
	import("./set-up-ai-dialog").then(({ SetUpAiDialog }) => ({ default: SetUpAiDialog })),
);

/** Load connection forms and provider presets only when someone opens the dialog. */
export function SetUpAiDialog(props: SetUpAiDialogProps) {
	return (
		<DeferredOverlay open={props.open}>
			<ConnectionDialog {...props} />
		</DeferredOverlay>
	);
}

/** Opens the Set up AI dialog in place; render `dialog` once in the component that calls it. */
export function useSetUpAi(options: { backLabel?: ReactNode } = {}) {
	const [open, setOpen] = useState(false);
	return {
		open: () => setOpen(true),
		dialog: <SetUpAiDialog open={open} onOpenChange={setOpen} backLabel={options.backLabel} />,
	};
}

type SetUpAiProps = {
	/** What needs AI here, as a sentence: "A fit check needs AI." */
	needs: ReactNode;
	/** What works without it: "The posting's terms, your resume and your Knowledge work without it." */
	works?: ReactNode;
	/** The accent once connected ("Back to Practice"). */
	backLabel?: ReactNode;
	className?: string;
};

/**
 * N12: the Set up AI line and its dialog. It shows only when the account has no working connection, and stays quiet
 * while that is still being looked up (callers show their own loading and lookup errors).
 */
export function SetUpAi({ needs, works, backLabel, className }: SetUpAiProps) {
	const state = useHasUsableAiProvider();
	const setUp = useSetUpAi({ backLabel });
	// The dialog stays mounted once the line goes, so it can say "AI is ready".
	return (
		<>
			{!state.isUnavailable && !state.hasUsableProvider && (
				<SetUpAiLine lead={needs} onSetUp={setUp.open} {...(className ? { className } : {})}>
					{works}
				</SetUpAiLine>
			)}
			{setUp.dialog}
		</>
	);
}
