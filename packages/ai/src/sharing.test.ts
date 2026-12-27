import { describe, expect, it } from "vite-plus/test";
import { addSharingApproval, isSharingApproved, sharingKind } from "./sharing";

const chat = { connection: "v1", kind: "chat" } as const;

describe("sharing approvals", () => {
	it("asks every time in ask mode, even after an approval", () => {
		expect(isSharingApproved("ask", addSharingApproval(undefined, chat), chat)).toBe(false);
	});
	it("asks once per kind of data by default", () => {
		const approval = addSharingApproval(undefined, chat);
		expect(isSharingApproved("first", undefined, chat)).toBe(false);
		expect(isSharingApproved("first", approval, chat)).toBe(true);
		expect(isSharingApproved("first", approval, { ...chat, kind: "file" })).toBe(false);
	});
	it("asks once per connection in allow mode, then sends every kind", () => {
		expect(isSharingApproved("allow", undefined, chat)).toBe(false);
		expect(isSharingApproved("allow", addSharingApproval(undefined, chat), { ...chat, kind: "file" })).toBe(true);
	});
	it.each(["first", "allow"] as const)("asks again in %s mode when the destination changes", (mode) => {
		const approval = addSharingApproval(undefined, chat);
		expect(isSharingApproved(mode, approval, { ...chat, connection: "v2" })).toBe(false);
		expect(isSharingApproved(mode, approval, { ...chat, recipient: "exa" })).toBe(false);
		const withWeb = addSharingApproval(approval, { ...chat, recipient: "exa" });
		expect(isSharingApproved(mode, withWeb, { ...chat, recipient: "exa" })).toBe(true);
		expect(isSharingApproved(mode, withWeb, { ...chat, recipient: "tavily" })).toBe(false);
		expect(isSharingApproved(mode, withWeb, chat)).toBe(true);
	});
	it("drops approvals given to an earlier version of the connection", () => {
		const approval = addSharingApproval(addSharingApproval(undefined, chat), { connection: "v2", kind: "file" });
		expect(approval).toEqual({ connection: "v2", kinds: ["file"] });
	});
	it("groups operations by the data they send", () => {
		expect(sharingKind("agent.messages.send")).toBe("chat");
		expect(sharingKind("ai.parsePdf")).toBe("file");
		expect(sharingKind("career.voice.transcribe")).toBe("audio");
		expect(sharingKind("applications.ai.parsePosting")).toBe("posting");
		expect(sharingKind("ai.improve")).toBe("resume-and-facts");
	});
});
