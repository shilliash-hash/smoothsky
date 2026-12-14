/**
 * CR-69 (docs/sql/0160): admin "Airport T-tool". Two admin RPCs, both check is_admin() in SQL.
 * One read on demand (no query cache, no polling), one write.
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
export const saveAirportSize = (icao: string, size: number, reason: string) =>
  call("admin_airport_size_set", { p_icao: icao, p_size: size, p_reason: reason }) as Promise<{ icao: string; size: number; changed: boolean }>;
