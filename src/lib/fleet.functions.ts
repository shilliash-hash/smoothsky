import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

export const LEASE_TERMS = [
  { weeks: 1, pct: 0.05, label: '1w · 5%' },
  { weeks: 2, pct: 0.06, label: '2w · 6%' },
  { weeks: 3, pct: 0.07, label: '3w · 7%' },
  { weeks: 4, pct: 0.09, label: '4w · 9%' },
] as const;

// Display-only mirror of sign_lease/manage_lease; SQL remains authoritative.
export function progressiveLeaseRate(purchasePrice: number, weeks: number, fallbackRate: number) {
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 52) return fallbackRate;
  if (!Number.isFinite(purchasePrice) || purchasePrice <= 0) return fallbackRate;
  const pct = LEASE_TERMS.find(term => term.weeks === weeks)?.pct ?? Math.round(0.0225 * weeks * 10_000) / 10_000;
  const total = Math.round(purchasePrice * pct * 100) / 100;
  return Math.round(total / weeks * 100) / 100;
}

const leaseBuyoutSchema = z.object({
  catalog_price: z.number(),
  airframe_hours: z.number().nullable().transform(value => value ?? 0),
  depreciated_value: z.number(),
  total_leased_weeks: z.number(),
  loyalty_discount_pct: z.number(),
  loyalty_discount_amount: z.number(),
  discounted_value: z.number(),
  deposit_credited: z.number().nullable().transform(value => value ?? 0),
  cash_due: z.number(),
  company_balance: z.number(),
  can_afford: z.boolean(),
  is_expired: z.boolean(),
});
export const quoteLeaseBuyout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    // CR-24 is deployed manually; keep the ungenerated RPC type local.
    const rpc = context.supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    const result = await rpc.call(context.supabase, "lease_buyout_quote", { p_aircraft: data.aircraft });
    if (result.error) throw new Error(result.error.message);
    return leaseBuyoutSchema.parse(result.data);
  });

export const getFleetOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = context.supabase;
    const sync = await db.rpc("process_due_obligations");
    if (sync.error) throw new Error(sync.error.message);
    const [fleet, contracts, rules] = await Promise.all([
      db.from("fleet_aircraft").select("*, type:aircraft_types(*)").order("leased_at"),
      db.from("lease_contracts").select("*").order("starts_at", { ascending: false }),
      db.from("operating_rules").select("*").single(),
    ]);
    if (fleet.error) throw new Error(fleet.error.message);
    if (contracts.error) throw new Error(contracts.error.message);
    if (rules.error) throw new Error(rules.error.message);
    return { fleet: fleet.data, contracts: contracts.data, rules: rules.data };
  });
export const leaseAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ action: z.enum(["sign", "renew", "return", "buyout"]), aircraft: z.string().uuid().optional(), type: z.string().optional(), weeks: z.number().int().min(1).max(52).optional() }))
  .handler(async ({ data, context }) => {
    if (data.action === "sign") {
      if (!data.type) throw new Error("Aircraft type required");
      const result = await context.supabase.rpc("sign_lease", { p_type: data.type, p_weeks: data.weeks ?? 4 });
      if (result.error) throw new Error(result.error.message);
      return result.data;
    }
    if (!data.aircraft) throw new Error("Aircraft required");
    const result = await context.supabase.rpc("manage_lease", { p_aircraft: data.aircraft, p_action: data.action, p_weeks: data.weeks ?? 4 });
    if (result.error) throw new Error(result.error.message);
    return result.data;
  });
export const rentAircraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ type: z.string().min(1), registration: z.string().trim().max(12), airport: z.string().trim().max(8).optional() }))
  .handler(async ({ data, context }) => {
    const result = await context.supabase.rpc("rent_aircraft", { p_type: data.type, ...(data.registration ? { p_registration: data.registration } : {}), ...(data.airport ? { p_airport_icao: data.airport } : {}) });
    if (result.error) throw new Error(result.error.message);
    return result.data;
  });
export const getAircraftFinance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const result = await context.supabase.rpc("aircraft_finance", { p_aircraft: data.aircraft });
    if (result.error) throw new Error(result.error.message);
    return result.data as unknown as { ownership: string; rental_paid: number; termination_fee: number; ended_at: string | null; asset_value: number; revenue: number; fuel: number; airport: number; handling: number; maintenance: number; lease_paid: number; lease_accrued: number; deposit: number; daily_lease: number; ends_at: string; term_weeks: number; weekly_rate: number; returned_at: string | null; flights: number };
  });
export type LeaseTerminationQuote = { deposit: number; penalty_rate: number; penalty: number; refund: number; balance_before: number; balance_after: number };
export const quoteLeaseTermination = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const result = await context.supabase.rpc("lease_termination_quote", { p_aircraft_id: data.aircraft });
    if (result.error) throw new Error(result.error.message);
    return result.data as unknown as LeaseTerminationQuote;
  });
export const terminateLeaseEarly = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const result = await context.supabase.rpc("terminate_lease_early", { p_aircraft_id: data.aircraft });
    if (result.error) throw new Error(result.error.message);
    return result.data as unknown as LeaseTerminationQuote;
  });
export const saveOperatingRules = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ default_lease_weeks: z.number().int().min(1).max(52), renewal_discount: z.number().min(0).max(1), avgas_kg_per_litre: z.number().positive(), jeta_kg_per_litre: z.number().positive(), cargo_pax_rate_ratio: z.number().min(0).max(5), cargo_airport_fee_discount: z.number().min(0).max(1), all_cargo_capacity_bonus: z.number().min(0).max(5), depreciation_pct_per_100h: z.number().min(0).max(100), depreciation_floor_pct: z.number().min(0).max(100) }))
  .handler(async ({ data, context }) => {
    const access = await context.supabase.rpc("is_admin");
    if (access.error || !access.data) throw new Error("Administrator access required");
    const result = await context.supabase.from("operating_rules").update(data).eq("singleton", true).select().single();
    if (result.error) throw new Error(result.error.message);
    return result.data;
  });
export const purchaseAircraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ type: z.string(), registration: z.string().trim().max(12) }))
  .handler(async ({ data, context }) => {
    const result = await context.supabase.rpc("purchase_aircraft", { p_type: data.type, ...(data.registration ? { p_registration: data.registration } : {}) });
    if (result.error) throw new Error(result.error.message);
    return result.data;
  });
export const getCompanyResults = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const result = await context.supabase.rpc("company_daily_results");
    if (result.error) throw new Error(result.error.message);
    return result.data;
  });
export const getRegistrationRules = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const result = await context.supabase.from("registration_rules").select("*");
    if (result.error) throw new Error(result.error.message);
    return result.data;
  });
export type SpotDeliveryOption = { icao: string; name: string | null; city: string | null; country: string | null; longest_runway_ft: number | null; zone: "MAIN" | "SATELLITE" | "EXTENDED"; fee_pct: number; anchor_icao: string; distance_nm: number; runway_ok: boolean };
export const getSpotDeliveryOptions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ type: z.string().min(1), query: z.string().trim().max(60) }))
  .handler(async ({ data, context }) => {
    const result = await context.supabase.rpc("spot_rental_delivery_options", { p_type: data.type, p_query: data.query });
    if (result.error) throw new Error(result.error.message);
    return (result.data ?? []).map(r => ({ ...r, fee_pct: Number(r.fee_pct), distance_nm: Number(r.distance_nm) })) as SpotDeliveryOption[];
  });

export type MaintenanceKind = "A" | "C" | "D" | "MECHANIC";
export type MaintenanceQuote = { kind: MaintenanceKind; airport_level: number; required_level: number; available: boolean; fbo_bay: boolean; base_cost: number; cost: number };
const maintenanceInput = z.object({ aircraft: z.string().uuid(), kind: z.enum(["A", "C", "D", "MECHANIC"]) });
export const quoteMaintenance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(maintenanceInput)
  .handler(async ({ data, context }) => {
    // RPC added by docs/sql/0090; generated types refresh after manual deployment.
    const rpc = context.supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    const result = await rpc.call(context.supabase, "maintenance_quote", { p_aircraft: data.aircraft, p_kind: data.kind });
    if (result.error) throw new Error(result.error.message);
    return result.data as MaintenanceQuote;
  });
export const performMaintenance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(maintenanceInput)
  .handler(async ({ data, context }) => {
    const rpc = context.supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    const result = await rpc.call(context.supabase, "perform_maintenance", { p_aircraft: data.aircraft, p_kind: data.kind });
    if (result.error) throw new Error(result.error.message);
    return result.data as MaintenanceQuote;
  });
