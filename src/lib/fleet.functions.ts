import { createServerFn } from "@tanstack/react-start";
import type { AircraftHistory } from "./career";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

export const getFleetOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = context.supabase;
    const sync = await db.rpc("process_due_obligations");
    if (sync.error) throw new Error(sync.error.message);
    const [fleet, rules, company] = await Promise.all([
      // Returned aircraft (every finished spot rental) are not used by Dashboard/Missions/Dispatch overview.
      db.from("fleet_aircraft").select("*, type:aircraft_types(*)").is("returned_at", null).order("leased_at"),
      db.from("operating_rules").select("*").single(),
      db.from("companies").select("id").eq("user_id", context.userId).eq("is_personal", false).maybeSingle(),
    ]);
    if (fleet.error) throw new Error(fleet.error.message);
    if (rules.error) throw new Error(rules.error.message);
    if (company.error) throw new Error(company.error.message);
    // Contracts only for the airline's aircraft still in the fleet (contract end on fleet cards), not the full lease history.
    const activeIds = fleet.data.filter(a => a.company_id === company.data?.id).map(a => a.id);
    const contracts = activeIds.length
      ? await db.from("lease_contracts").select("*").in("aircraft_id", activeIds).order("starts_at", { ascending: false })
      : { data: [], error: null };
    if (contracts.error) throw new Error(contracts.error.message);
    return { fleet: fleet.data, contracts: contracts.data, rules: rules.data };
  });
export const leaseAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ action: z.enum(["sign", "renew", "return", "buyout"]), aircraft: z.string().uuid().optional(), type: z.string().optional(), weeks: z.number().int().min(1).max(52) }))
  .handler(async ({ data, context }) => {
    if (data.action === "sign") {
      if (!data.type) throw new Error("Aircraft type required");
      const result = await context.supabase.rpc("sign_lease", { p_type: data.type, p_weeks: data.weeks });
      if (result.error) throw new Error(result.error.message);
      return result.data;
    }
    if (!data.aircraft) throw new Error("Aircraft required");
    const result = await context.supabase.rpc("manage_lease", { p_aircraft: data.aircraft, p_action: data.action, p_weeks: data.weeks });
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
    return result.data as unknown as { ownership: string; rental_paid: number; termination_fee: number; ended_at: string | null; asset_value: number; revenue: number; fuel: number; airport: number; handling: number; maintenance: number; lease_paid: number; lease_accrued: number; deposit: number; daily_lease: number; ends_at: string; term_weeks: number; weekly_rate: number; returned_at: string | null; flights: number;
      /** CR-48: lessor hull insurance posted for this airframe and ownership terms (absent before docs/sql/0127). */
      insurance?: number; ownership_terms?: OwnershipTerms;
      /** docs/sql/0128: airframe logbook (absent before the migration). */
      history?: AircraftHistory };
  });
/** CR-48 (docs/sql/0127): returned inside aircraft_finance, so the details modal needs no extra query. */
export type OwnershipTerms = {
  ownership: 'OWNED' | 'LEASED' | 'RENTAL'; bay_discount: number; lease_hull_insurance_pct?: number;
  market_value?: number; book_value?: number; acquired_at?: string | null; buyback_factor?: number; c_check_current?: boolean; d_check_current?: boolean;
  buyback_payout?: number; buyback_eligible_at?: string; buyback_blocked?: string | null;
  retrofit_at?: string | null; retrofit_cost?: number; retrofit_fuel_discount?: number; nickname?: string | null;
  /** CR-54 (docs/sql/0138): broker deduction for an overdue check (OWNED) and lessor return condition (LEASED). */
  buyback_offer_before_deductions?: number; overdue_deduction?: number; overdue_kind?: 'A' | 'C' | 'D' | null;
  return_condition?: { amount: number; overdue_kind: 'A' | 'C' | 'D' | null; overdue_amount: number; reserve_amount: number } | null;
};
// CR-48 RPCs are not in generated types yet: call them through an untyped rpc handle.
type UntypedRpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
export const sellAircraftToBroker = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const result = await (context.supabase.rpc as unknown as UntypedRpc).call(context.supabase, "sell_aircraft_to_broker", { p_aircraft: data.aircraft });
    if (result.error) throw new Error(result.error.message);
    return result.data as OwnershipTerms & { balance_after: number };
  });
export const retrofitAircraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const result = await (context.supabase.rpc as unknown as UntypedRpc).call(context.supabase, "retrofit_aircraft", { p_aircraft: data.aircraft });
    if (result.error) throw new Error(result.error.message);
    return result.data as { retrofit_at: string; cost: number };
  });
export const setAircraftNickname = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid(), nickname: z.string().trim().max(24) }))
  .handler(async ({ data, context }) => {
    const result = await (context.supabase.rpc as unknown as UntypedRpc).call(context.supabase, "set_aircraft_nickname", { p_aircraft: data.aircraft, p_nickname: data.nickname });
    if (result.error) throw new Error(result.error.message);
    return result.data as string | null;
  });
export type LeaseBuyoutQuote = { catalog_price: number; airframe_hours: number; depreciated_value: number; paid_weeks: number; loyalty_pct: number; discounted_value: number; deposit: number; cash_due: number };
export const quoteLeaseBuyout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    // RPC added by supabase/migrations/0101_cr24_lease_terms_and_buyout.sql (not yet in generated types).
    const rpc = context.supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    const result = await rpc.call(context.supabase, "lease_buyout_quote", { p_aircraft: data.aircraft });
    if (result.error) throw new Error(result.error.message);
    return result.data as LeaseBuyoutQuote;
  });
/** CR-66 (docs/sql/0156): buyout with an optional new registration in one SQL transaction (lease_buyout_registered).
 *  Without a registration it stays on manage_lease 'buyout', so the button also works before 0156 is run. */
export type LeaseBuyoutResult = { aircraft_id: string; registration: string | null; previous_registration: string | null };
export const buyoutLease = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid(), registration: z.string().trim().max(12).optional() }))
  .handler(async ({ data, context }): Promise<LeaseBuyoutResult> => {
    if (!data.registration) {
      const result = await context.supabase.rpc("manage_lease", { p_aircraft: data.aircraft, p_action: "buyout", p_weeks: 4 });
      if (result.error) throw new Error(result.error.message);
      return { aircraft_id: data.aircraft, registration: null, previous_registration: null };
    }
    const result = await (context.supabase.rpc as unknown as UntypedRpc).call(context.supabase, "lease_buyout_registered", { p_aircraft: data.aircraft, p_registration: data.registration });
    if (result.error) throw new Error(result.error.message);
    return result.data as LeaseBuyoutResult;
  });
export type LeaseTerminationQuote = { return_condition?: number; deposit: number; penalty_rate: number; penalty: number; refund: number; balance_before: number; balance_after: number;
  /** CR-39: optional so the UI also works before docs/sql/0125 is applied. */
  rent_refund?: number; remaining_days?: number; weekly_rate?: number; net_refund?: number;
  /** CR-131 (docs/sql/0220): term discount corrected to the weeks kept; absent before the migration. */
  term_adjustment?: number; term_weeks?: number; term_discount?: number; earned_discount?: number; kept_weeks?: number };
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
export type MaintenanceQuote = {
  kind: MaintenanceKind; airport_level: number; required_level: number; available: boolean; fbo_bay: boolean; base_cost: number; cost: number;
  /** CR-54 (docs/sql/0138): overdue surcharge (0.25 / 0.5), zone of this check's counter, public-bay quotes at the aircraft's airport. */
  surcharge_pct?: number; zone?: "OK" | "OVERDUE" | "GROUNDED" | null; guest_bay?: boolean; host_fob?: string | null;
  guest_bays?: { fob_id: string; company: string; quote: MaintenanceQuote }[]; owner_share?: number;
};
const maintenanceInput = z.object({ aircraft: z.string().uuid(), kind: z.enum(["A", "C", "D", "MECHANIC"]) });
const performInput = maintenanceInput.extend({ hostFob: z.string().uuid().optional() });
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
  .inputValidator(performInput)
  .handler(async ({ data, context }) => {
    const rpc = context.supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    // CR-54: a public bay of another company is serviced through perform_maintenance_guest (docs/sql/0138).
    const result = data.hostFob
      ? await rpc.call(context.supabase, "perform_maintenance_guest", { p_aircraft: data.aircraft, p_kind: data.kind, p_host_fob: data.hostFob })
      : await rpc.call(context.supabase, "perform_maintenance", { p_aircraft: data.aircraft, p_kind: data.kind });
    if (result.error) throw new Error(result.error.message);
    return result.data as MaintenanceQuote;
  });

// CR-53: read-only plan for the Dashboard MRO tag (docs/sql/0137). Called only when the tag is opened.
export type MaintenancePlanPlace = {
  icao: string; name: string | null; roles: ("HERE" | "NEXT" | "HQ" | "FBO")[]; quote: MaintenanceQuote | null; mechanic: MaintenanceQuote | null;
  /** CR-54: public Maintenance Bays of other companies at HERE / NEXT with the price for the due check (null otherwise). */
  guest_bays?: { fob_id: string; company: string; quote: MaintenanceQuote }[] | null;
};
export type MaintenancePlan = {
  aircraft_id: string; registration: string; type: string; tier: number; ownership: string; status: string; maintenance_status: string;
  location_icao: string; next_icao: string | null; leg_hours: number;
  remaining: Record<"A" | "C" | "D", number>; warn: Record<"A" | "C" | "D", number>;
  due_kind: "A" | "C" | "D" | null; due_remaining: number | null; due_remaining_after_leg: number | null; places: MaintenancePlanPlace[];
  /** CR-54: zones per check, grounding flag and the end of the amnesty. */
  overdue?: { active: boolean; overdue: boolean; grounded: boolean; required: "A" | "C" | "D" | null; grounded_kind: "A" | "C" | "D" | null;
    A?: { over: number; grace: number; zone: string }; C?: { over: number; grace: number; zone: string }; D?: { over: number; grace: number; zone: string } };
  enforce_from?: string;
};
export const getMaintenancePlan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ aircraft: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const rpc = context.supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
    const result = await rpc.call(context.supabase, "maintenance_plan", { p_aircraft: data.aircraft });
    if (result.error) throw new Error(result.error.message);
    return result.data as MaintenancePlan;
  });


// CR-54 (docs/sql/0138): Maintenance Bay L2 (public) upgrade and the owner's guest-revenue summary (lazy, details only).
export type FboGuestSummary = { fob_id: string; level: number; public: boolean; share_pct: number; weekly_cap: number;
  d7: { checks: number; commission: number }; d30: { checks: number; commission: number } };
export const upgradeFobModule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ base: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const result = await (context.supabase.rpc as unknown as UntypedRpc).call(context.supabase, "upgrade_fob_module", { p_base: data.base, p_module: "maintenance" });
    if (result.error) throw new Error(result.error.message);
    return result.data as { fob_id: string; level: number; cost: number; balance_after: number };
  });
export const getFboGuestSummary = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ base: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    const result = await (context.supabase.rpc as unknown as UntypedRpc).call(context.supabase, "fbo_guest_revenue_summary", { p_base: data.base });
    if (result.error) throw new Error(result.error.message);
    return result.data as FboGuestSummary;
  });
