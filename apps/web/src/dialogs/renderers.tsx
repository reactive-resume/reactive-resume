import type { DialogSchema } from "./schemas";
import { Dialog } from "@reactive-resume/ui/components/dialog";
import { Sheet } from "@reactive-resume/ui/components/sheet";
import { ChangePasswordDialog } from "./auth/change-password";
import { DisableTwoFactorDialog } from "./auth/disable-two-factor";
import { EnableTwoFactorDialog } from "./auth/enable-two-factor";
import { SetPasswordDialog } from "./auth/set-password";
import { ResumeDialog } from "./resume";
import { useDialogStore } from "./store";
import { NewDocumentDialog } from "@/features/documents/new-document-dialog";

export const renderDialog = (dialog: DialogSchema, mobileSheet = false) => {
	switch (dialog.type) {
		case "auth.change-password":
			return <ChangePasswordDialog />;
		case "auth.set-password":
			return <SetPasswordDialog />;
		case "auth.two-factor.enable":
			return <EnableTwoFactorDialog />;
		case "auth.two-factor.disable":
			return <DisableTwoFactorDialog />;
		case "document.new":
			return <NewDocumentDialog data={dialog.data} mobileSheet={mobileSheet} />;
		case "resume.update":
			return <ResumeDialog mode="update" data={dialog.data} />;
		case "resume.duplicate":
			return <ResumeDialog mode="duplicate" data={dialog.data} />;
	}
};

type DialogContentProps = { dialog: DialogSchema; mobileSheet: boolean };

export function DialogContent({ dialog, mobileSheet }: DialogContentProps) {
	const { open, onOpenChange } = useDialogStore();
	const Layer = mobileSheet ? Sheet : Dialog;
	return (
		<Layer open={open} onOpenChange={onOpenChange}>
			{renderDialog(dialog, mobileSheet)}
		</Layer>
	);
}
