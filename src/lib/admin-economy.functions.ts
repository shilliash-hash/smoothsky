import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** CR-145: Admin -> Player earnings. Read-only RPCs (docs/sql/0230), aggregated in SQL and called only when the admin opens the report. */
export const ECONOMY_DAYS = [7, 30, 90] as const;
export type EconomyDays = (typeof ECONOMY_DAYS)[number];
export type EconomyGroup = {
  id: string; model: string | null; tier: number | null; flights: number; pilots: number; hours: number;
  revenue: number; fuel: number; net: number; losses: number; median_hour: number | null;
};
export type EconomyPlayer = {
  user_id: string; name: string; company: string | null; icao_code: string | null; type: "AIRLINE" | "FREELANCER" | "CONTRACT";
  flights: number; for_others: number; hours: number; net: number; losses: number; result: number; balance: number | null;
};
export type EconomyLedgerRow = { type: string; operating: boolean; amount: number; entries: number; players: number };
export type EconomyReport = {
  generated_at: string; days: number; total: EconomyGroup; aircraft: EconomyGroup[]; tiers: EconomyGroup[]; kinds: EconomyGroup[];
  ledger: EconomyLedgerRow[]; players_total: number; players: EconomyPlayer[];
};
export type EconomyFlight = {
  id: string; completed_at: string; flight_number: string | null; origin: string; destination: string; aircraft: string | null; ownership: string | null;
  kind: string; distance_nm: number; hours: number; revenue: number; fuel: number; net: number; for_company: string | null; hired_pilot: boolean;
};
export type EconomyPlayerPage = {
  flights: EconomyFlight[]; has_more: boolean;
  /** Only on the first page. */
  ledger: { source: "COMPANY" | "WALLET"; type: string; operating: boolean; amount: number; entries: number }[] | null;
};

const fail = (e: { code?: string; message: string }) => new Error(e.code === "PGRST202" ? "Player earnings need migration docs/sql/0230 first." : e.message);
const days = z.union([z.literal(7), z.literal(30), z.literal(90)]);

export const getEconomyReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ days }))
  .handler(async ({ context, data }) => {
    const r = await context.supabase.rpc("admin_economy_report" as never, { p_days: data.days } as never);
    if (r.error) throw fail(r.error);
    return r.data as unknown as EconomyReport;
  });

export const getEconomyPlayer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ userId: z.string().uuid(), days, beforeAt: z.string().max(40).nullable(), beforeId: z.string().uuid().nullable() }))
  .handler(async ({ context, data }) => {
    const r = await context.supabase.rpc("admin_economy_player" as never, {
      p_user: data.userId, p_days: data.days, p_before_at: data.beforeAt, p_before_id: data.beforeId,
    } as never);
    if (r.error) throw fail(r.error);
    return r.data as unknown as EconomyPlayerPage;
  });
