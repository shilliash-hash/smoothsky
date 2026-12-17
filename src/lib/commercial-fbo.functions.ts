import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { CommercialSummary } from "./commercial-fbo";

// CR-45 RPCs are not in the generated Supabase types until they are regenerated after 0173.
type UntypedRpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;

export const getFboCommercialSummary = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ base: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const result = await (context.supabase.rpc as unknown as UntypedRpc).call(context.supabase, "fbo_commercial_summary", { p_base: data.base });
    if (result.error) throw new Error(result.error.message);
    return result.data as CommercialSummary;
  });

export const setFboCommercialTier = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ base: z.string().uuid(), tier: z.number().int().min(0).max(3) }))
  .handler(async ({ data, context }) => {
    const result = await (context.supabase.rpc as unknown as UntypedRpc).call(context.supabase, "set_fbo_commercial_tier", { p_base: data.base, p_tier: data.tier });
    if (result.error) throw new Error(result.error.message);
    return result.data as { fob_id: string; tier: number; cost: number; balance_after: number; weekly_upkeep: number };
  });
