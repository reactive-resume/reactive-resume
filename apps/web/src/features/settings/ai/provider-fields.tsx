import type { AIProviderSetupFields } from "@reactive-resume/ai/defaults";
import type { AIProvider } from "@reactive-resume/ai/types";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useId, useState } from "react";
import {
	AI_PROVIDER_KEY_URLS,
	getAIProviderSetupProblem,
	isAPIKeyOptional,
	isOpenAICompatibleProvider,
} from "@reactive-resume/ai/defaults";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@reactive-resume/ui/components/collapsible";
import { Icon } from "@reactive-resume/ui/components/icon";
import { Input } from "@reactive-resume/ui/components/input";
import { Label } from "@reactive-resume/ui/components/label";
import { providerDefaults, providerLabel } from "./catalog";
import { providerOptions } from "./catalog";
import { ProviderModel } from "./provider-model";
import { Combobox } from "@/components/ui/combobox";

export type ProviderFields = AIProviderSetupFields & {
	label: string;
	/** Optional per-task overrides; empty keeps the main model. */
	fastModel: string;
	capableModel: string;
};

type ProviderFieldsProps = {
	provider: AIProvider;
	value: ProviderFields;
	onChange: (value: ProviderFields) => void;
	/** Editing: an empty key keeps the saved one. */
	keyOptional?: boolean;
	/** Editing a new address requires a new key instead of forwarding the saved one. */
	keyAgain?: boolean;
	keyError?: string | undefined;
	onProviderChange?: (provider: AIProvider) => void;
};

/** A folded group of fields: a 36px row with its current value at the end. */
const foldClassName =
	"group flex h-8 w-full items-center gap-2 rounded-md text-sm/5 [&>span:last-child]:text-[13px]/[18px]";

const secretInputProps = {
	autoComplete: "off",
	autoCorrect: "off",
	autoCapitalize: "off",
	spellCheck: false,
	"data-lpignore": "true",
	"data-1p-ignore": "true",
	"data-bwignore": "true",
} as const;

/** Shared by settings and in-place setup; callers guard submission and use form noValidate. */
export function ProviderFieldsForm({
	provider,
	value,
	onChange,
	keyOptional,
	keyAgain,
	keyError,
	onProviderChange,
}: ProviderFieldsProps) {
	const id = useId();
	const [urlTouched, setUrlTouched] = useState(false);
	const set = (patch: Partial<ProviderFields>) => onChange({ ...value, ...patch });
	const defaults = providerDefaults(provider);
	const compatible = isOpenAICompatibleProvider(provider);
	const [advanced, setAdvanced] = useState(
		Boolean(!compatible && keyOptional && value.baseURL.trim() && value.baseURL.trim() !== defaults.baseURL),
	);
	const [taskModels, setTaskModels] = useState(Boolean(value.fastModel.trim() || value.capableModel.trim()));
	const keyURL = AI_PROVIDER_KEY_URLS[provider];
	const problem = getAIProviderSetupProblem(provider, value, Boolean(keyOptional && !keyAgain));
	const explanation =
		problem === "baseURL"
			? provider === "openai-responses-compatible"
				? t`Enter the API base URL without credentials, query parameters or fragments.`
				: t`Enter an http:// or https:// base URL.`
			: problem === "apiKey"
				? t`Enter an API key for this provider.`
				: problem === "model"
					? t`Enter a model ID.`
					: null;
	const urlError = urlTouched && problem === "baseURL";
	const urlField = (
		<div className="grid gap-1.5">
			<Label htmlFor={`${id}-url`}>{compatible ? <Trans>Base URL (required)</Trans> : <Trans>Base URL</Trans>}</Label>
			<Input
				id={`${id}-url`}
				type="url"
				value={value.baseURL}
				required={compatible}
				aria-invalid={urlError || undefined}
				aria-describedby={urlError ? `${id}-url-error` : undefined}
				placeholder={defaults.baseURL || "https://gateway.example.com/v1"}
				onBlur={() => setUrlTouched(true)}
				onChange={(event) => set({ baseURL: event.target.value, ...(compatible ? { apiKey: "" } : {}) })}
				{...secretInputProps}
			/>
			{urlError && (
				<p id={`${id}-url-error`} role="alert" className="text-xs text-danger-text">
					{explanation}
				</p>
			)}
		</div>
	);
	const nameField = (
		<div className="grid gap-1.5">
			<Label htmlFor={`${id}-label`}>
				<Trans>Name</Trans>
			</Label>
			<Input
				id={`${id}-label`}
				value={value.label}
				placeholder={providerLabel(provider)}
				onChange={(event) => set({ label: event.target.value })}
			/>
		</div>
	);

	const taskModelsFold = (
		<Collapsible open={taskModels} onOpenChange={setTaskModels}>
			<CollapsibleTrigger className={foldClassName}>
				<Icon name="caret-right" size={16} className="text-ink-3 transition-transform group-aria-expanded:rotate-90" />
				<span className="flex-1 text-start text-ink">
					<Trans>Task models</Trans>
				</span>
				<span className="truncate text-ink-3">
					{value.fastModel.trim() || value.capableModel.trim() ? (
						<Trans>Fast and capable set</Trans>
					) : (
						<Trans>One model for everything</Trans>
					)}
				</span>
			</CollapsibleTrigger>
			<CollapsibleContent>
				<div className="grid gap-3 pt-3">
					<p className="text-xs leading-5 text-ink-3">
						<Trans>
							Leave either field empty to use the model above. Fast handles resume import, Improve and reading job
							postings; capable handles the assistant and letter drafts.
						</Trans>
					</p>
					<ProviderModel
						id={`${id}-fast-model`}
						label={t`Fast model`}
						hint={false}
						provider={provider}
						value={value.fastModel}
						onChange={(fastModel) => set({ fastModel })}
					/>
					<ProviderModel
						id={`${id}-capable-model`}
						label={t`Capable model`}
						hint={false}
						provider={provider}
						value={value.capableModel}
						onChange={(capableModel) => set({ capableModel })}
					/>
				</div>
			</CollapsibleContent>
		</Collapsible>
	);
	const keyField = (
		<div className="grid gap-1.5">
			<span className="flex items-baseline justify-between gap-3">
				<Label htmlFor={`${id}-key`}>
					<Trans>API key</Trans>
				</Label>
				{keyURL && (
					<a
						href={keyURL}
						target="_blank"
						rel="noopener noreferrer"
						className="text-[13px]/[18px] font-medium text-accent-text hover:underline"
					>
						<Trans>Get an API key</Trans>
					</a>
				)}
			</span>
			<Input
				id={`${id}-key`}
				type="password"
				value={value.apiKey}
				placeholder={
					keyOptional && !keyAgain
						? t`Leave empty to keep the saved key`
						: isAPIKeyOptional(provider)
							? t`Optional`
							: undefined
				}
				required={!isAPIKeyOptional(provider) && (!keyOptional || keyAgain)}
				aria-invalid={Boolean(keyError) || undefined}
				aria-describedby={
					[keyError && `${id}-key-error`, keyAgain && `${id}-key-hint`].filter(Boolean).join(" ") || undefined
				}
				onChange={(event) => set({ apiKey: event.target.value })}
				{...secretInputProps}
			/>
			{keyError && (
				<p id={`${id}-key-error`} role="alert" className="flex items-start gap-1.5 text-[13px]/[18px] text-danger-text">
					<Icon name="warning-circle" size={14} className="mt-0.5 shrink-0" />
					{keyError}
				</p>
			)}
			{!keyURL && (
				<p className="text-xs text-ink-3">
					<Trans>Get an API key from your endpoint operator.</Trans>
				</p>
			)}
			{keyAgain && (
				<p id={`${id}-key-hint`} className="text-xs leading-5 text-ink-3">
					{isAPIKeyOptional(provider) ? (
						<Trans>The saved key isn't sent to a new base URL. Enter it again if this server needs one.</Trans>
					) : (
						<Trans>The saved key isn't sent to a new base URL. Enter it again.</Trans>
					)}
				</p>
			)}
		</div>
	);

	// Editing: what the connection is (name, provider), where it sends, a replacement key, then the model.
	if (keyOptional)
		return (
			<div className="grid gap-[18px]">
				<div className="grid gap-3 sm:grid-cols-2">
					{nameField}
					<div className="grid gap-1.5">
						<Label htmlFor={`${id}-provider`}>
							<Trans>Provider</Trans>
						</Label>
						<Combobox
							id={`${id}-provider`}
							value={provider}
							showClear={false}
							columns={2}
							options={providerOptions}
							onValueChange={(next) => next && onProviderChange?.(next)}
							disabled={!onProviderChange}
						/>
					</div>
				</div>
				{urlField}
				{keyField}
				<ProviderModel
					id={`${id}-model`}
					hint={false}
					provider={provider}
					value={value.model}
					onChange={(model) => set({ model })}
				/>
				{taskModelsFold}
				{explanation && problem !== "apiKey" && !urlError && (
					<p role="status" className="text-xs text-ink-3">
						{explanation}
					</p>
				)}
			</div>
		);

	return (
		<div className="grid gap-[18px]">
			{compatible && urlField}
			{keyField}
			<ProviderModel
				id={`${id}-model`}
				hint={false}
				provider={provider}
				value={value.model}
				onChange={(model) => set({ model })}
			/>
			<div className="-my-2 grid">
				{taskModelsFold}
				{compatible ? (
					<div className="grid gap-[18px] pt-2.5">{nameField}</div>
				) : (
					<Collapsible open={advanced} onOpenChange={setAdvanced}>
						<CollapsibleTrigger className={foldClassName}>
							<Icon
								name="caret-right"
								size={16}
								className="text-ink-3 transition-transform group-aria-expanded:rotate-90"
							/>
							<span className="flex-1 text-start text-ink">
								<Trans>Name and base URL</Trans>
							</span>
							<span className="truncate text-ink-3">
								{value.label.trim() || providerLabel(provider)} ·{" "}
								{(value.baseURL.trim() || defaults.baseURL).replace(/^https?:\/\//, "").replace(/\/v\d+\/?$/, "")}
							</span>
						</CollapsibleTrigger>
						<CollapsibleContent>
							<div className="grid gap-3 pt-3">
								{nameField}
								{urlField}
							</div>
						</CollapsibleContent>
					</Collapsible>
				)}
			</div>
			{explanation && problem !== "apiKey" && !(urlError && (compatible || advanced)) && (
				<p role="status" className="text-xs text-ink-3">
					{explanation}
				</p>
			)}
		</div>
	);
}
