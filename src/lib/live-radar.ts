import { queryOptions } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { flightPosition } from './dispatch-engine';

type RadarRow = Database['public']['Functions']['get_live_radar_flights']['Returns'][number];
type NullableTelemetry = 'route_waypoints' | 'last_lat' | 'last_lon' | 'last_altitude_ft' | 'last_groundspeed_kts' | 'last_heading' | 'last_telemetry_at' | 'departed_at' | 'eta_at';
// SQL function result introspection does not preserve nullable expressions.
export type LiveRadarFlight = Omit<RadarRow, NullableTelemetry> & { [K in NullableTelemetry]: RadarRow[K] | null };
const LIVE_RADAR_COLUMNS = 'id,flight_number,origin_icao,destination_icao,status,execution_source,last_lat,last_lon,last_altitude_ft,last_groundspeed_kts,last_heading,last_telemetry_at,departed_at,eta_at,airline_name,aircraft_model,registration,origin_lat,origin_lon,destination_lat,destination_lon,is_own';

/** Planned route of one focused live flight (get_live_radar_route, docs/sql/0112). */
export const liveRadarRouteQuery = (flightId: string | null) => queryOptions({
  queryKey: ['live-radar-route', flightId],
  enabled: !!flightId,
  staleTime: 10 * 60_000,
  queryFn: async () => {
    const { data, error } = await supabase.rpc('get_live_radar_route' as never, { p_flight: flightId } as never);
    if (error) throw new Error(error.message);
    return (data ?? null) as LiveRadarFlight['route_waypoints'];
  },
});

export const liveRadarQuery = queryOptions({
  queryKey: ['live-radar-flights'],
  queryFn: async () => {
    const flights: LiveRadarFlight[] = [];
    for (let offset = 0; ; offset += 1000) {
      // route_waypoints is excluded from the 60 s poll; the focused flight loads it via liveRadarRouteQuery.
      const { data, error } = await supabase.rpc('get_live_radar_flights').select(LIVE_RADAR_COLUMNS).order('id').range(offset, offset + 999);
      if (error) throw new Error(error.message);
      flights.push(...(data ?? []).map(f => ({ ...f, route_waypoints: null })));
      if ((data?.length ?? 0) < 1000) break;
    }
    return flights;
  },
  staleTime: 60000,
  refetchInterval: 60000,
  refetchIntervalInBackground: false,
});

export function liveRadarProgress(f: Pick<LiveRadarFlight, 'status' | 'departed_at' | 'eta_at'>, now: number) {
  if (f.status !== 'EN_ROUTE' || !f.departed_at || !f.eta_at) return 0;
  const start = Date.parse(f.departed_at), end = Date.parse(f.eta_at);
  return end > start ? Math.min(1, Math.max(0, (now - start) / (end - start))) : 0;
}

export function liveRadarPosition(f: LiveRadarFlight, now: number) {
  if (f.execution_source === 'ACARS_AGENT') {
    if (typeof f.last_lat === 'number' && typeof f.last_lon === 'number' && typeof f.last_heading === 'number'
      && Number.isFinite(f.last_lat) && Number.isFinite(f.last_lon) && Number.isFinite(f.last_heading)
      && Math.abs(f.last_lat) <= 90 && Math.abs(f.last_lon) <= 180 && f.last_heading >= 0 && f.last_heading <= 360) {
      return { lat: f.last_lat, lon: f.last_lon, heading: f.last_heading };
    }
    if (f.status === 'EN_ROUTE') return null;
  }
  return flightPosition({ lat: f.origin_lat, lon: f.origin_lon }, { lat: f.destination_lat, lon: f.destination_lon }, liveRadarProgress(f, now));
}

/** CR-63b: flights paused right now (docs/sql/0153), flight id -> "PAUSE" | "TOD". Rides on the radar's own 60 s cadence; a few rows. */
export const liveRadarPausedQuery = queryOptions({
  queryKey: ['live-radar-paused'],
  queryFn: async () => {
    const { data, error } = await supabase.rpc('get_live_radar_paused' as never);
    if (error) throw new Error(error.message);
    const map: Record<string, 'PAUSE' | 'TOD'> = {};
    for (const r of (data ?? []) as { flight_id: string; pause_kind: string }[]) map[r.flight_id] = r.pause_kind === 'TOD' ? 'TOD' : 'PAUSE';
    return map;
  },
  staleTime: 60000,
  refetchInterval: 60000,
  refetchIntervalInBackground: false,
});
