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
  modules: { fuel: boolean; handling: boolean; maintenance: boolean };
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
