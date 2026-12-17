import { queryOptions } from "@tanstack/react-query";
import { getFboCommercialSummary } from "./commercial-fbo.functions";
import { fboScaledCost } from "./bases-rules";

/** CR-45 (docs/sql/0173): commercial FBO tiers. All money maths lives in SQL; this file only formats and mirrors the upkeep shown on the base card. */
export const COMMERCIAL_TIER_NAMES = ["Private", "Open Ramp", "Full Service", "Hub Terminal"] as const;

export type CommercialTierInfo = { tier: 1 | 2 | 3; setup_step: number; weekly_upkeep: number; rate: number; fuel_rate: number; weekly_cap: number; weight: number; blocked: string | null };
export type CommercialWindow = { movements: number; guests: number; earned: number; paid: number; pending: number; cut: number };
export type CommercialSummary = {
  fob_id: string; airport: string; enabled: boolean; tier: number; effective_tier: number; hosting: boolean;
  airport_level: number; levels_checked: boolean; competitors: number; next_change_at: string | null;
  hold_hours: number; min_nm: number; tiers: CommercialTierInfo[]; d7: CommercialWindow; d30: CommercialWindow;
  /** Rival traffic of the last 30 days here and what each tier would have earned per week (before sharing with other FBOs). */
  potential?: { days: number; movements: number; guests: number; fee_base: number; fuel_base: number; per_week: number[] };
};

/** Weeks until the setup of a step pays back from the estimated net (earning − upkeep); null = never at this traffic. */
export function paybackWeeks(setup: number, perWeek: number, upkeep: number): number | null {
  const net = perWeek - upkeep;
  return net > 0 ? Math.ceil(setup / net) : null;
}

/** Value for tier 1–3 from an economy_config array such as fbo_commercial_upkeep; tier 0 or a broken value is 0. */
export function tierValue(values: unknown, tier: number): number {
  if (!Array.isArray(values) || tier < 1 || tier > 3) return 0;
  const v = Number(values[tier - 1]);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** Weekly commercial upkeep of one base, the same rule as cr45_upkeep (tier value × FBO size multiplier). */
export function commercialUpkeep(rules: Record<string, unknown>, tier: number, size: number | null | undefined): number {
  const base = tierValue(rules["fbo_commercial_upkeep"], tier);
  return base > 0 ? fboScaledCost(base, rules["fob_size_multipliers"], size) : 0;
}

/** One-off cost of going from the current tier up to target (sum of the scaled steps the summary already returns). */
export function upgradeCost(summary: Pick<CommercialSummary, "tier" | "tiers">, target: number): number {
  return summary.tiers.filter(t => t.tier > summary.tier && t.tier <= target).reduce((sum, t) => sum + t.setup_step, 0);
}

/** First reason that blocks reaching target (requirements of every step on the way), or null. */
export function upgradeBlock(summary: Pick<CommercialSummary, "tier" | "tiers">, target: number): string | null {
  return summary.tiers.find(t => t.tier > summary.tier && t.tier <= target && t.blocked)?.blocked ?? null;
}

// CR-45: one lazy read per base, only while the owner has the Commercial services section open (staleTime 5 min, no polling).
export const fboCommercialSummaryQuery = (base: string, enabled = true) => queryOptions({
  queryKey: ["fbo-commercial", base],
  queryFn: () => getFboCommercialSummary({ data: { base } }),
  enabled: enabled && !!base,
  staleTime: 5 * 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchInterval: false, retry: false,
});
