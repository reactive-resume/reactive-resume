import { readPastedPostingHeader } from "@reactive-resume/import/job-posting";
import {
	captureInstallation,
	capturePostingUrl,
	postingCaptureSchema,
} from "@reactive-resume/schema/applications/capture";
import { api, contactPermission, needsFormConsent } from "./api.mjs";
import { setupPacket } from "./packet.mjs";

const $ = (id) => document.getElementById(id);
const hosted = "https://rxresu.me";
const description = $("description");
const clearPacket = setupPacket();
function formAccess(allowed) {
	$("packet-consent").hidden = allowed;
	$("packet-picker").hidden = !allowed;
}
$("grant").onclick = async () => {
	try {
		if (await api.permissions.request(contactPermission)) {
			formAccess(true);
			$("packet-file").focus();
			return;
		}
	} catch {
		/* A denied or unavailable permission must leave job capture usable. */
	}
	$("consent-error").textContent = "Form filling is off. You can still save jobs and copy your answers from Apply.";
};
let installation;
let posting;
let sending = false;
let clipped = false;
let linkWarning = "";
let details;
let usePostingDetails = true;

function view(id) {
	for (const panel of ["preferences", "posting", "packet-section"]) $(panel).hidden = id !== panel;
	$("settings").setAttribute("aria-expanded", String(id === "preferences"));
	$("open-packet").hidden = id !== "posting";
	if (id !== "packet-section") clearPacket();
	if (id === "preferences") {
		$("server-error").textContent = "";
		$("server").value = installation ?? hosted;
		$("server").select();
	} else if (id === "packet-section") $("back").focus();
}

function show(origin) {
	installation = origin;
	$("connection").textContent = origin;
	$("connection").title = "Change server · " + origin;
	$("applications").href = origin + "/dashboard/applications/";
	$("disconnect").hidden = origin === hosted;
	view("posting");
}

function settings() {
	view($("preferences").hidden ? "preferences" : "posting");
}
$("settings").onclick = settings;
$("connection").onclick = settings;
$("open-packet").onclick = async () => {
	view("packet-section");
	$("consent-error").textContent = "";
	formAccess(!needsFormConsent);
	if (needsFormConsent) formAccess(await api.permissions.contains(contactPermission).catch(() => false));
};
$("back").onclick = () => {
	view("posting");
	$("open-packet").focus();
};

async function changeServer(origin) {
	const controls = [$("disconnect"), $("connect").querySelector("button"), $("settings"), $("connection")];
	for (const control of controls) control.disabled = true;
	try {
		if (origin === hosted) await api.storage.local.remove("installation");
		else await api.storage.local.set({ installation: origin });
		show(origin);
		if (!posting) await preview();
	} catch {
		$("server-error").textContent = "Couldn’t change servers. Check your browser settings and try again.";
	} finally {
		for (const control of controls) control.disabled = false;
	}
}
$("connect").onsubmit = (event) => {
	event.preventDefault();
	try {
		return changeServer(captureInstallation($("server").value.trim()));
	} catch {
		$("server-error").textContent =
			"Enter an HTTPS address without a path, query or password. Localhost also supports HTTP.";
	}
};
$("disconnect").onclick = () => changeServer(hosted);

function updateActions() {
	const text = description.value.trim();
	const header = usePostingDetails && (posting.role || posting.company) ? posting : readPastedPostingHeader(text);
	$("restore").hidden = !posting.description || description.value === posting.description;
	details = {
		role: header?.role || "",
		company: header?.company || "",
		location: header?.location?.slice(0, 500) || "",
	};
	const hasText = !!text;
	$("preview").hidden = !hasText;
	$("empty").hidden = hasText;
	$("role").textContent =
		details.role || (details.company || !posting.description || !usePostingDetails ? "Job posting" : "Selected text");
	$("company").textContent = details.company;
	$("location").textContent = details.location;
	$("warning").textContent = [
		clipped ? "Only the first 20,000 characters fit. Check for missing details." : "",
		linkWarning,
	]
		.filter(Boolean)
		.join(" ");

	const link = !!posting.url && $("include-link").checked;
	$("count").textContent = description.value.length.toLocaleString() + " / 20,000";
	$("capture").hidden = !hasText;
	$("fallback").hidden = hasText || !link;
	$("next").textContent =
		hasText || link ? "You’ll confirm before saving. No AI needed." : "Paste a description to continue.";
	$("transfer-error").textContent = "";
}
$("restore").onclick = () => {
	description.value = posting.description;
	usePostingDetails = true;
	clipped = posting.truncated;
	updateActions();
	description.focus();
};
description.oninput = () => {
	if (!description.value.trim()) usePostingDetails = false;
	if (description.value.length > 20_000) {
		description.value = description.value.slice(0, 20_000);
		clipped = true;
	} else if (!description.value) clipped = false;
	if (description.value === posting.description) {
		usePostingDetails = true;
		clipped = posting.truncated;
	}
	updateActions();
};
$("include-link").onchange = updateActions;

async function preview() {
	let url = "";
	let unavailable = false;
	let result;
	try {
		const [tab] = await api.tabs.query({ active: true, currentWindow: true });
		if (!tab?.id || !/^https?:/.test(tab.url ?? "") || new URL(tab.url).origin === installation) {
			unavailable = true;
		} else {
			url = capturePostingUrl(tab.url);
			if (url.length > 2048) url = "";
			const [injected] = await api.scripting.executeScript({
				target: { tabId: tab.id },
				world: "ISOLATED",
				files: ["content.js"],
			});
			result = postingCaptureSchema.parse(injected?.result);
			// Never substitute a different page's URL if navigation raced injection.
			if (result.url !== url) {
				url = "";
				result = null;
			}
		}
	} catch {
		unavailable = true;
	}
	posting = result ?? { url, role: "", company: "", location: "", description: "", truncated: false };
	clipped = posting.truncated;
	$("loading").hidden = true;
	$("draft").hidden = false;
	$("empty-title").textContent = "Save a job";
	$("status").textContent = unavailable
		? "Open the extension on a job posting, or paste the description below."
		: "Highlight the job text and reopen the extension, or paste it below.";
	$("link-row").hidden = !posting.url;
	$("include-link").checked = !!posting.url;
	$("host").textContent = posting.url ? new URL(posting.url).host : "";
	$("address").textContent = posting.url;
	linkWarning =
		!posting.url && !unavailable
			? "Link omitted because it may contain private information. You can add a public link in Applications."
			: "";
	description.value = posting.description;
	updateActions();
}

async function review() {
	if (!posting || sending || !installation) return;
	const text = description.value.trim();
	const url = $("include-link").checked ? posting.url : "";
	if (!text && !url) return;
	sending = true;
	try {
		const capture = postingCaptureSchema.parse({
			...details,
			url,
			description: text,
			truncated: clipped,
			...(!text && { role: "", company: "", location: "", truncated: false }),
		});
		// The app consumes the fragment before review. It is never part of an HTTP request.
		await api.tabs.create({
			url: installation + "/dashboard/applications/#posting=" + encodeURIComponent(JSON.stringify(capture)),
		});
		window.close();
	} catch {
		$("transfer-error").textContent = "Couldn’t open Applications. Try again or copy the description into Save a job.";
	} finally {
		sending = false;
	}
}
$("capture").onclick = () => {
	if (description.value.trim()) return review();
};
$("fallback").onclick = () => {
	if (!description.value.trim()) return review();
};

try {
	await api.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
	const saved = await api.storage.local.get("installation");
	show(saved.installation ? captureInstallation(saved.installation) : hosted);
	await preview();
} catch {
	$("loading").textContent = "Couldn’t load your server. Choose a server in settings to try again.";
	$("open-packet").hidden = true;
}

$("settings").disabled = false;
$("connection").disabled = false;
