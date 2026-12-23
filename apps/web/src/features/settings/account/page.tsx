import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouteContext, useRouter, useSearch } from "@tanstack/react-router";
import { useEffect } from "react";
import { Button } from "@reactive-resume/ui/components/button";
import { Icon } from "@reactive-resume/ui/components/icon";
import { toast } from "@reactive-resume/ui/components/toast";
import { DataSection } from "./data";
import { ProfileSection } from "./profile";
import { SecuritySection } from "./security";
import { clearAccountData } from "@/libs/auth/clear-account-data";
import { authClient } from "@/libs/auth/client";
import { getSession } from "@/libs/auth/session";
import { sessionQueryKey } from "@/libs/root-context";

export function AccountSettings() {
	const { session } = useRouteContext({ from: "/dashboard" });
	const { deleteAccount, forAccount } = useSearch({ from: "/dashboard/settings/account" });
	const router = useRouter();
	// Reuse the route's recent read. Check again on focus or reconnect. BoundSettings independently
	// checks the live browser session on account-specific links.
	const { data: current } = useQuery({
		queryKey: sessionQueryKey,
		queryFn: getSession,
		enabled: !forAccount,
		staleTime: 5_000,
		refetchOnWindowFocus: true,
		refetchOnReconnect: true,
	});
	const changed = current !== undefined && current?.user.id !== session.user.id;
	useEffect(() => {
		if (changed) void router.invalidate();
	}, [changed, router]);
	if (changed) return null;

	return (
		<>
			<ProfileSection session={session} />
			<SecuritySection user={current?.user ?? session.user} />
			<DataSection openDeletion={deleteAccount ?? false} />
			{/* Larger screens sign out from the Settings rail. */}
			<div className="lg:hidden">
				<SignOutButton />
			</div>
		</>
	);
}

function SignOutButton() {
	const router = useRouter();
	const navigate = useNavigate();
	const queryClient = useQueryClient();

	return (
		<Button
			variant="secondary"
			onClick={async () => {
				try {
					const result = await authClient.signOut();
					if (result.error) throw result.error;
					clearAccountData(queryClient);
					await navigate({ to: "/" });
					void router.invalidate();
				} catch {
					toast.add({ type: "error", description: t`Couldn't sign out. Try again.` });
				}
			}}
		>
			<Icon name="sign-out" size={18} />
			<Trans>Sign out</Trans>
		</Button>
	);
}
