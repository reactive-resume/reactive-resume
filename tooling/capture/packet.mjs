import { applicationPacketSchema, packetFillPlan } from "@reactive-resume/schema/applications/autofill";
import { api, contactPermission, needsFormConsent } from "./api.mjs";
const $ = (id) => document.getElementById(id);

function renderPacket({ review, approvedAt, documents }) {
	const list = document.createElement("dl");
	function row(name, value) {
		if (!value) return;
		const term = document.createElement("dt");
		term.textContent = name;
		const detail = document.createElement("dd");
		detail.textContent = value;
		list.append(term, detail);
	}
	row(review.application.company, review.application.role);
	row("Form address", review.selection.targetUrl);
	row("Approved", new Date(approvedAt).toLocaleString());
	if (review.contact) {
		const { givenName, familyName, email, phone } = review.contact;
		row("Contact", [[givenName, familyName].join(" ").trim(), email, phone].filter(Boolean).join("\n"));
	}
	row("Experience", review.experience);
	for (const answer of review.answers) row(answer.question, answer.answer);
	for (const file of documents)
		row(file.kind === "resume" ? "Resume" : "Cover letter", file.filename + " · Version " + file.versionId);
	$("packet-summary").replaceChildren(list);
}

function renderReport(report) {
	const output = $("fill-report");
	if (!Array.isArray(report?.results)) {
		output.textContent = "No report received. Check each field and attachment on the form.";
		return;
	}
	const count = report.results.filter((item) => item.status === "filled").length;
	output.textContent =
		count + " " + (count === 1 ? "item" : "items") + " filled. Check every field and attachment before you submit.";
	const list = document.createElement("ul");
	for (const item of report.results) {
		const li = document.createElement("li");
		const label =
			item.status === "filled" ? "Filled" : item.status === "skipped" ? "Kept existing value" : "Check manually";
		li.textContent = label + " · " + item.field + (item.status === "filled" ? "" : " — " + item.detail);
		list.append(li);
	}
	output.append(list);
	output.scrollIntoView?.({ block: "nearest" });
}

export function setupPacket() {
	let packet = null;
	let approvedPacket = null;
	let packetGeneration = 0;
	function setPacket(value) {
		packet = value;
		$("packet-help").hidden = !!value;
		$("choose").textContent = value ? "Change packet" : "Choose packet (.json)";
		$("approval").hidden = true;
		approvedPacket = null;
		$("packet-reviewed").checked = false;
		$("fill-packet").disabled = true;
		$("packet-summary").textContent = "";
		$("fill-report").textContent = "";
	}
	$("packet-file").addEventListener("change", async () => {
		const generation = ++packetGeneration;
		setPacket(null);

		try {
			const file = $("packet-file").files[0];
			$("packet-file").value = "";
			if (!file || file.size > 4_000_000) throw new Error("Packet missing or too large.");
			const contents = await file.text();
			if (generation !== packetGeneration) return;
			setPacket(applicationPacketSchema.parse(JSON.parse(contents)));
			renderPacket(packet);
			const plan = packetFillPlan(packet);
			if (!plan) {
				$("fill-report").textContent =
					"This form isn’t supported. Copy your reviewed answers and attach the PDFs manually.";
				return;
			}
			const [tab] = await api.tabs.query({ active: true, currentWindow: true });
			if (generation !== packetGeneration) return;
			if (tab?.url !== plan.targetUrl) {
				$("fill-report").textContent =
					"This page doesn’t match the reviewed form. Open the exact form address above, then choose the file again.";
				return;
			}
			$("approval").hidden = false;
		} catch {
			if (generation !== packetGeneration) return;
			setPacket(null);
			$("fill-report").textContent =
				"Invalid packet. Download a freshly reviewed application packet from Apply. Nothing filled.";
		}
	});
	$("packet-reviewed").addEventListener("change", () => {
		approvedPacket = !$("approval").hidden && $("packet-reviewed").checked ? packet : null;
		$("fill-packet").disabled = !approvedPacket || !packetFillPlan(approvedPacket);
	});
	$("fill-packet").addEventListener("click", async () => {
		const selectedPacket = approvedPacket;
		const generation = packetGeneration;
		const current = () => generation === packetGeneration && packet === selectedPacket;
		if (!selectedPacket || !current() || !$("packet-reviewed").checked) return;
		approvedPacket = null;
		$("packet-reviewed").checked = false;
		$("fill-packet").disabled = true;
		$("approval").hidden = true;
		$("fill-report").textContent = "Filling supported fields…";
		try {
			if (needsFormConsent && !(await api.permissions.contains(contactPermission))) {
				throw new Error("Permission changed. Go back and reopen Fill a form to allow access.");
			}
			if (!current()) return;
			const plan = packetFillPlan(selectedPacket);
			if (!plan) throw new Error("Unsupported form. Complete it manually.");
			const [tab] = await api.tabs.query({ active: true, currentWindow: true });
			if (!current()) return;
			if (!tab?.id || tab.url !== plan.targetUrl)
				throw new Error("Destination changed. Open the exact reviewed form URL; nothing filled.");
			await api.scripting.executeScript({ target: { tabId: tab.id }, world: "ISOLATED", files: ["form-fill.js"] });
			if (!current()) return;
			const [result] = await api.scripting.executeScript({
				target: { tabId: tab.id },
				world: "ISOLATED",
				func: (plan) => globalThis.RRFormFill(plan),
				args: [plan],
			});
			if (!current()) return;
			renderReport(result?.result);
		} catch (error) {
			if (!current()) return;
			$("fill-report").textContent =
				error instanceof Error ? error.message : "Filling failed. Attach exact downloads and copy answers manually.";
		}
	});
	return () => {
		++packetGeneration;
		setPacket(null);
		$("packet-file").value = "";
	};
}
