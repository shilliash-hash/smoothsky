import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import type { VacationStatus } from "./vacation";

// RPCs from supabase/migrations/0104_cr30_company_vacation_mode.sql (not yet in generated types).
type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
async function call(db: { rpc: unknown }, fn: string, args?: Record<string, unknown>) {
  const result = await (db.rpc as Rpc).call(db, fn, args);
  if (result.error) throw new Error(result.error.message);
  return result.data as VacationStatus | null;
}
export const getVacationStatus = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => call(context.supabase, "get_vacation_status"));
export const startVacation = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ days: z.number().int().min(1).max(60) }))
  .handler(async ({ data, context }) => call(context.supabase, "start_vacation", { p_days: data.days }));
export const endVacationEarly = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => call(context.supabase, "end_vacation_early"));
