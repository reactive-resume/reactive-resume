import { t } from "@lingui/core/macro";
import * as React from "react";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@reactive-resume/ui/components/alert-dialog";
import { Checkbox } from "@reactive-resume/ui/components/checkbox";
import { Icon } from "@reactive-resume/ui/components/icon";
import { Input } from "@reactive-resume/ui/components/input";
import { cn } from "@reactive-resume/utils/style";
import { useClosingValue } from "./use-closing-value";
import { isImeComposing } from "@/libs/keyboard";

type AskOptions = {
	description?: React.ReactNode;
	confirmText?: string;
	variant?: "primary" | "secondary" | "danger";
	cancelText?: string;
	/** Prompts only: the text the field starts with. */
	defaultValue?: string;
	maxLength?: number;
	/** Confirmations only: a choice that goes with the answer, ticked to start with. */
	checkbox?: { label: string; hint: string; onCheckedChange: (checked: boolean) => void };
	/** An aborted request dismisses its pending confirmation. */
	signal?: AbortSignal;
	/** @deprecated Ignored. A permanent delete asks once with a plain danger button (`variant: "danger"`). */
	hold?: boolean;
};

type AskState = AskOptions & {
	id: number;
	title: string;
	/** A prompt asks for text; a confirmation only for yes or no. */
	withInput: boolean;
	resolve: (value: string | null) => void;
};

type Ask = (title: string, options: AskOptions | undefined, withInput: boolean) => Promise<string | null>;

let requestConfirm: Ask | null = null;

/** Non-React request code uses the same accessible confirmation dialog as task controls. */
export async function confirmOperation(title: string, options: AskOptions) {
	return requestConfirm ? (await requestConfirm(title, options, false)) !== null : false;
}

const AskContext = React.createContext<Ask | null>(null);

/** One dialog answers both `useConfirm` and `usePrompt`: a question, and a text field when it's a prompt. */
export function ConfirmDialogProvider({ children }: { children: React.ReactNode }) {
	const [requested, setRequested] = React.useState<AskState | null>(null);
	const [state, onOpenChangeComplete] = useClosingValue(requested);
	const input = React.useRef<HTMLInputElement>(null);
	const sequence = React.useRef(0);
	const pending = React.useRef<AskState["resolve"] | null>(null);
	const ask = React.useCallback<Ask>(
		(title, options, withInput) =>
			new Promise((resolve) => {
				if (options?.signal?.aborted) {
					resolve(null);
					return;
				}
				pending.current?.(null);
				const finish = (value: string | null) => {
					if (pending.current !== finish) return;
					pending.current = null;
					options?.signal?.removeEventListener("abort", cancel);
					setRequested(null);
					resolve(value);
				};
				const cancel = () => finish(null);
				pending.current = finish;
				options?.signal?.addEventListener("abort", cancel, { once: true });
				setRequested({ ...options, id: ++sequence.current, title, withInput, resolve: finish });
			}),
		[],
	);

	React.useEffect(() => {
		requestConfirm = ask;
		return () => {
			requestConfirm = null;
			pending.current?.(null);
		};
	}, [ask]);

	return (
		<AskContext.Provider value={ask}>
			{children}

			{state && (
				<AlertDialog
					open={requested !== null}
					onOpenChange={(open) => !open && state.resolve(null)}
					onOpenChangeComplete={onOpenChangeComplete}
				>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle className="pe-8">{state.title}</AlertDialogTitle>
							{!state.withInput && (
								<AlertDialogDescription render={<div />} className={cn(!state.description && "sr-only")}>
									{state.description}
								</AlertDialogDescription>
							)}
						</AlertDialogHeader>

						{state.withInput && (
							<Input
								key={state.id}
								ref={input}
								defaultValue={state.defaultValue ?? ""}
								maxLength={state.maxLength}
								aria-label={state.title}
								// A prompt opens with its text selected: typing replaces the name.
								onFocus={(event) => event.currentTarget.select()}
								onKeyDown={(event) => {
									if (isImeComposing(event)) return;
									if (event.key === "Enter") state.resolve(event.currentTarget.value);
								}}
							/>
						)}

						{state.withInput && (
							<AlertDialogDescription className={cn("t-caption text-ink-3", !state.description && "sr-only")}>
								{state.description}
							</AlertDialogDescription>
						)}

						{state.checkbox && (
							<label key={state.id} className="flex items-start gap-3 text-sm/5">
								<Checkbox defaultChecked onCheckedChange={state.checkbox.onCheckedChange} className="mt-px" />
								<span className="flex flex-col">
									{state.checkbox.label}
									<span className="t-caption text-ink-3">{state.checkbox.hint}</span>
								</span>
							</label>
						)}

						<AlertDialogFooter>
							<AlertDialogCancel variant="ghost" onClick={() => state.resolve(null)}>
								{state.cancelText ?? t`Cancel`}
							</AlertDialogCancel>
							<AlertDialogAction
								variant={state.hold ? "danger" : (state.variant ?? (state.withInput ? "secondary" : "primary"))}
								onClick={() => state.resolve(input.current?.value ?? "")}
							>
								{state.confirmText ?? t`Confirm`}
							</AlertDialogAction>
						</AlertDialogFooter>

						{/* calm: request to lead: AlertDialogContent has no close button; this is DialogContent's, by hand. */}
						<AlertDialogCancel
							variant="ghost"
							size="icon"
							aria-label={t`Close`}
							className="absolute inset-e-[calc(var(--dialog-pad)-8px)] top-[calc(var(--dialog-pad)-4px)]"
							onClick={() => state.resolve(null)}
						>
							<Icon name="x" />
						</AlertDialogCancel>
					</AlertDialogContent>
				</AlertDialog>
			)}
		</AskContext.Provider>
	);
}

function useAsk() {
	const ask = React.use(AskContext);
	if (!ask) throw new Error("useConfirm and usePrompt must be used within a <ConfirmDialogProvider />.");
	return ask;
}

/** Resolves true when the user confirms. */
export function useConfirm() {
	const ask = useAsk();
	return async (title: string, options?: Omit<AskOptions, "defaultValue">) =>
		(await ask(title, options, false)) !== null;
}

/** Resolves with the text entered, or null when the user cancels. */
export function usePrompt() {
	const ask = useAsk();
	return (title: string, options?: Omit<AskOptions, "hold">) => ask(title, options, true);
}
