import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { PrivateHangarStatus } from "./private-hangar";

// CR-99 RPCs (docs/sql/0194) are not in the generated types yet: same untyped handle as CR-48.
type UntypedRpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
const call = async (db: { rpc: unknown }, fn: string, args: Record<string, unknown> = {}) => (db.rpc as UntypedRpc).call(db, fn, args);

/** One small read (~0.4 KB); null while docs/sql/0194 is not installed. */
export const getPrivateHangar = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<PrivateHangarStatus | null> => {
    const { data, error } = await call(context.supabase, "private_hangar");
    if (error?.code === "PGRST202") return null;
    if (error) throw new Error(error.message);
    return data as PrivateHangarStatus;
  });

/** `companyFunds` = the owner agreed on screen that the company pays the missing part of the first aircraft. */
export const buyPrivateAircraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ type: z.string().min(1), registration: z.string().trim().max(12).optional(), companyFunds: z.boolean() }))
  .handler(async ({ data, context }) => {
    const { error } = await call(context.supabase, "buy_private_aircraft", { p_type: data.type, p_registration: data.registration || null, p_company_funds: data.companyFunds });
    if (error) throw new Error(error.message);
    return true;
  });

export const sellPrivateAircraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const { data: result, error } = await call(context.supabase, "sell_private_aircraft", { p_aircraft: data.aircraft });
    if (error) throw new Error(error.message);
    return result as { payout: number; wallet: number };
  });
