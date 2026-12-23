import type { ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { Suspense, useDeferredValue, useState } from "react";
import { Spinner } from "@reactive-resume/ui/components/spinner";

type DeferredOverlayProps = { open: boolean; children: ReactNode };

/** Start a lazy sheet on first use. Keep it mounted for close animations, focus restoration and draft cleanup. */
export function DeferredOverlay({ open, children }: DeferredOverlayProps) {
	const [mounted, setMounted] = useState(open);
	// Keep the spinner visible while React prepares the first open in the background.
	// A newly mounted Suspense fallback can otherwise delay even a cached import.
	const requested = useDeferredValue(open || mounted);
	if (open && requested && !mounted) setMounted(true);
	if (!open && !mounted) return null;
	const loading = <Spinner aria-label={t`Loading`} className="fixed inset-0 z-50 m-auto size-6" />;
	return <Suspense fallback={loading}>{mounted ? children : loading}</Suspense>;
}
