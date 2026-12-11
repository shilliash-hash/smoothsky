import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { RADAR_AIRPORT_COLUMNS, RADAR_POOL_COLUMNS } from "./airport-projections";

// CR-57: the map reads fixed grid cells (radar-cells.ts, docs/sql/0142). This query is only for the full details of the
// airports the player clicked (catalogue row, metrics, passenger pool): at most a few codes, cached 10 min, never polled.
export const RADAR_CONTEXT_BATCH = 200;

export function radarContextQuery(codes: string[]) {
  return queryOptions({
    queryKey: ["radar-visible-context", codes],
    queryFn: async () => {
      const batches: string[][] = [];
      for (let offset = 0; offset < codes.length; offset += RADAR_CONTEXT_BATCH)
        batches.push(codes.slice(offset, offset + RADAR_CONTEXT_BATCH));
      const results = await Promise.all(
        batches.map(async (batch) => {
          const [airports, metrics, pools] = await Promise.all([
            supabase.from("airports").select(RADAR_AIRPORT_COLUMNS).in("icao", batch),
            supabase.rpc("radar_airport_metrics", { p_icaos: batch }),
            supabase
              .from("airport_passenger_pools")
              .select(RADAR_POOL_COLUMNS)
              .in("airport_icao", batch),
          ]);
          for (const result of [airports, metrics, pools]) if (result.error) throw result.error;
          return {
            airports: airports.data ?? [],
            metrics: metrics.data ?? [],
            pools: pools.data ?? [],
          };
        }),
      );
      return {
        airports: results.flatMap((r) => r.airports),
        metrics: results.flatMap((r) => r.metrics),
        pools: results.flatMap((r) => r.pools),
      };
    },
    enabled: codes.length > 0,
    staleTime: 10 * 60_000,
    gcTime: 20 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
