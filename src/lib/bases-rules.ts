import { z } from "zod";

export const baseActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), airport: z.string().trim().min(2).max(12), type: z.enum(["MAIN", "SATELLITE"]) }),
  z.object({ action: z.literal("module"), base: z.string().uuid(), module: z.enum(["fuel", "handling", "maintenance"]) }),
  z.object({ action: z.literal("restructure"), confirmation: z.literal("RESTRUCTURE") }),
  z.object({ action: z.literal("decommission"), base: z.string().uuid() }),
  z.object({ action: z.literal("cancel_decommission"), base: z.string().uuid() }),
  z.object({ action: z.literal("relocate"), airport: z.string().trim().min(2).max(12) }),
]);
/** Read-only previews (CR-46). Fetched only when a confirmation dialog is open. */
export const basePreviewSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("decommission"), base: z.string().uuid() }),
  z.object({ kind: z.literal("relocate"), airport: z.string().trim().min(2).max(12) }),
]);
export type DecommissionPreview = {
  base_id: string; airport: string; base_type: string; allowed: boolean; pending: boolean; effective_at: string; grace_hours: number;
  weekly_upkeep: number; upkeep_until_closure: number; sunk_investment: number; salvage_pct: number; salvage: number;
  modules: { fuel: boolean; handling: boolean; maintenance: boolean; warehouse?: boolean };
  aircraft_here: number; aircraft_needing_maintenance_here: number; active_flights_touching: number;
};
export type RelocationPreview = {
  allowed: boolean; reason: string | null; mode: "SWAP" | "HOME_ONLY" | "MOVE_ONLY" | null; target: string; current_hq: string; main_airport: string | null;
  base_fee: number; setup_difference: number; fee: number | null; cooldown_days: number; cooldown_ready_at: string | null; estimated_prorata_upkeep: number;
};
/** Milliseconds left until a Satellite FBO closes (null when no closure is pending). Pure, client-side countdown. */
export function decommissionMsLeft(effectiveAt: string | null | undefined, now: number): number | null {
  if (!effectiveAt) return null;
  return Math.max(0, new Date(effectiveAt).getTime() - now);
}
export function formatCountdown(ms: number): string {
  const minutes = Math.ceil(ms / 60_000), h = Math.floor(minutes / 60), m = minutes % 60;
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}
export type FinancialHealth = { status: "HEALTHY" | "CONSTRAINED" | "DELINQUENT" | "INSOLVENT"; balance: number; weekly_obligations: number; debt: number; next_payment_due: string | null };
export const healthTone = { HEALTHY: "text-success", CONSTRAINED: "text-amber", DELINQUENT: "text-destructive", INSOLVENT: "text-destructive" };
export function canOpenBase(type: "MAIN" | "SATELLITE", bases: { base_type: string }[]) {
  return type === "MAIN" ? !bases.some(b => b.base_type === "MAIN") : bases.some(b => b.base_type === "MAIN") && bases.filter(b => b.base_type === "SATELLITE").length < 2;
}
/** CR-46 / CR-44 UI: why HQ relocation is not available right now (mirrors the checks inside relocate_hq; the SQL stays the source of truth). */
export type HqBlock = { kind: "vacation" | "invest" | "cooldown"; reason: string };
export function hqRelocationBlock(i: { invest: boolean; vacationStartsAt: string | null; vacationEndsAt: string | null; hqRelocatedAt: string | null; cooldownDays: number; now: number }): HqBlock | null {
  const onVacation = Boolean(i.vacationStartsAt && i.vacationEndsAt && new Date(i.vacationStartsAt).getTime() <= i.now && new Date(i.vacationEndsAt).getTime() > i.now);
  if (onVacation) return { kind: "vacation", reason: "End your vacation before relocating your HQ." };
  if (!i.invest) return { kind: "invest", reason: "Outstanding obligations: new investments, including an HQ relocation, are suspended until your finances recover." };
  const ready = i.hqRelocatedAt ? new Date(i.hqRelocatedAt).getTime() + i.cooldownDays * 86_400_000 : 0;
  if (ready > i.now) return { kind: "cooldown", reason: `HQ relocation cooldown: you can move your HQ again on ${new Date(ready).toLocaleDateString("en-US")}.` };
  return null;
}
type HintBase = { airport_icao: string; base_type: string; decommission_requested_at: string | null };
/** Amber explanation shown on a base card; null when nothing blocks (or nothing needs explaining). */
export function hqRelocationHint(base: HintBase, hqIcao: string | null | undefined, bases: HintBase[], block: HqBlock | null): string | null {
  const isHq = base.airport_icao === hqIcao;
  if (isHq) {
    if (base.base_type !== "MAIN") return null;
    const targets = bases.filter(b => b.base_type === "SATELLITE" && !b.decommission_requested_at);
    if (targets.length === 0) return bases.some(b => b.base_type === "SATELLITE") ? "Your only Satellite FBO is being decommissioned. HQ can only be relocated to an existing Satellite FBO, so open another Satellite at your target airport first." : "Open a Satellite FBO at your target airport first. HQ can only be relocated to an existing Satellite FBO.";
    return block ? block.reason : "To move your HQ, use “Relocate HQ here” on one of your Satellite FBOs.";
  }
  if (base.decommission_requested_at) return "This base is being decommissioned, so HQ cannot be moved here. Cancel the closure first.";
  return block ? block.reason : null;
}

export function canInvest(status: FinancialHealth["status"]) { return status === "HEALTHY" || status === "CONSTRAINED"; }
/** FBO base setup/upkeep multiplier for an airport size (1–7); Size 3 is the 1.00 baseline. Mirrors SQL fob_size_multiplier. */
export function fboSizeMultiplier(multipliers: unknown, size: number | null | undefined): number {
  if (!Array.isArray(multipliers) || size == null) return 1;
  const value = Number(multipliers[Math.min(7, Math.max(1, Math.round(size))) - 1]);
  return Number.isFinite(value) ? value : 1;
}
export function fboScaledCost(base: number, multipliers: unknown, size: number | null | undefined): number {
  return Math.round(base * fboSizeMultiplier(multipliers, size) * 100) / 100;
}
type UpkeepBase = { base_type: string; has_fuel_contract?: boolean | null; has_handling_desk?: boolean | null; has_maintenance_bay?: boolean | null; has_warehouse?: boolean | null };
/** Weekly upkeep of one base without its commercial tier. Mirrors SQL fob_weekly_cost: only the Main / Satellite part scales with airport size, modules are flat. */
export function fboWeeklyUpkeep(rules: Record<string, unknown>, base: UpkeepBase, size: number | null | undefined): number {
  const n = (key: string) => Number(rules[key] ?? 0);
  return fboScaledCost(n(base.base_type === "MAIN" ? "fob_main_upkeep" : "fob_satellite_upkeep"), rules["fob_size_multipliers"], size)
    + (base.has_fuel_contract ? n("fob_fuel_upkeep") : 0) + (base.has_handling_desk ? n("fob_handling_upkeep") : 0)
    + (base.has_maintenance_bay ? n("fob_maintenance_upkeep") : 0) + (base.has_warehouse ? n("fob_warehouse_upkeep") : 0);
}
