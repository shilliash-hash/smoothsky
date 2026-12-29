import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { canUseCachedSession } from "@/lib/query-resilience";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  // CR-130: the game behind the login has nothing for search engines; without this every /dashboard, /market... was indexable.
  head: () => ({ meta: [{ name: "robots", content: "noindex, follow" }] }),
  beforeLoad: async () => {
    const { data: local } = await supabase.auth.getSession();
    const { data, error } = await supabase.auth.getUser();
    if (data.user) return { user: data.user };
    // A sleeping/offline tab is not a sign-out. RPCs still enforce auth on every request.
    if (local.session && error && canUseCachedSession(error)) return { user: local.session.user };
    throw redirect({ to: "/auth" });
  },
  component: () => <Outlet />,
});
