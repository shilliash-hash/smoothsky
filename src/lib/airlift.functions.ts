import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { AirliftBoard, AirliftContributors } from "./airlift";

// CR-49 (docs/sql/0133): the Airlift tables have no player policies; these two SECURITY DEFINER RPCs are the only reads.
// get_airlift_board: one slim jsonb (~2 KB) — zone, progress, top 12 source regions and the caller's own rows.
export const getAirliftBoard = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.rpc("get_airlift_board" as never);
    if (error) throw new Error(error.message);
    return (data ?? null) as unknown as AirliftBoard | null;
  });

// Top 10 companies + own rank, fetched only when the player opens the contributors dialog.
export const getAirliftContributors = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ airlift: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase.rpc("get_airlift_contributors" as never, { p_airlift: data.airlift } as never);
    if (error) throw new Error(error.message);
    return (rows ?? { top: [], me: null }) as unknown as AirliftContributors;
  });
