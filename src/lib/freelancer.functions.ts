import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { AirlineExitQuote, AirlineExitResult, ConversionResult, FreelancerStatus } from "./freelancer";

// CR-97 RPCs (docs/sql/0192) are not in the generated types yet: same untyped handle as CR-48.
type UntypedRpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
const call = async (db: { rpc: unknown }, fn: string, args: Record<string, unknown> = {}) =>
  (db.rpc as UntypedRpc).call(db, fn, args);

/** One small read (~0.6 KB). Returns null while docs/sql/0192 is not installed, so the screens stay as before. */
export const getFreelancerStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<FreelancerStatus | null> => {
    const { data, error } = await call(context.supabase, "freelancer_status");
    if (error?.code === "PGRST202") return null;
    if (error) throw new Error(error.message);
    return data as FreelancerStatus;
  });

export const startFreelancer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ callsign: z.string().trim().regex(/^[A-Za-z0-9 _.-]{3,24}$/), home: z.string().trim().min(2).max(8) }))
  .handler(async ({ data, context }) => {
    const { error } = await call(context.supabase, "start_freelancer", { p_callsign: data.callsign, p_home: data.home.toUpperCase() });
    if (error) throw new Error(error.message);
    return true;
  });

export const restartFreelancer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { error } = await call(context.supabase, "freelancer_restart");
    if (error) throw new Error(error.message);
    return true;
  });

/** `early` = the player accepted the smaller terms on screen; without it the server rejects an unfinished goal. */
export const convertToAirline = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ name: z.string().trim().min(3).max(60), code: z.string().trim().min(3).max(4), home: z.string().trim().min(2).max(8), early: z.boolean() }))
  .handler(async ({ data, context }): Promise<ConversionResult> => {
    const { data: result, error } = await call(context.supabase, "convert_to_airline", { p_name: data.name, p_icao: data.code.toUpperCase(), p_home: data.home.toUpperCase(), p_early: data.early });
    if (error) throw new Error(error.message);
    return result as ConversionResult;
  });

/** CR-115: loaded only when the closing window is opened. POST because the database simulates the closing and rolls it back. */
export const getAirlineExitQuote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AirlineExitQuote> => {
    const { data, error } = await call(context.supabase, "airline_exit_quote");
    if (error) throw new Error(error.message);
    return data as AirlineExitQuote;
  });

export const closeAirline = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ confirm: z.string().trim().length(3) }))
  .handler(async ({ data, context }): Promise<AirlineExitResult> => {
    const { data: result, error } = await call(context.supabase, "airline_exit", { p_confirm: data.confirm.toUpperCase() });
    if (error) throw new Error(error.message);
    return result as AirlineExitResult;
  });
