-- 0142 · CR-57 · Radar: snapshot of airport activity + map cells (read-only for players)
-- Manual, replayable migration (run the whole file in the Supabase SQL editor). Requires 0131 (company_fobs index) and 0135.
--
-- What it does
--   1) radar_airport_snapshot: one row per "interesting" airport (7-day traffic, parked fleet or an active public FBO):
--      ops_7d, parked, pax_pct, fbo_n. Rebuilt at most every `radar_snapshot_minutes` (default 15) by the first player
--      who opens the radar after it expired (try-lock, like leaderboard_snapshot_refresh in 0135; no pg_cron needed).
--      The 7-day flight scan therefore runs at most 4x per hour for the whole world, not every minute per open radar.
--   2) radar_map_cell(band, x, y, tiers): compact airports of one fixed grid cell for the Leaflet map.
--        band 0 = whole world (top 400: active airports, then T6-T7 hubs), band 1 = 15 deg cells (<= 250 rows), band 2 = 5 deg cells (<= 600 rows);
--      always the most important / biggest first (tiers: 1 = bush/GA strip ... 7 = major hub, PROD 16 794 x T1, 284 x T7).
--      Airports in the snapshot are always returned (like the old "priority" codes); the rest only for the selected tiers.
--   3) Index airports(lat, lon) for the cell lookup.
--
-- Does NOT touch: flights, quotes, settlements, company_ledger, pools, fuel, economy rules (only adds radar_snapshot_minutes),
-- get_radar_world_activity / radar_airport_metrics(text[]) (kept for rollback and for the single-airport details panel).
--
-- Rollback:
--   DROP FUNCTION IF EXISTS public.radar_map_cell(integer, integer, integer, integer[]);
--   DROP FUNCTION IF EXISTS public.radar_snapshot_refresh(boolean);
--   DROP TABLE IF EXISTS public.radar_airport_snapshot, public.radar_snapshot_state;
--   DROP INDEX IF EXISTS public.airports_cr57_lat_lon_idx;
--   DELETE FROM public.economy_config WHERE key = 'radar_snapshot_minutes';

BEGIN;

INSERT INTO public.economy_config (key, value, description) VALUES
 ('radar_snapshot_minutes', '15', 'CR-57: radar airport snapshot (traffic 7d, parked, PAX %, FBO) is rebuilt at most this often (minutes)')
ON CONFLICT (key) DO NOTHING;

CREATE INDEX IF NOT EXISTS airports_cr57_lat_lon_idx ON public.airports (lat, lon);

CREATE TABLE IF NOT EXISTS public.radar_airport_snapshot (
  icao    text PRIMARY KEY,
  ops_7d  integer  NOT NULL DEFAULT 0,
  parked  integer  NOT NULL DEFAULT 0,
  pax_pct smallint,
  fbo_n   smallint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS public.radar_snapshot_state (
  id           boolean PRIMARY KEY DEFAULT true CHECK (id),
  refreshed_at timestamptz
);
INSERT INTO public.radar_snapshot_state (id, refreshed_at) VALUES (true, NULL) ON CONFLICT (id) DO NOTHING;

-- Server-only tables: RLS on, no policies, no grants for players.
ALTER TABLE public.radar_airport_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.radar_snapshot_state   ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.radar_airport_snapshot, public.radar_snapshot_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.radar_airport_snapshot, public.radar_snapshot_state TO service_role;

CREATE OR REPLACE FUNCTION public.radar_snapshot_refresh(p_force boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  st  public.radar_snapshot_state%ROWTYPE;
  ttl interval := make_interval(mins => greatest(1, coalesce(
        (SELECT (value #>> '{}')::numeric FROM public.economy_config WHERE key = 'radar_snapshot_minutes'), 15))::int);
BEGIN
  SELECT * INTO st FROM public.radar_snapshot_state WHERE id;
  IF NOT p_force AND st.refreshed_at IS NOT NULL AND st.refreshed_at > now() - ttl THEN RETURN false; END IF;
  IF st.refreshed_at IS NULL THEN
    PERFORM pg_advisory_xact_lock(73920571);            -- first build ever: wait, so nobody gets an empty map
  ELSIF NOT pg_try_advisory_xact_lock(73920571) THEN
    RETURN false;                                       -- someone else is rebuilding: serve the previous snapshot
  END IF;
  SELECT * INTO st FROM public.radar_snapshot_state WHERE id;
  IF NOT p_force AND st.refreshed_at IS NOT NULL AND st.refreshed_at > now() - ttl THEN RETURN false; END IF;

  DELETE FROM public.radar_airport_snapshot WHERE true;  -- pg_safeupdate rejects DELETE without WHERE
  INSERT INTO public.radar_airport_snapshot (icao, ops_7d, parked, pax_pct, fbo_n)
  WITH settings AS MATERIALIZED (SELECT jsonb_object_agg(key, value) r FROM public.economy_config),
  -- same events as get_radar_world_activity() (0043) and radar_airport_metrics() (0009)
  activity AS (
    SELECT port, count(*) AS total FROM (
      SELECT origin_icao AS port FROM public.flights WHERE created_at >= now() - interval '7 days' AND status <> 'CANCELLED'
      UNION ALL
      SELECT destination_icao FROM public.flights WHERE completed_at >= now() - interval '7 days' AND status = 'COMPLETED'
    ) e GROUP BY port),
  ground AS (
    SELECT location_icao AS port, count(*) AS total FROM public.fleet_aircraft
     WHERE returned_at IS NULL AND status <> 'EN_ROUTE' GROUP BY location_icao),
  -- same rows as public_fbo_registry() (0131): active FBOs of non-personal companies
  fbo AS (
    SELECT b.airport_icao AS port, count(*) AS total FROM public.company_fobs b
      JOIN public.companies c ON c.id = b.company_id AND NOT c.is_personal
     WHERE b.closed_at IS NULL GROUP BY b.airport_icao),
  ports AS (SELECT port FROM activity UNION SELECT port FROM ground UNION SELECT port FROM fbo),
  base AS (
    SELECT a.icao, s.r, p.stock, p.updated_at, p.last_departure_at,
           (s.r->'airport_capacities'->>(a.size-1))::numeric * (1 + 0.1 * (greatest(a.development_level, 1) - 1)) AS pc
      FROM ports JOIN public.airports a ON a.icao = ports.port CROSS JOIN settings s
      LEFT JOIN public.airport_passenger_pools p ON p.airport_icao = a.icao)
  SELECT b.icao,
         least(coalesce(act.total, 0), 2147483647)::integer,
         least(coalesce(g.total, 0), 2147483647)::integer,
         -- projected passenger stock at refresh time, same formula as radar_airport_metrics() (0009)
         CASE WHEN coalesce(b.pc, 0) <= 0 THEN NULL ELSE least(100, greatest(0, round(100 * (
           CASE WHEN b.updated_at IS NULL THEN b.pc * (b.r->>'initial_stock')::numeric
                WHEN b.stock < b.pc * (b.r->>'natural_cap')::numeric THEN least(b.pc * (b.r->>'natural_cap')::numeric,
                     b.stock + b.pc * (b.r->>'hourly_rate')::numeric * greatest(0, extract(epoch FROM now() - b.updated_at) / 3600))
                ELSE least(b.pc * (b.r->>'transit_cap')::numeric, greatest(b.pc * (b.r->>'natural_cap')::numeric,
                     b.stock - b.pc * (b.r->>'hourly_rate')::numeric * greatest(0, extract(epoch FROM now() - greatest(b.updated_at,
                       b.last_departure_at + make_interval(hours => (b.r->>'burnout_idle_hours')::integer))) / 3600)))
           END) / b.pc)))::smallint END,
         least(coalesce(f.total, 0), 32767)::smallint
    FROM base b
    LEFT JOIN activity act ON act.port = b.icao
    LEFT JOIN ground g ON g.port = b.icao
    LEFT JOIN fbo f ON f.port = b.icao;

  UPDATE public.radar_snapshot_state SET refreshed_at = now() WHERE id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.radar_snapshot_refresh(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.radar_snapshot_refresh(boolean) TO service_role;

-- cat bits: 1 = military, 2 = grass strip (same regexes as src/lib/radar-filters.ts airportMatches)
CREATE OR REPLACE FUNCTION public.radar_map_cell(p_band integer, p_x integer, p_y integer, p_tiers integer[])
RETURNS TABLE(icao text, name text, lat double precision, lon double precision, size integer, cat smallint,
              pax_pct smallint, ops_7d integer, parked integer, fbo_n smallint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  step numeric; lim integer; la0 numeric; lo0 numeric;
  tiers integer[] := coalesce((SELECT array_agg(DISTINCT t) FROM unnest(p_tiers) t WHERE t BETWEEN 1 AND 7), '{}');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  IF p_band = 0 THEN step := 360; lim := 400;
  ELSIF p_band = 1 THEN step := 15; lim := 250;
  ELSIF p_band = 2 THEN step := 5; lim := 600;
  ELSE RAISE EXCEPTION 'radar_map_cell: band must be 0, 1 or 2' USING ERRCODE = '22023'; END IF;
  IF p_band > 0 AND (p_x IS NULL OR p_y IS NULL OR p_x < 0 OR p_y < 0 OR p_x >= 360 / step OR p_y >= 180 / step) THEN
    RAISE EXCEPTION 'radar_map_cell: cell out of range' USING ERRCODE = '22023';
  END IF;
  PERFORM public.radar_snapshot_refresh(false);
  la0 := CASE WHEN p_band = 0 THEN -90 ELSE -90 + p_y * step END;
  lo0 := CASE WHEN p_band = 0 THEN -180 ELSE -180 + p_x * step END;
  RETURN QUERY
  SELECT a.icao, left(a.name, 40), a.lat, a.lon, a.size::integer,
         ((CASE WHEN (a.classification_source || ' ' || a.name) ~* 'military|air base|airbase|naval air|army air|raf |flughorst|air force' THEN 1 ELSE 0 END)
        + (CASE WHEN coalesce(a.runway_surface, '') ~* 'grass|turf|grs' THEN 2 ELSE 0 END))::smallint,
         s.pax_pct, coalesce(s.ops_7d, 0), coalesce(s.parked, 0), coalesce(s.fbo_n, 0::smallint)
    FROM public.airports a
    LEFT JOIN public.radar_airport_snapshot s ON s.icao = a.icao
   WHERE a.lat >= la0 AND a.lat < la0 + CASE WHEN p_band = 0 THEN 181 ELSE step END
     AND a.lon >= lo0 AND a.lon < lo0 + CASE WHEN p_band = 0 THEN 361 ELSE step END
     AND (s.icao IS NOT NULL OR (a.size = ANY(tiers) AND (p_band > 0 OR a.size >= 6)))
   ORDER BY (s.icao IS NOT NULL) DESC,
            coalesce(s.ops_7d, 0) + 5 * coalesce(s.fbo_n, 0) + 3 * coalesce(s.parked, 0) DESC,
            a.size DESC, a.icao
   LIMIT lim;
END $$;
REVOKE ALL ON FUNCTION public.radar_map_cell(integer, integer, integer, integer[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.radar_map_cell(integer, integer, integer, integer[]) TO authenticated, service_role;

-- First build now, so the first radar visit after deployment does not pay for it.
SELECT public.radar_snapshot_refresh(true);

COMMIT;

-- Check (read-only):
--   SELECT refreshed_at FROM public.radar_snapshot_state;
--   SELECT count(*), count(*) FILTER (WHERE ops_7d > 0), count(*) FILTER (WHERE fbo_n > 0) FROM public.radar_airport_snapshot;
