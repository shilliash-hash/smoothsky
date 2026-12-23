import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { baseActionSchema, basePreviewSchema, type DecommissionPreview, type FinancialHealth, type RelocationPreview } from "./bases-rules";

export const getBases = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const db = context.supabase;
  const sync = await db.rpc("process_due_obligations");
  if (sync.error) throw new Error(sync.error.message);
  const cols = "id, airport_icao, base_type, has_fuel_contract, has_handling_desk, has_maintenance_bay, created_at, next_payment_due, decommission_requested_at, decommission_effective_at, airport:airports(icao, name, size, elevation_ft, longest_runway_ft, longest_paved_ft, longest_unpaved_ft, runway_surface, has_water)" as const;
  const load = (extra: string) => db.from("company_fobs").select((extra ? `${cols}, ${extra}` : cols) as typeof cols).is("closed_at", null).order("created_at").limit(10);
  // Columns added by manual SQL: 0138 maintenance_level, 0173 commercial_tier, 0202 has_warehouse. Until each runs, the page keeps
  // working with its default (one extra request per missing column, only in that window).
  const extras = ["maintenance_level", "commercial_tier", "has_warehouse"];
  const loadBases = async () => {
    let r = await load(extras.join(", "));
    while (r.error && extras.length && new RegExp(extras.join("|")).test(r.error.message)) { extras.pop(); r = await load(extras.join(", ")); }
    return { ...r, data: (r.data ?? []).map((b) => ({ maintenance_level: 1 as number, commercial_tier: 0 as number, has_warehouse: false as boolean, ...b })) };
  };
  const [bases, health] = await Promise.all([loadBases(), db.rpc("company_financial_health")]);
  if (bases.error) throw new Error(bases.error.message);
  if (health.error) throw new Error(health.error.message);
  return { bases: bases.data, health: health.data as unknown as FinancialHealth | null };
});
export const baseAction = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator(baseActionSchema).handler(async ({ data, context }) => {
  const db = context.supabase;
  const result = data.action === "restructure" ? await db.rpc("restructure_company")
    : data.action === "decommission" ? await db.rpc("decommission_fob", { p_base: data.base })
    : data.action === "cancel_decommission" ? await db.rpc("cancel_fob_decommission", { p_base: data.base })
    : data.action === "relocate" ? await db.rpc("relocate_hq", { p_airport: data.airport })
    : await db.rpc("manage_fob", data.action === "open" ? { p_action: "open", p_airport: data.airport, p_type: data.type } : { p_action: "module", p_base: data.base, p_module: data.module });
  if (result.error) throw new Error(result.error.message);
  return result.data;
});
/** CR-46 read-only previews; called only when a confirmation dialog opens (1 small RPC, no polling). */
export const getBasePreview = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator(basePreviewSchema).handler(async ({ data, context }) => {
  const result = data.kind === "decommission" ? await context.supabase.rpc("fob_decommission_preview", { p_base: data.base }) : await context.supabase.rpc("hq_relocation_preview", { p_airport: data.airport });
  if (result.error) throw new Error(result.error.message);
  return result.data as unknown as DecommissionPreview | RelocationPreview;
});