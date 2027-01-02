import { QueryClient, QueryClientProvider, focusManager, isCancelledError } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { MaintenanceNoticeBar } from "@/components/game/MaintenanceBanner";
import { rememberedNotice } from "@/lib/system-maintenance";
import { supabase } from "@/integrations/supabase/client";
import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { useUserIdle } from "@/lib/use-user-idle";
import { authCacheAction, shouldRefetchOnResume } from "@/lib/window-resume";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const cancelled = isCancelledError(error) || (error instanceof Error && error.name === "CancelledError");
  const networkError = error instanceof Error && /networkerror|failed to fetch|network request failed|load failed/i.test(error.message);
  useEffect(() => {
    if (cancelled) {
      void router.invalidate().finally(() => reset());
      return;
    }
    console.error(error);
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error, cancelled, reset, router]);

  if (cancelled) return null;
  const maintenance = typeof window === "undefined" ? null : rememberedNotice(Date.now()); // CR-147: known window, server offline

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        {maintenance && <MaintenanceNoticeBar notice={maintenance} now={Date.now()} className="mb-6" />}
        <h1 className="text-xl font-semibold text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {networkError ? "The connection was interrupted. Check your connection and try again." : "Something went wrong on our end. You can try refreshing or head back home."}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button
            onClick={async () => {
              await router.options.context.queryClient.resetQueries({ predicate: query => query.state.status === "error" });
              await router.invalidate();
              reset();
            }}
          >
            Try again
          </Button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    // Replace these placeholders with the app's name and description when first building the app.
    // Each content route, / included, must still set its own head(). Never add og:image or
    // twitter:image here: every page without its own would inherit the root's preview image.
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "SmoothSky — Persistent Aviation World" },
      { name: "description", content: "Free career mod and persistent aviation world for MSFS 2020/2024 and X-Plane 12." },
      { property: "og:title", content: "SmoothSky — Persistent Aviation World" },
      { property: "og:description", content: "Free career mod and persistent aviation world for MSFS 2020/2024 and X-Plane 12." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
          ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600&family=Space+Grotesk:wght@400;500;600;700&display=swap" },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "icon", href: "/favicon.png", type: "image/png", sizes: "96x96" },
      { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();
  const isIdle = useUserIdle();
  useEffect(() => {
    focusManager.setFocused(!isIdle && !document.hidden);
  }, [isIdle]);
  useEffect(() => {
    let userId: string | null | undefined;
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      const nextUserId = session?.user.id ?? null;
      const cacheAction = authCacheAction(event, userId, nextUserId);
      userId = nextUserId;
      if (cacheAction === "none") return;
      if (cacheAction === "clear") {
        queryClient.clear();
        void router.invalidate();
        return;
      }
      void queryClient.invalidateQueries();
      void router.invalidate();
    });
    return () => data.subscription.unsubscribe();
  }, [router, queryClient]);

  useEffect(() => {
    let disposed = false;
    let recovering = false;
    let lastAttempt = 0;
    const resume = () => {
      if (disposed || recovering || document.visibilityState === "hidden" || !navigator.onLine) return;
      const now = Date.now();
      if (now - lastAttempt < 5000) return;
      lastAttempt = now;
      recovering = true;
      // getSession refreshes an expired token through the auth client's shared lock.
      // Only after it settles do outdated active queries refetch, avoiding an expired-token storm.
      void supabase.auth.getSession()
        .then(({ data, error }) => {
          if (disposed || error || !data.session) return undefined;
          const refetchAt = Date.now();
          const boardActive = queryClient.getQueryCache().findAll({ queryKey: ["operational-board"], type: "active" }).length > 0;
          return queryClient.refetchQueries(
            { type: "active", predicate: query => shouldRefetchOnResume(query, refetchAt, boardActive) },
            { cancelRefetch: false },
          );
        })
        .catch(() => undefined)
        .finally(() => { recovering = false; });
    };
    const onVisibility = () => { if (document.visibilityState === "visible") resume(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    window.addEventListener("pageshow", resume);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("pageshow", resume);
    };
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
      <TooltipProvider delayDuration={150}>
        <Outlet />
      </TooltipProvider>
      <Toaster theme="dark" />
    </QueryClientProvider>
  );
}
