import type { DialogSchema } from "./schemas";
import { lazy, Suspense, useState } from "react";
import { useBreakpoint } from "@reactive-resume/ui/hooks/use-breakpoint";
import { useDialogStore } from "./store";

// The forms and their dialog or mobile sheet are only needed while one is open.
const DialogContent = lazy(() => import("./renderers").then(({ DialogContent }) => ({ default: DialogContent })));

type DialogInstanceProps = { dialog: DialogSchema };

function DialogInstance({ dialog }: DialogInstanceProps) {
	const breakpoint = useBreakpoint();
	// Rotating/resizing an open form must not replace its provider and discard its draft/import.
	const [mobileSheet] = useState(() => dialog.type === "document.new" && breakpoint === "mobile");
	return (
		<Suspense>
			<DialogContent dialog={dialog} mobileSheet={mobileSheet} />
		</Suspense>
	);
}

export function DialogManager() {
	const { activeDialog, openCount } = useDialogStore();
	return activeDialog && <DialogInstance key={openCount} dialog={activeDialog} />;
}
