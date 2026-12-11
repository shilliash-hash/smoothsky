import { queryOptions } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { RADAR_AIRPORT_COLUMNS, RADAR_POOL_COLUMNS } from './airport-projections';

export const RADAR_TIER_LIMIT = 500;
export const RADAR_CONTEXT_BATCH = 200;
export type WorldActivity = Database['public']['Functions']['get_radar_world_activity']['Returns'][number];

export const radarWorldQuery = queryOptions({
  queryKey: ['radar-world-activity'],
  queryFn: async () => {
    const rows: WorldActivity[] = [];
    for (let offset = 0; ; offset += 1000) {
      const result = await supabase.rpc('get_radar_world_activity').order('icao').range(offset, offset + 999);
      if (result.error) throw result.error;
      rows.push(...(result.data ?? []));
      if ((result.data?.length ?? 0) < 1000) return rows;
    }
  },
  // CR-56 D10: 7-day aggregates do not need a 60 s poll; refreshed on radar entry at most every 10 min.
  staleTime: 10 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

export function radarTierQuery(tiers: readonly number[]) {
  return queryOptions({
    queryKey: ['radar-tier-airports', [...tiers].sort()],
    queryFn: async () => {
      const result = await supabase.from('airports').select(RADAR_AIRPORT_COLUMNS).in('size', [...tiers])
        .order('size', { ascending: false }).order('icao').limit(RADAR_TIER_LIMIT);
      if (result.error) throw result.error;
      return result.data ?? [];
    },
    staleTime: 7 * 24 * 60 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/** Priority ports are additive, never discarded by the tier catalogue limit. */
export function radarPortCodes(tierCodes: readonly string[], priorityCodes: readonly string[]) {
  return [...new Set([...tierCodes, ...priorityCodes])].sort();
}

export function radarContextQuery(codes: string[]) {
  return queryOptions({
    queryKey: ['radar-visible-context', codes],
    queryFn: async () => {
      const batches: string[][] = [];
      for (let offset = 0; offset < codes.length; offset += RADAR_CONTEXT_BATCH) batches.push(codes.slice(offset, offset + RADAR_CONTEXT_BATCH));
      const results = await Promise.all(batches.map(async batch => {
        const [airports, metrics, pools] = await Promise.all([
          supabase.from('airports').select(RADAR_AIRPORT_COLUMNS).in('icao', batch),
          supabase.rpc('radar_airport_metrics', { p_icaos: batch }),
          supabase.from('airport_passenger_pools').select(RADAR_POOL_COLUMNS).in('airport_icao', batch),
        ]);
        for (const result of [airports, metrics, pools]) if (result.error) throw result.error;
        return { airports: airports.data ?? [], metrics: metrics.data ?? [], pools: pools.data ?? [] };
      }));
      return { airports: results.flatMap(r => r.airports), metrics: results.flatMap(r => r.metrics), pools: results.flatMap(r => r.pools) };
    },
    enabled: codes.length > 0,
    // CR-57 hotfix: no 60 s poll (it ran 3 queries per 200 airports every minute, even while the radar was idle).
    // Refetched only when the set of codes changes or the radar is reopened after 10 min.
    staleTime: 10 * 60_000,
    gcTime: 20 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}