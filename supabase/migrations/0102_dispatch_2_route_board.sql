-- Dispatch 2.0: Route Board (30 hourly contracts per aircraft) + Ad-hoc ICAO.
-- Atomic, replayable. Runway columns/overrides already exist and are populated on DEV/PROD:
-- only IF NOT EXISTS guards here; no existing values are touched.
BEGIN;

ALTER TABLE public.airports ADD COLUMN IF NOT EXISTS longest_paved_ft integer;
ALTER TABLE public.airports ADD COLUMN IF NOT EXISTS longest_unpaved_ft integer;
ALTER TABLE public.airports ADD COLUMN IF NOT EXISTS has_water boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.airport_runway_overrides (
  icao text PRIMARY KEY REFERENCES public.airports(icao) ON DELETE CASCADE,
  longest_paved_ft integer,
  longest_unpaved_ft integer,
  has_water boolean DEFAULT false,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Read-only catalogue for players; writes only via service role / SQL console.
GRANT SELECT ON public.airport_runway_overrides TO authenticated;
GRANT ALL ON public.airport_runway_overrides TO service_role;
ALTER TABLE public.airport_runway_overrides ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Players read runway overrides" ON public.airport_runway_overrides;
CREATE POLICY "Players read runway overrides" ON public.airport_runway_overrides FOR SELECT TO authenticated USING (true);

-- Short-hop thresholds: T1 90, T2 90, T3 180, T4 320, T5 350, T6 450, T7 600 NM.
UPDATE public.economy_config SET value = '[90,90,180,320,350,450,600]'::jsonb WHERE key = 'short_hop_threshold_by_tier';

-- Effective runway physics: overrides win over imported values.
CREATE OR REPLACE FUNCTION public.route_board_runway_ok(p_icao text, p_paved integer, p_unpaved integer, p_longest integer, p_min_ft integer, p_unpaved_capable boolean)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  WITH r AS (
    SELECT coalesce(o.longest_paved_ft, p_paved) paved, coalesce(o.longest_unpaved_ft, p_unpaved) unpaved
    FROM (SELECT 1) x LEFT JOIN public.airport_runway_overrides o ON o.icao = p_icao
  )
  SELECT CASE
    WHEN r.paved IS NULL AND r.unpaved IS NULL THEN coalesce(p_longest >= p_min_ft * 1.1, false)
    ELSE coalesce(r.paved >= p_min_ft * 1.1, false)
      OR (p_unpaved_capable AND coalesce(r.unpaved >= p_min_ft * 1.1, false))
  END FROM r
$$;

-- Ideal destination demand size for a cabin (airports.size = passenger demand 1..7).
CREATE OR REPLACE FUNCTION public.route_board_ideal_size(p_pax integer)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN p_pax <= 4 THEN 1 WHEN p_pax <= 9 THEN 2 WHEN p_pax <= 19 THEN 3
              WHEN p_pax <= 50 THEN 4 WHEN p_pax <= 100 THEN 5 WHEN p_pax <= 200 THEN 6 ELSE 7 END
$$;

-- Deterministic hourly selection: up to 3 own FBOs first, then demand-weighted md5 draw (Efraimidis–Spirakis).
CREATE OR REPLACE FUNCTION public.route_board_candidates(p_aircraft_id uuid, p_hour bigint DEFAULT NULL)
RETURNS TABLE(icao text, distance_nm double precision, is_fbo boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE f fleet_aircraft%ROWTYPE; t aircraft_types%ROWTYPE; o airports%ROWTYPE;
  hr bigint := coalesce(p_hour, floor(extract(epoch FROM now()) / 3600)::bigint);
  max_nm double precision; min_nm double precision; ideal integer; dlat double precision; dlon double precision;
BEGIN
  SELECT a.* INTO f FROM fleet_aircraft a JOIN companies c ON c.id = a.company_id
   WHERE a.id = p_aircraft_id AND c.user_id = (SELECT auth.uid()) AND a.returned_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  SELECT * INTO t FROM aircraft_types WHERE id = f.aircraft_type_id;
  SELECT * INTO o FROM airports WHERE airports.icao = f.location_icao;
  max_nm := least(t.range_nm::double precision, public.aircraft_physical_range_nm(t.id)) * public.dispatch_usable_range_pct();
  min_nm := coalesce((SELECT (value ->> (t.tier - 1))::double precision FROM economy_config WHERE key = 'short_hop_threshold_by_tier'), 90);
  ideal := public.route_board_ideal_size(t.pax);
  dlat := max_nm / 60.0;
  dlon := max_nm / greatest(60.0 * cos(radians(o.lat)), 1.0);
  RETURN QUERY
  WITH pool AS (
    SELECT a.icao, public.airport_distance_nm(o.lat, o.lon, a.lat, a.lon)::double precision nm, a.size,
           EXISTS (SELECT 1 FROM company_fobs b WHERE b.company_id = f.company_id AND b.airport_icao = a.icao AND b.closed_at IS NULL) fbo
    FROM airports a
    WHERE a.icao <> o.icao
      AND a.lat BETWEEN o.lat - dlat AND o.lat + dlat
      AND (dlon >= 180 OR a.lon BETWEEN o.lon - dlon AND o.lon + dlon OR a.lon NOT BETWEEN -180 + dlon AND 180 - dlon)
      AND public.route_board_runway_ok(a.icao, a.longest_paved_ft, a.longest_unpaved_ft, a.longest_runway_ft, t.minimum_runway_ft, t.unpaved_capable)
  ), eligible AS (
    SELECT p.*, (('x' || substr(md5(p.icao || f.id::text || o.icao || hr::text), 1, 8))::bit(32)::bigint + 1) / 4294967297.0 u
    FROM pool p WHERE p.nm BETWEEN min_nm AND max_nm
  ), fbos AS (
    SELECT e.icao, e.nm, true AS fbo, row_number() OVER (ORDER BY e.u) rk FROM eligible e WHERE e.fbo
  ), picked_fbos AS (SELECT * FROM fbos WHERE rk <= 3),
  rest AS (
    SELECT e.icao, e.nm, false AS fbo FROM eligible e
    WHERE e.icao NOT IN (SELECT pf.icao FROM picked_fbos pf)
    ORDER BY -ln(e.u) * (1 + abs(e.size - ideal)) ASC
    LIMIT greatest(0, 30 - (SELECT count(*) FROM picked_fbos))
  )
  SELECT pf.icao, pf.nm, pf.fbo FROM picked_fbos pf
  UNION ALL SELECT r.icao, r.nm, r.fbo FROM rest r;
END $$;

-- Board rows: each destination quoted with its own automatic load (no loaded_discovery → no
-- "Selected payload unavailable" carry-over between routes).
CREATE OR REPLACE FUNCTION public.get_route_board(p_aircraft_id uuid)
RETURNS TABLE(airport jsonb, distance_nm double precision, is_fbo boolean, estimated_revenue numeric, estimated_margin numeric, estimate_error text, hour_bucket bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; q jsonb; hr bigint := floor(extract(epoch FROM now()) / 3600)::bigint;
BEGIN
  PERFORM set_config('smoothsky.loaded_discovery', '', true);
  PERFORM set_config('smoothsky.passengers', '', true);
  PERFORM set_config('smoothsky.target_fuel', '', true);
  PERFORM set_config('smoothsky.ferry', '', true);
  FOR r IN SELECT c.*, to_jsonb(a) - 'data_source' - 'classification_source' AS a FROM public.route_board_candidates(p_aircraft_id, hr) c JOIN airports a ON a.icao = c.icao LOOP
    q := public.dispatch_destination_estimate(p_aircraft_id, r.icao, 0, false);
    airport := r.a || coalesce(jsonb_strip_nulls(q -> 'fuel'), '{}'::jsonb);
    distance_nm := r.distance_nm; is_fbo := r.is_fbo;
    estimated_revenue := (q ->> 'estimated_revenue')::numeric; estimated_margin := (q ->> 'estimated_margin')::numeric;
    estimate_error := q ->> 'estimate_error'; hour_bucket := hr;
    RETURN NEXT;
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION public.route_board_candidates(uuid, bigint) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_route_board(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_route_board(uuid) TO authenticated;

COMMIT;
