import type { CheckIssue } from "./issues";
import type { AtsReport } from "@reactive-resume/resume/ats";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import type { ReactNode } from "react";
import { createContext, useContext, useDeferredValue, useMemo } from "react";
import { lintResumeForAts } from "@reactive-resume/resume/ats";
import { buildIssues } from "./issues";
import { useResumeData } from "@/features/resume/builder/draft";

export type CheckResult = { data: ResumeData; report: AtsReport; issues: CheckIssue[] };

const IssueCount = createContext(0);
const Check = createContext<CheckResult | null>(null);

type ResumeChecksProps = { active: boolean; children: ReactNode };

/**
 * Analyze each draft once for the badge, Check panel and all page overlays. Only build the
 * translated cards in Check mode. Keeping this in the editor avoids caching reports for undo history.
 */
export function ResumeChecks({ active, children }: ResumeChecksProps) {
	const data = useDeferredValue(useResumeData());
	const report = useMemo(() => (data ? lintResumeForAts(data) : null), [data]);
	const result = useMemo(() => {
		if (!active || !data || !report) return null;
		return { data, report, issues: buildIssues(report, data) };
	}, [active, data, report]);

	return (
		<IssueCount value={report?.findings.length ?? 0}>
			<Check value={result}>{children}</Check>
		</IssueCount>
	);
}

export function useCheck(): CheckResult | null {
	return useContext(Check);
}

export function useOpenIssueCount(): number {
	return useContext(IssueCount);
}
