import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { CrisisHeadline } from "./crisis";

// CR-47: world_events has no RLS policies for players; the only read is this SECURITY DEFINER RPC (docs/sql/0126).
export const getCrisisHeadlines = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.rpc("get_crisis_headlines" as never);
    if (error) throw new Error(error.message);
    return (data ?? []) as unknown as CrisisHeadline[];
  });
