import type { client } from "./client";
import type { AiVoiceOperation } from "@reactive-resume/ai/types";
import { t } from "@lingui/core/macro";
import { createElement } from "react";
import { isSharingApproved, sharingKind, voiceRecipient, webRecipient } from "@reactive-resume/ai/sharing";
import { aiConfiguredModels, aiModelForTask, aiTaskForOperation } from "@reactive-resume/ai/task-models";
import { aiDestination, NO_AI_DESTINATION, supportsNativeWebSearch } from "@reactive-resume/ai/types";
import { dataKindNoun, readSharing, rememberSharing } from "./ai-sharing";
import { confirmOperation } from "@/hooks/use-confirm";

type ConsentApi = Pick<typeof client, "aiProviders" | "agent" | "webAccess" | "ai" | "auth">;
let dialogs: Promise<unknown> = Promise.resolve();

/**
 * Every upload, send and generation names its destination before any provider receives data. How often it asks is the
 * account's setting on this browser; schedules, connection tests, moving a conversation and requests without an AI
 * connection always ask.
 */
export async function authorizeAiRequest(
	path: readonly string[],
	input: unknown,
	api: ConsentApi,
	signal?: AbortSignal,
): Promise<{ aiDestination?: string; webDestination?: string; nativeSearchFallback?: boolean } | undefined> {
	const operation = path.join(".");
	const fields = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
	const scheduled = operation === "career.saveSchedule" && fields.enabled !== false && fields.kind !== "follow-up";
	const test = operation === "aiProviders.test";
	const rebind = operation === "agent.threads.update" && typeof fields.aiProviderId === "string";
	const chat = operation === "agent.messages.send" || operation === "agent.attachments.create";
	if (
		!scheduled &&
		!test &&
		!rebind &&
		!chat &&
		!(
			path[0] === "ai" &&
			path[1] !== "reportContent" &&
			path[1] !== "capabilities" &&
			path[1] !== "writingReview" &&
			path[1] !== "usage"
		) &&
		!(path[0] === "applications" && path[1] === "ai") &&
		operation !== "coverLetters.draft" &&
		operation !== "career.generate" &&
		operation !== "career.suggestTargetRoles" &&
		operation !== "career.voice.speak" &&
		operation !== "career.voice.transcribe"
	)
		return;
	const nativeSearchRequested =
		operation === "applications.ai.searchPostings" && typeof fields.aiProviderId === "string";
	const webOnly =
		(operation === "applications.ai.searchPostings" && !nativeSearchRequested) ||
		(scheduled && fields.kind === "discovery");
	const optionalAi = operation === "applications.ai.parsePosting";
	const voiceKind =
		operation === "career.voice.speak"
			? "speech"
			: operation === "career.voice.transcribe"
				? "transcription"
				: undefined;
	const voice: AiVoiceOperation | undefined =
		voiceKind && typeof fields.model === "string" ? { kind: voiceKind, model: fields.model } : undefined;
	if (voiceKind && !voice) throw new Error(t`Choose a voice model before sharing data.`);
	const options = signal ? { signal } : {};
	const resolve = async (approvedId?: string) => {
		// Always re-read the binding and provider settings together. A cached thread
		// could point at a different destination by the time the dialog closes.
		const threadId = chat ? fields.threadId : rebind && !approvedId ? fields.id : undefined;
		const [providers, thread] = await Promise.all([
			api.aiProviders.list({}, options),
			typeof threadId === "string" ? api.agent.threads.recipient({ id: threadId }, options) : undefined,
		]);
		const id =
			chat && thread
				? thread.aiProviderId
				: (fields.aiProviderId ?? fields.providerId ?? (test ? fields.id : undefined) ?? approvedId);
		const usable = providers.filter((p) => p.enabled && p.testStatus === "success");
		const provider =
			providers.find((p) => p.managed) ??
			(id ? providers.find((p) => p.id === id && (test || usable.includes(p))) : usable[0]);
		const currentLabel = rebind && thread ? providers.find((p) => p.id === thread.aiProviderId)?.label : undefined;
		return { provider, currentLabel };
	};
	// Keep independent account checks before queuing, before showing the dialog and after approval.
	const accountId = await api.auth.currentAccount({}, options);
	const result = dialogs.then(async () => {
		signal?.throwIfAborted();
		const { provider, currentLabel } = webOnly ? {} : await resolve();
		// Reading a public posting/search works without AI and keeps its manual fallback.
		if (!provider && !optionalAi && !webOnly) throw new Error(t`Choose a tested AI provider before sharing data.`);
		if (provider && !provider.recipientVersion)
			throw new Error(t`Update this server before approving an AI destination.`);
		if (
			operation === "career.suggestTargetRoles" &&
			(!provider || fields.providerId !== provider.id || fields.recipientVersion !== provider.recipientVersion)
		)
			throw new Error(t`Your AI settings changed. Nothing was sent; try again.`);
		if (!provider && optionalAi) {
			const capability = await api.ai.capabilities({}, options).catch(() => null);
			if (!capability?.explicitNoAi)
				throw new Error(
					t`This server cannot confirm reading without AI. Save the posting manually or update the server.`,
				);
		}
		const messageContext =
			fields.context && typeof fields.context === "object" ? (fields.context as Record<string, unknown>) : {};
		const eligibleForNativeSearch =
			provider &&
			supportsNativeWebSearch(provider) &&
			(nativeSearchRequested || (chat && messageContext.web !== false));
		const nativeCapabilities = eligibleForNativeSearch
			? await api.ai.capabilities({}, options).catch(() => null)
			: null;
		const nativeSearchFallback = eligibleForNativeSearch && nativeCapabilities?.nativeWebSearch === 1;
		if (nativeSearchRequested && !nativeSearchFallback)
			throw new Error(t`This server or AI connection doesn't support native web search.`);
		const nativeSearchNotice =
			nativeSearchFallback && chat
				? t`If web access rejects its key or quota, this AI connection may retry the search using its own search service. This can add AI requests and charges.`
				: "";
		const destination = provider ? aiDestination(provider, voice) : NO_AI_DESTINATION;
		const web =
			nativeSearchFallback ||
			(path[0] === "applications" &&
				!["applications.ai.prepare", "applications.ai.proposeEvidence", "applications.ai.tailorResume"].includes(
					operation,
				)) ||
			scheduled ||
			(chat &&
				fields.context &&
				typeof fields.context === "object" &&
				"web" in fields.context &&
				fields.context.web === true);
		const access = web ? await api.webAccess.status({}, options) : null;
		if (webOnly && !access?.search)
			throw new Error(t`Set up web search in Settings before enabling discovery. AI is not required.`);
		const reviewData =
			operation === "applications.ai.prepare"
				? t`Shares resume, posting and pasted questions. Answer drafts also use your letter, career preferences, application notes and contacts, and enabled Knowledge facts and stories. Context may be excerpted. Web access is off. Review before saving; nothing is submitted.`
				: operation === "applications.ai.proposeEvidence"
					? t`Shares only the selected Knowledge statement, resume and posting. Other Knowledge, private notes and web access are excluded. Review the bullet before accepting.`
					: operation === "applications.ai.tailorResume"
						? t`Shares only resume and posting. Knowledge, private notes and web access are excluded. Review proposals before accepting; the original stays unchanged.`
						: null;
		const data =
			reviewData ??
			(webOnly
				? t`Only the search query and search countries go to your server's web search service. Resumes, Knowledge, application profiles and saved answers are not sent. The search service may charge. Results wait in Today; no applications are submitted.`
				: operation === "career.suggestTargetRoles"
					? t`Only the resume you selected and enabled shared Knowledge you opted into are sent through your server to this AI connection for editable target-role drafts. Application profiles, saved answers and private application facts are excluded.`
					: voice?.kind === "speech"
						? t`Only the text to read aloud is sent to this speech model.`
						: voice?.kind === "transcription"
							? t`Only your recording is sent to this transcription model. The returned transcript is saved to your account.`
							: test
								? t`A test prompt and saved API key.`
								: rebind
									? t`Earlier messages and attachments in this conversation will be sent to this destination when you send again.`
									: operation === "ai.improve"
										? t`The selected line, surrounding field text, and your rewrite instructions.`
										: operation === "ai.parsePdf"
											? t`The complete PDF file.`
											: operation === "ai.parseDocx"
												? t`The Word document's text.`
												: operation === "ai.atsReview"
													? t`Your resume text, selected passages, and check findings.`
													: operation === "applications.ai.parsePosting"
														? t`The posting text or retrieved page. Links also go to the reader and the site being read.`
														: operation === "applications.ai.searchPostings"
															? t`Only your search query and search countries go to this AI connection if web access rejects its key or quota. No document, Knowledge or application context is added. The provider's search may charge.`
															: operation === "coverLetters.draft"
																? t`The selected resume and this letter's recipient and posting information.`
																: t`Your request and the relevant document, posting, notes, selected Knowledge, conversation history and attachments enabled for this action.`);
		if ((await api.auth.currentAccount({}, options)) !== accountId) throw new Error(t`The account changed. Try again.`);
		signal?.throwIfAborted();
		const reader = access?.provider;
		const webNotice =
			scheduled && fields.kind === "discovery"
				? reader
					? t`Found posting links are read by Reactive Resume and, when needed, ${reader} and the sites being read. The reader may charge.`
					: t`Found posting links are read by Reactive Resume and the sites being read.`
				: web
					? t`Web destination: ${access?.searxng ? t`your server's search service` : (access?.provider ?? t`built-in reader`)}.`
					: "";
		const task = aiTaskForOperation(operation);
		const disclosedModel = provider
			? (voice?.model ??
				(test
					? aiConfiguredModels(provider).join(", ")
					: operation === "applications.ai.prepare"
						? [...new Set([provider.model, aiModelForTask(provider, "capable")])].join(", ")
						: rebind
							? aiModelForTask(provider, "capable")
							: task
								? aiModelForTask(provider, task)
								: provider.model))
			: "";
		const destinationLabel = provider
			? `${provider.label} · ${disclosedModel} · ${provider.baseURL ?? provider.provider}`
			: t`No AI provider is used for this operation.`;
		const notice = `${data}\n\n${webNotice} ${nativeSearchNotice} ${scheduled ? t`This allows recurring processing until you turn the schedule off.` : ""} ${t`Provider retention follows its own policy. Your provider may charge for this request.`}`;
		const sharing = readSharing(accountId);
		const request =
			provider && !scheduled && !rebind && !test
				? {
						connection: aiDestination(provider),
						kind: sharingKind(operation),
						...(voice
							? { recipient: voiceRecipient(voice) }
							: access
								? { recipient: webRecipient(access.revision, nativeSearchFallback === true) }
								: {}),
					}
				: undefined;
		const approved =
			request && provider ? isSharingApproved(sharing.mode, sharing.approvals[provider.id], request) : false;
		let remember = request !== undefined && sharing.mode !== "ask";
		const alwaysAllowNotice =
			request && sharing.mode === "allow"
				? `\n\n${t`Always allow is on, so most requests to this connection won't ask again. New web or voice services, schedules and connection tests still ask.`}`
				: "";
		const allowed =
			approved ||
			(await confirmOperation(
				rebind && provider
					? t`Use ${provider.label} for this conversation?`
					: provider
						? t`Share data with ${provider.label}?`
						: t`Use web access?`,
				{
					description: rebind
						? createElement(
								"div",
								{ className: "grid gap-3" },
								createElement(
									"code",
									{
										className: "block rounded-md bg-sunken p-3 font-mono text-xs break-all whitespace-pre-wrap",
										dir: "ltr",
									},
									destinationLabel,
								),
								createElement("p", { className: "whitespace-pre-line" }, notice),
							)
						: `${destinationLabel}\n\n${notice}${alwaysAllowNotice}`,
					...(request && sharing.mode === "first"
						? {
								checkbox: {
									label: t`Don't ask again for ${dataKindNoun(request.kind)}`,
									hint: t`Asks again if the connection changes`,
									onCheckedChange: (checked: boolean) => {
										remember = checked;
									},
								},
							}
						: {}),
					confirmText: rebind
						? t`Use this destination`
						: scheduled
							? t`Allow scheduled sharing`
							: t`Allow this operation`,
					cancelText: rebind ? (currentLabel ? t`Keep ${currentLabel}` : t`Keep current connection`) : t`Don't share`,
					...(signal ? { signal } : {}),
				},
			));
		signal?.throwIfAborted();
		if (!allowed) throw new DOMException(t`Data sharing canceled. Nothing was sent to the AI provider.`, "AbortError");
		const [settings, webSettings] = await Promise.all([
			webOnly ? undefined : resolve(provider?.id),
			access ? api.webAccess.status({}, options) : undefined,
		]);
		const current = settings?.provider;
		if (provider ? !current || aiDestination(current, voice) !== destination : current)
			throw new Error(t`Your AI settings changed. Nothing was sent; try again.`);
		if (access && webSettings?.revision !== access.revision)
			throw new Error(t`Your web settings changed. Nothing was sent; try again.`);
		if ((await api.auth.currentAccount({}, options)) !== accountId) throw new Error(t`The account changed. Try again.`);
		signal?.throwIfAborted();
		// Kept only once the destination approved is still the one that gets the data.
		if (request && provider && !approved && remember) rememberSharing(accountId, provider.id, request, sharing);
		return {
			...(destination ? { aiDestination: destination } : {}),
			...(nativeSearchFallback ? { nativeSearchFallback: true } : {}),
			...(access ? { webDestination: access.revision } : {}),
		};
	});
	dialogs = result.catch(() => undefined);
	return await result;
}
