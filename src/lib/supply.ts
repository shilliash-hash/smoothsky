import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * CR-56 Global demand wave + CR-47 crisis zones (docs/sql/0141).
 * The quote is computed in SQL only (supply_terms) and frozen at dispatch as `quote.supply`.
 * The wave is a pure function of time and economy_config, so the UI forecasts it locally from the rules it
 * already holds: no extra query. Crisis zones come from one small RPC, cached 30 min, no polling.
 */
export type SupplyZoneHit = {
  id: string;
  kind: string;
  title: string;
  where: "ORIGIN" | "DESTINATION" | "ROUTE";
  factor: number;
  distance_nm: number;
};

export type QuoteSupply = {
  wave: number;
  crisis_global: number;
  w?: number;
  w_cargo?: number;
  origin_factor?: number;
  destination_factor?: number;
  route_factor?: number;
  cargo_zone_factor?: number;
  pax_mult: number;
  cargo_mult: number;
  exempt?: "MISSION" | "AIRLIFT";
  zones: SupplyZoneHit[];
};

export type SupplyZone = {
  id: string;
  kind: string;
  tier: number | null;
  title: string;
  headline: string | null;
  status: "ACTIVE" | "ENDED";
  lat: number;
  lon: number;
  radius_nm: number;
  core_nm: number;
  strength: number;
  out: number;
  in: number;
  cargo: number;
  ash: boolean;
  /** Demand factor on routes whose great circle crosses the ash core (null when not ash). */
  ash_route: number | null;
  global: number;
};

export type SupplyZones = { as_of: string; wave: number; crisis_global: number; zones: SupplyZone[] };

type Rules = Record<string, unknown>;
const num = (rules: Rules, key: string, fallback: number) => {
  const v = Number(rules[key]);
  return Number.isFinite(v) ? v : fallback;
};

/** Mirror of SQL supply_wave_at(): the wave before crisis penalties, rounded to 4 places. */
export function supplyWaveAt(rules: Rules, at: Date | number): number {
  if (rules["supply_enabled"] !== true) return 1;
  const d = (typeof at === "number" ? at : at.getTime()) / 86_400_000;
  const base = num(rules, "supply_base", 1);
  const a1 = num(rules, "supply_amp_week", 0);
  const p1 = Math.max(1, num(rules, "supply_period_week_days", 7));
  const a2 = num(rules, "supply_amp_season", 0);
  const p2 = Math.max(1, num(rules, "supply_period_season_days", 29));
  const lo = num(rules, "supply_min", 0.1);
  const hi = num(rules, "supply_max", 1);
  const raw = base * (1 + a1 * Math.sin((2 * Math.PI * d) / p1) + a2 * Math.sin((2 * Math.PI * d) / p2 + 1.3));
  return Math.round(Math.min(hi, Math.max(lo, raw)) * 10_000) / 10_000;
}

/** Direction of the wave over the next 24 h: rising / falling / flat (|Δ| < 0.5 pp). */
export function supplyTrend(rules: Rules, now = Date.now()): "up" | "down" | "flat" {
  const delta = supplyWaveAt(rules, now + 86_400_000) - supplyWaveAt(rules, now);
  return Math.abs(delta) < 0.005 ? "flat" : delta > 0 ? "up" : "down";
}

/** "92%" style demand index. */
export const demandPct = (mult: number) => `${Math.round(Number(mult) * 100)}%`;

export const zoneWhereLabel: Record<SupplyZoneHit["where"], string> = {
  ORIGIN: "departure airport",
  DESTINATION: "destination",
  ROUTE: "route crosses the ash cloud",
};

export const supplyZonesQuery = queryOptions({
  queryKey: ["supply-zones"],
  staleTime: 30 * 60_000,
  gcTime: 60 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  queryFn: async (): Promise<SupplyZones | null> => {
    const { data, error } = await supabase.rpc("get_supply_zones" as never);
    if (error) {
      if (/get_supply_zones/.test(error.message)) return null; // 0141 not deployed yet
      throw error;
    }
    return data as unknown as SupplyZones;
  },
});

/** One short fact for a single-line row; zoneImpactLabel() has the full text. */
export function zoneImpactShort(z: SupplyZone): string {
  const local = 1 - z.strength * (1 - Math.min(z.out, z.in, z.cargo));
  const main = local < 0.995 ? `demand −${Math.round((1 - local) * 100)}% · ${z.core_nm} NM`
    : z.ash && z.ash_route != null && z.ash_route < 1 ? `ash routes −${Math.round((1 - z.ash_route) * 100)}%`
    : z.global > 0 ? `network −${(z.global * 100).toFixed(1).replace(/\.0$/, "")}%`
    : "";
  return [main, z.status === "ENDED" ? "recovering" : ""].filter(Boolean).join(" · ");
}
/** Short impact line for the BREAKING strip, e.g. "Demand −85% within 100 NM · network −4%". */
export function zoneImpactLabel(z: SupplyZone): string {
  const worst = Math.min(z.out, z.in, z.cargo);
  const local = 1 - z.strength * (1 - worst);
  const parts: string[] = [];
  if (local < 0.995) parts.push(`demand −${Math.round((1 - local) * 100)}% within ${z.core_nm} NM, easing to ${z.radius_nm} NM`);
  if (z.ash && z.ash_route != null && z.ash_route < 1) parts.push(`routes across the ash cloud −${Math.round((1 - z.ash_route) * 100)}%`);
  if (z.global > 0) parts.push(`network −${(z.global * 100).toFixed(1).replace(/\.0$/, "")}%`);
  if (z.status === "ENDED") parts.push("recovering");
  return parts.join(" · ");
}
