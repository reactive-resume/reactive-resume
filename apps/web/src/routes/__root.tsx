import type { orpc } from "@/libs/orpc/client";
import type { IconProps } from "@phosphor-icons/react";
import type { QueryClient } from "@tanstack/react-query";
import { DirectionProvider } from "@base-ui/react/direction-provider";
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { I18nProvider, useLingui } from "@lingui/react";
import { IconContext } from "@phosphor-icons/react";
import { TanStackDevtools } from "@tanstack/react-devtools";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtoolsPanel } from "@tanstack/react-query-devtools";
import { createRootRouteWithContext, HeadContent, Outlet, redirect } from "@tanstack/react-router";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";
import { MotionConfig } from "motion/react";
import { useEffect } from "react";
import { Toaster } from "@reactive-resume/ui/components/toast";
import { TooltipProvider } from "@reactive-resume/ui/components/tooltip";
import { isAppSectionPath } from "@reactive-resume/utils/app-paths";
import { isRTL } from "@reactive-resume/utils/locale";
import { BreakpointIndicator } from "@/components/layout/breakpoint-indicator";
import { NavigationFocus } from "@/components/layout/navigation-focus";
import { DialogManager } from "@/dialogs/manager";
import { SessionRecovery } from "@/features/auth/components/session-recovery";
import { CommandPalette } from "@/features/command-palette";
import { useDocumentWebMcpTools } from "@/features/documents/webmcp";
import { KeyboardShortcuts } from "@/features/keyboard-shortcuts";
import { ThemeProvider } from "@/features/theme/provider";
import { ConfirmDialogProvider } from "@/hooks/use-confirm";
import { isLocaleReady } from "@/libs/locale";
import { loadRootContext } from "@/libs/root-context";
import { getHomepageMeta } from "@/libs/seo";

type RouterContext = {
	orpc: typeof orpc;
	queryClient: QueryClient;
	preloadPage: (pathname: string) => void;
};

const iconContextValue: IconProps = { size: 16, weight: "regular" };

export const Route = createRootRouteWithContext<RouterContext>()({
	component: RootComponent,
	// index.html carries the tags that never change (charset, viewport, icons, manifest); the server adds each page's
	// canonical link, social cards and structured data. The router only keeps the title and description current.
	head: () => {
		const { title, description } = getHomepageMeta();
		return { meta: [{ title }, { name: "description", content: description }] };
	},
	beforeLoad: async ({ context, location, preload, matches }) => {
		const root = await loadRootContext(context.queryClient, {
			commit: !preload,
			loginPage: location.pathname === "/auth/login",
			redirectsSignedOut: matches.some(
				({ routeId }) =>
					routeId === "/dashboard" ||
					routeId === "/agent" ||
					routeId === "/builder/$resumeId" ||
					routeId === "/builder/letter/$coverLetterId" ||
					routeId === "/auth/" ||
					routeId === "/auth/consent",
			),
			publicPage: /^\/(?:auth(?:\/.*)?|ats-checker\/?|resume-templates\/?)?$/.test(location.pathname),
			onAuthenticated: (locale) => {
				// Fetch the screen while its translations load, including upgrades from public pages. Signed-out
				// redirects and hover preloads must not pull in an editor or dashboard they won't show.
				if (!isLocaleReady(locale) && /^\/(dashboard|builder)(?:\/|$)/.test(location.pathname)) {
					context.preloadPage(location.pathname);
				}
			},
		});
		const { aliasUrl, appUrl } = root.flags;
		// Sign-in and the editor live on APP_URL; the alias (APP_ALIAS_URL) only serves the public pages. The server
		// redirects full page loads; this catches links followed inside the app.
		if (!preload && appUrl && aliasUrl === window.location.origin && isAppSectionPath(location.pathname))
			throw redirect({ href: `${appUrl}${location.href}` });
		return root;
	},
});

function RootComponent() {
	const { theme, locale, queryClient, session } = Route.useRouteContext();
	const dir = isRTL(locale) ? "rtl" : "ltr";

	// WebMCP: browser agents can list and open the signed-in user's documents from any page.
	useDocumentWebMcpTools(session !== null);

	// The theme class is owned by ThemeProvider, which also follows the system appearance.
	useEffect(() => {
		document.documentElement.lang = locale;
		document.documentElement.dir = dir;
	}, [dir, locale]);

	return (
		<>
			<HeadContent />

			<QueryClientProvider client={queryClient}>
				{/* Only the motion preference is global. Animated features load their own components. */}
				<MotionConfig reducedMotion="user">
					<I18nProvider i18n={i18n}>
						<IconContext.Provider value={iconContextValue}>
							<ThemeProvider theme={theme}>
								<HotkeysProvider>
									<DirectionProvider direction={dir}>
										<TooltipProvider>
											<ConfirmDialogProvider>
												<NavigationFocus />
												<Outlet />
												<SessionRecovery />

												<DialogManager />
												<CommandPalette />
												<KeyboardShortcuts />
												<LocalizedToaster />

												{import.meta.env.DEV && <BreakpointIndicator />}
												{import.meta.env.DEV && (
													<TanStackDevtools
														config={{ position: "bottom-left" }}
														plugins={[
															{
																name: "TanStack Query",
																render: <ReactQueryDevtoolsPanel />,
															},
															{
																name: "TanStack Router",
																render: <TanStackRouterDevtoolsPanel />,
															},
														]}
													/>
												)}
											</ConfirmDialogProvider>
										</TooltipProvider>
									</DirectionProvider>
								</HotkeysProvider>
							</ThemeProvider>
						</IconContext.Provider>
					</I18nProvider>
				</MotionConfig>
			</QueryClientProvider>
		</>
	);
}

function LocalizedToaster() {
	useLingui();
	return <Toaster closeLabel={t`Close notification`} regionLabel={t`Notifications`} />;
}
