// S6 · Add AI provider (a modal over S5): provider, name, key, model and base URL. Test sends one small request to
// the address shown with this key; its result appears under the key field (d2) with `success` or `error`. Typed values
// stay after an error. Save makes it the default when it's the first provider.
import { t } from "@lingui/core/macro";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { type HostInstance, ScrollView, View } from "react-native";
import Animated from "react-native-reanimated";
import {
	AI_PROVIDER_DEFAULT_BASE_URLS,
	AI_PROVIDER_DEFAULT_MODELS,
	getAIProviderSetupProblem,
	isAPIKeyOptional,
	isOpenAICompatibleProvider,
} from "@reactive-resume/ai/defaults";
import { AI_PROVIDER_DISPLAY_NAMES, type AIProvider } from "@reactive-resume/ai/types";
import { type Provider, providerCredential, providerName, providerTestError } from "./providers";
import { useAIProviders, useAIProviderActions, useDataBackend } from "@/data";
import {
	Button,
	Skeleton,
	Dialog,
	FooterBar,
	Form,
	Menu,
	MenuItem,
	motion,
	PushScreen,
	type Rect,
	Text,
	TextField,
	haptic,
	useFadeUp,
} from "@/ui";

const providers = Object.keys(AI_PROVIDER_DISPLAY_NAMES) as AIProvider[];

export function ProviderScreen() {
	const { scope } = useDataBackend();
	const params = useLocalSearchParams<{ id: string }>();
	const list = useAIProviders();
	// Only the first load shows the skeleton: a refetch under a new key (each storyboard write) must not unmount the
	// form and drop what was typed.
	const [loaded, setLoaded] = useState(false);
	if (list.data && !loaded) setLoaded(true);
	if (list.isPending && !loaded)
		return (
			<PushScreen title={t`AI provider`}>
				<Skeleton height={480} />
			</PushScreen>
		);
	if (list.isError && !loaded)
		return (
			<PushScreen title={t`AI provider`}>
				<Button label={t`Retry`} onPress={() => void list.refetch()} />
			</PushScreen>
		);
	return <ScopedProviderScreen key={`${scope}:${params.id}`} />;
}

function ScopedProviderScreen() {
	const router = useRouter();
	const actions = useAIProviderActions();
	const [lastSaved, setLastSaved] = useState<Provider>();
	const [deleting, setDeleting] = useState(false);

	const list = useAIProviders();
	const params = useLocalSearchParams<{ id: string; filled?: string }>();

	const fake = useDataBackend().backend.kind === "fake";
	const existing =
		lastSaved ?? list.data?.find((p) => p.id === (params.id === "new" && fake ? params.filled : params.id));
	const [provider, setProvider] = useState<AIProvider>((existing?.provider as AIProvider | undefined) ?? "openai");
	const [name, setName] = useState(existing?.label ?? "");
	const [apiKey, setApiKey] = useState("");
	const [model, setModel] = useState(existing?.model ?? AI_PROVIDER_DEFAULT_MODELS.openai);
	const [baseURL, setBaseURL] = useState(existing?.baseURL ?? "");
	const [problem, setProblem] = useState<"baseURL" | "apiKey" | "model" | null>(null);
	const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
	const [testing, setTesting] = useState(false);
	const [picking, setPicking] = useState<Rect | null>(null);
	const field = useRef<HostInstance>(null);
	const compatible = isOpenAICompatibleProvider(provider);
	const { changed: keyMoved, key } = providerCredential(existing, provider, baseURL, apiKey);
	const savedKey = !!existing && !keyMoved && key === undefined;
	const resetTest = () => {
		setProblem(null);
		setResult(null);
	};
	const host = (() => {
		try {
			return new URL(baseURL.trim() || AI_PROVIDER_DEFAULT_BASE_URLS[provider]).host;
		} catch {
			return baseURL.trim();
		}
	})();

	const check = () => {
		const next = getAIProviderSetupProblem(provider, { apiKey, model, baseURL }, savedKey);
		setProblem(next);
		return next === null;
	};

	const persist = async () => {
		const input = {
			label: name.trim() || providerName(provider),
			provider,
			model: model.trim(),
			baseURL: baseURL.trim(),
		};
		const saved = existing
			? await actions.update({ ...input, id: existing.id, ...(key !== undefined ? { apiKey: key } : {}) })
			: await actions.create({ ...input, apiKey: apiKey.trim() });
		// Test also saves. Re-sending the same key on Save would invalidate the successful test.
		setLastSaved(saved);
		setBaseURL(saved.baseURL ?? "");
		setApiKey("");
		return saved;
	};
	const test = async () => {
		if (testing || !check()) return;
		setTesting(true);
		try {
			const saved = await persist();
			const tested = await actions.test({ id: saved.id });
			const ok = tested.testStatus === "success";
			const latency = tested.latencyMs;
			setResult({ ok, text: ok ? t`Connected · ${latency} ms` : providerTestError(tested.testErrorKind ?? "network") });
			haptic(ok ? "success" : "error");
		} catch {
			setResult({ ok: false, text: t`Couldn't test this provider. Check its settings and try again.` });
			haptic("error");
		} finally {
			setTesting(false);
		}
	};
	const save = async () => {
		if (testing || !check()) return;
		setTesting(true);
		try {
			const saved = await persist();
			// The server requires a passing test before making a connection the default.
			if (!list.data?.some((item) => item.isDefault)) {
				const tested = await actions.test({ id: saved.id });
				if (tested.testStatus !== "success") throw new Error("Test failed.");
				await actions.setDefault({ id: saved.id });
			}
			router.back();
		} catch {
			setResult({ ok: false, text: t`Couldn't save this provider. Test the connection and try again.` });
		} finally {
			setTesting(false);
		}
	};

	const urlField = (
		<TextField
			label={compatible ? t`Base URL (required)` : t`Base URL`}
			value={baseURL}
			editable={!testing}
			onChangeText={(next) => {
				if (next.trim() !== baseURL.trim()) setApiKey("");
				setBaseURL(next);
				resetTest();
			}}
			placeholder={compatible ? "https://gateway.example.com/v1" : t`Optional`}
			keyboardType="url"
			autoCapitalize="none"
			autoCorrect={false}
			error={
				problem === "baseURL"
					? provider === "openai-responses-compatible"
						? t`Enter the API base URL without credentials, query parameters or fragments.`
						: t`Enter an http:// or https:// base URL.`
					: undefined
			}
			testID="provider-base-url"
		/>
	);
	const keyError =
		problem === "apiKey"
			? keyMoved
				? t`The saved key isn't sent to a new base URL. Enter it again.`
				: t`Enter an API key for this provider.`
			: undefined;

	return (
		<PushScreen
			title={existing && params.id !== "new" ? existing.label : t`Add AI provider`}
			back="close"
			footer={
				<FooterBar>
					<Button
						label={testing ? t`Testing…` : t`Test`}
						size="lg"
						grow
						disabled={testing}
						onPress={() => void test()}
					/>
					<Button label={t`Save`} tone="primary" size="lg" grow onPress={() => void save()} testID="provider-save" />
				</FooterBar>
			}
			overlay={
				<>
					<Dialog
						open={deleting}
						onClose={() => setDeleting(false)}
						title={t`Delete “${name}”?`}
						message={t`Its saved key is deleted.`}
						actions={[
							{
								label: t`Delete`,
								tone: "danger",
								onPress: () => {
									const id = existing?.id;
									if (id)
										void actions
											.delete({ id })
											.then(() => router.back())
											.catch(() => setResult({ ok: false, text: t`Couldn't delete this provider. Try again.` }));
								},
							},
							{ label: t`Cancel`, tone: "secondary", onPress: () => setDeleting(false) },
						]}
					/>
					{picking ? (
						<Menu open onClose={() => setPicking(null)} anchor={picking} align="start" width={342} height={368}>
							<ScrollView style={{ maxHeight: 360 }}>
								{providers.map((p) => (
									<MenuItem
										key={p}
										label={AI_PROVIDER_DISPLAY_NAMES[p]}
										onPress={() => {
											if (p !== provider) {
												setProvider(p);
												setModel(AI_PROVIDER_DEFAULT_MODELS[p]);
												setBaseURL("");
												setApiKey("");
												resetTest();
											}
											setPicking(null);
										}}
									/>
								))}
							</ScrollView>
						</Menu>
					) : null}
				</>
			}
		>
			<Form>
				<View ref={field} collapsable={false}>
					<TextField
						label={t`Provider`}
						value={providerName(provider)}
						trailingIcon="caret-down"
						testID="provider-kind"
						onPress={() =>
							!testing && field.current?.measureInWindow((x, y, width, height) => setPicking({ x, y, width, height }))
						}
					/>
				</View>
				<TextField
					label={t`Name`}
					editable={!testing}
					value={name}
					onChangeText={setName}
					placeholder={providerName(provider)}
				/>
				{compatible && urlField}
				<View style={{ gap: 8 }}>
					<TextField
						label={isAPIKeyOptional(provider) ? t`API key (optional)` : t`API key`}
						editable={!testing}
						value={apiKey}
						onChangeText={(next) => {
							setApiKey(next);
							resetTest();
						}}
						savedValue={savedKey && existing.apiKeyPreview ? `••••${existing.apiKeyPreview.slice(-4)}` : undefined}
						secureTextEntry
						autoCapitalize="none"
						autoCorrect={false}
						// An API key isn't an account password. iOS offers Passwords AutoFill and "Save Password?" for any secure
						// field unless it is marked as a one-time code ("none" still prompts).
						textContentType="oneTimeCode"
						accessibilityHint={savedKey && existing.apiKeyPreview ? t`Leave empty to keep the saved key` : undefined}
						error={keyError}
						testID="provider-key"
					/>
					{result ? <TestResult key={result.text} {...result} /> : null}
				</View>
				<TextField
					label={t`Model`}
					value={model}
					editable={!testing}
					onChangeText={(next) => {
						setModel(next);
						resetTest();
					}}
					autoCapitalize="none"
					autoCorrect={false}
					error={problem === "model" ? t`Enter a model ID.` : undefined}
					testID="provider-model"
				/>
				{!compatible && urlField}
			</Form>
			<View style={{ paddingTop: 16, paddingHorizontal: 24 }}>
				<Text variant="ui" color="ink3">
					{host
						? t`Test sends one short request to ${host}.`
						: t`Enter the API base URL of your service and test again.`}
				</Text>
			</View>
			{existing && params.id !== "new" ? (
				<View style={{ padding: 24, gap: 12 }}>
					<Button
						label={t`Make default`}
						onPress={() =>
							void actions
								.setDefault({ id: existing.id })
								.catch(() =>
									setResult({ ok: false, text: t`Test and turn on this provider before making it the default.` }),
								)
						}
					/>
					<Button label={t`Delete`} tone="dangerGhost" onPress={() => setDeleting(true)} />
				</View>
			) : null}
		</PushScreen>
	);
}

function TestResult({ ok, text }: { ok: boolean; text: string }) {
	const style = useFadeUp({ ms: motion.d2 });
	return (
		<Animated.View style={style} accessibilityLiveRegion="polite">
			<Text variant="ui" color={ok ? "accentText" : "dangerText"}>
				{text}
			</Text>
		</Animated.View>
	);
}
