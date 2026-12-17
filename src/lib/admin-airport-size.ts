/**
 * CR-69 (docs/sql/0160): admin "Airport T-tool". Admin RPCs, all check is_admin() in SQL.
 * Reads on demand only (no query cache, no polling).
 * CR-79 (docs/sql/0171): a T change recounts the development bar from its counted flights instead of resetting it;
 * admin_airport_dev_recalc previews (apply=false, writes nothing) or applies the same recount for one airport.
 */
import { supabase } from "@/integrations/supabase/client";

export type AirportSizeInfo = {
  icao: string;
  name: string;
  country: string;
  airport_type: string;
  size: number;
  size_locked: boolean;
  data_source: string;
  longest_runway_ft: number | null;
  pax_pool: number;
  cargo_pool: number;
  freighter_pool: number;
  last_change: { from: number; to: number; reason: string; at: string } | null;
};

async function call(fn: string, args: Record<string, unknown>) {
  const r = await supabase.rpc(fn as never, args as never);
  if (r.error) throw r.error;
  return r.data as unknown;
}

export const fetchAirportSize = (icao: string) =>
  call("admin_airport_size_get", { p_icao: icao }) as Promise<AirportSizeInfo>;
export type BarRecount = {
  icao: string;
  level?: number;
  applied?: boolean;
  from_pct?: number;
  to_pct?: number;
  facts?: number;
  changed_facts?: number;
  levels_up_at_tick?: boolean;
  warnings?: string[];
  skipped?: string;
};

export const saveAirportSize = (icao: string, size: number, reason: string) =>
  call("admin_airport_size_set", { p_icao: icao, p_size: size, p_reason: reason }) as Promise<{
    icao: string; size: number; changed: boolean; bar?: BarRecount | null;
  }>;
export const recountAirportBar = (icao: string, apply: boolean) =>
  call("admin_airport_dev_recalc", { p_icao: icao, p_apply: apply, p_mode: "recount" }) as Promise<BarRecount>;

export function barRecountText(b: BarRecount | null | undefined): string {
  if (!b) return "No development bar yet.";
  if (b.skipped) return b.skipped === "max level" ? `Level ${b.level}: top level, no bar.` : "No development bar yet.";
  const up = b.levels_up_at_tick ? " · full: levels up at the next 03:15 UTC tick" : "";
  const warn = b.warnings?.length ? ` · ${b.warnings.join("; ")}` : "";
  return `L${b.level} bar ${b.from_pct}% → ${b.to_pct}% (${b.facts} counted flights)${up}${warn}`;
}
