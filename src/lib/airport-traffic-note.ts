import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * CR-69b (docs/sql/0165): one short line of published traffic for airports whose T was raised from real data
 * ("~33 M pax/yr · FAA 2024"); NULL everywhere else. Read only when Airport details is open: one tiny column,
 * never part of the radar projection. Static data → day-long staleTime, no refetch on focus or reconnect.
 */
export async function fetchAirportTrafficNote(icao: string): Promise<string | null> {
  const r = await supabase.from("airports").select("traffic_note").eq("icao", icao).maybeSingle();
  if (r.error) throw new Error(r.error.message);
  return r.data?.traffic_note ?? null;
}

export const airportTrafficNoteQuery = (icao: string) => queryOptions({
  queryKey: ["airport-traffic-note", icao] as const,
  queryFn: () => fetchAirportTrafficNote(icao),
  enabled: icao.length > 0,
  staleTime: 24 * 60 * 60_000,
  gcTime: 24 * 60 * 60_000,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  retry: false,
});
