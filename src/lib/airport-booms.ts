// CR-82 (docs/sql/0175): Production Boom is shared per airport and starts after a delay.
// One small read (<= 200 rows, no company data), cached 10 min and never polled; Dispatch, radar tiles and the map share it.
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type AirportBoom = {
  icao: string;
  name: string;
  lat: number;
  lon: number;
  size: number;
  starts_at: string;
  expires_at: string;
  category: string | null;
};
/** 0 = none, 1 = building (delay still running), 2 = active. Also the value stored on radar rows. */
export type BoomState = 0 | 1 | 2;

export const boomState = (b: Pick<AirportBoom, "starts_at" | "expires_at"> | undefined, now = Date.now()): BoomState => {
  if (!b) return 0;
  if (new Date(b.expires_at).getTime() <= now) return 0;
  return new Date(b.starts_at).getTime() > now ? 1 : 2;
};

/** "5 h", "45 min": the time until `iso`, rounded up so a running countdown never shows 0 too early. */
export const boomTimeLabel = (iso: string, now = Date.now()): string => {
  const ms = Math.max(0, new Date(iso).getTime() - now);
  const min = Math.ceil(ms / 60000);
  return min >= 90 ? `${Math.round(min / 60)} h` : `${Math.max(1, min)} min`;
};

/** One-line text for tiles, cards and tooltips. */
export function boomText(b: AirportBoom, rate: number, now = Date.now()): string {
  const st = boomState(b, now);
  const bonus = `up to +${Math.round(rate * 100)}% on matched exports`;
  if (st === 1) return `Production Boom starts in ${boomTimeLabel(b.starts_at, now)} · ${bonus}`;
  if (st === 2) return `Production Boom active · ${bonus} · ${boomTimeLabel(b.expires_at, now)} left`;
  return "";
}

export const airportBoomsQuery = queryOptions({
  queryKey: ["airport-booms"],
  queryFn: async (): Promise<AirportBoom[]> => {
    const { data, error } = await supabase.rpc("airport_booms_public" as never);
    if (error) return []; // before 0175 the function does not exist: no booms shown
    return ((data ?? []) as unknown as AirportBoom[]).map((b) => ({ ...b, lat: Number(b.lat), lon: Number(b.lon) }));
  },
  staleTime: 10 * 60_000,
  gcTime: 30 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});
