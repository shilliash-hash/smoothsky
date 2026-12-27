import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** CR-118: Admin -> Activation funnel. One read-only RPC (docs/sql/0213) that returns aggregate counts only. */
export type FunnelStepId = "registered" | "career" | "dispatch" | "acars" | "pirep1" | "pirep2";
export type FunnelStep = { id: FunnelStepId; accounts: number; median_hours: number | null };
export type FunnelWindow = { days: number | null; fresh_48h: number; steps: FunnelStep[] };
export type ActivationFunnel = { generated_at: string; invited_no_account: number; windows: FunnelWindow[] };

export const getActivationFunnel = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<ActivationFunnel> => {
    const r = await context.supabase.rpc("admin_activation_funnel" as never);
    if (r.error) throw new Error(r.error.code === "PGRST202" ? "The activation funnel needs migration docs/sql/0213 first." : r.error.message);
    return r.data as unknown as ActivationFunnel;
  });
