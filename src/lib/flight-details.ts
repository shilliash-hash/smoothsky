import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/** Heavy JSONB is polled only for the small active subset, never for 100 historical rows. */
export function activeFlightDetailsQuery(flightIds: string[]) {
  const ids = [...new Set(flightIds)].sort();
  return queryOptions({
    queryKey: ["active-flight-details", ids],
    enabled: ids.length > 0,
    staleTime: 15_000,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("flights")
        .select("id,estimate,telemetry,divert_state")
        .in("id", ids);
      if (error) throw error;
      return data ?? [];
    },
  });
}

/** Completed flights are immutable, so their full debrief is fetched only when opened. */
export function flightDebriefQuery(flightId: string) {
  return queryOptions({
    queryKey: ["flight-debrief", flightId],
    // Settled flights are frozen; keep the opened debrief cached for the session.
    staleTime: 60 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("flights")
        .select("id,aircraft_id,settlement,estimate,telemetry,estimated_minutes,divert_state")
        .eq("id", flightId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
}
