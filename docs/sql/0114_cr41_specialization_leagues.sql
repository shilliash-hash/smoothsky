-- 0114 — CR-41: 8 Specialization Leagues & Category Leaderboards.
-- Manual, replayable migration (run on DEV first, then PROD, in the Supabase SQL Editor).
-- Depends only on objects that are live on PROD up to 0113. Does NOT use anything from 0110–0112.
--
-- What it does
--   * public.specialization_flight_facts  – one slim row per COMPLETED flight (scalars only, no JSONB).
--     Values are copied once from the frozen settlement and never rewritten (ON CONFLICT DO NOTHING):
--     settled flights, quotes and the ledger are only READ, never changed.
--   * public.specialization_league_ranks  – precomputed ranking per league (8 leagues × companies).
--   * public.specialization_butter_tiers  – Butter Boss leader per aircraft tier.
--   * public.specialization_league_state  – singleton: last refresh time + ingestion watermark.
--   * public.refresh_specialization_leagues(force) – internal; ingests only flights completed since the
--     last watermark (2 h overlap, index flights_radar_completed) and rebuilds the small rank tables.
--     Runs at most once per 15 minutes, lazily on read, under pg_try_advisory_xact_lock (never waits).
--   * public.get_specialization_leaderboard(p_league text) RETURNS jsonb – the ONLY client entry point:
--     TOP 25 + the caller's own company position (+ Butter Boss by tier for 'butter').
--
-- Data sources (verified against the schema built from drizzle/ + supabase/migrations/ + docs/sql/):
--   hours        coalesce(settlement.minutes, flights.estimated_minutes)/60   (same rule as leaderboard_totals)
--   distance     coalesce(settlement.distance_nm, flights.distance_nm)        (settlement includes divert legs)
--   passengers   flights.passengers                                           (same rule as leaderboard_totals)
--   cargo kg     coalesce(settlement.cargo_kg, estimate.cargo_kg, 0)          (frozen at dispatch, copied into settlement)
--   VIP revenue  settlement.revenue WHERE settlement.mission_category='CHARTER' AND passengers<=20
--                (VIP/Group split = 0089 + src/lib/missions.ts charterKind: <=20 PAX is VIP)
--   touchdown    settlement.landing_rate_fpm (written by passenger_landing_tip() at settlement, ACARS only),
--                fallback telemetry.landing_rate_fpm / telemetry.pirep.landing_rate_fpm; numbers only.
--   tier         aircraft_types.tier via fleet_aircraft, frozen into the fact row at ingestion.
--   country      airports.country
--   bush         airport_runway_overrides first, then airports (same precedence as route_board_runway_ok)
--
-- Anti-exploit rules
--   * Only execution_source='ACARS_AGENT' counts (WEB_MANUAL test flights can be settled without a sim).
--   * Personal (pilot-only) companies are excluded, as in leaderboard_totals().
--   * Ferry flights (estimate.ferry=true) count only for Smooth Landing.
--   * Bush: an unpaved strip counts only when the airport has no paved runway >= 2500 ft
--     (otherwise a hub with a grass strip would qualify every airliner).
--
-- Rollback (if ever needed):
--   DROP FUNCTION IF EXISTS public.get_specialization_leaderboard(text);
--   DROP FUNCTION IF EXISTS public.refresh_specialization_leagues(boolean);
--   DROP FUNCTION IF EXISTS public.specialization_jnum(jsonb);
--   DROP TABLE IF EXISTS public.specialization_butter_tiers, public.specialization_league_ranks,
--     public.specialization_league_state, public.specialization_flight_facts;

BEGIN;

-- 1) Tables ----------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.specialization_flight_facts (
  flight_id      uuid PRIMARY KEY REFERENCES public.flights(id) ON DELETE CASCADE,
  company_id     uuid NOT NULL,
  completed_at   timestamptz NOT NULL,
  is_acars       boolean NOT NULL,
  is_ferry       boolean NOT NULL,
  tier           smallint,
  hours          numeric NOT NULL DEFAULT 0,
  distance_nm    numeric NOT NULL DEFAULT 0,
  passengers     integer NOT NULL DEFAULT 0,
  cargo_kg       numeric NOT NULL DEFAULT 0,
  vip_revenue    numeric NOT NULL DEFAULT 0,
  is_bush        boolean NOT NULL DEFAULT false,
  origin_country text,
  dest_country   text,
  landing_vs_abs numeric
);
CREATE INDEX IF NOT EXISTS specialization_flight_facts_company
  ON public.specialization_flight_facts (company_id);

CREATE TABLE IF NOT EXISTS public.specialization_league_ranks (
  league     text    NOT NULL,
  company_id uuid    NOT NULL,
  rank       integer NOT NULL,
  value      numeric NOT NULL,
  secondary  numeric NOT NULL DEFAULT 0,
  flights    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (league, company_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS specialization_league_ranks_rank
  ON public.specialization_league_ranks (league, rank);

CREATE TABLE IF NOT EXISTS public.specialization_butter_tiers (
  tier       smallint PRIMARY KEY,
  company_id uuid     NOT NULL,
  avg_vs     numeric  NOT NULL,
  flights    integer  NOT NULL
);

CREATE TABLE IF NOT EXISTS public.specialization_league_state (
  id           boolean PRIMARY KEY DEFAULT true CHECK (id),
  refreshed_at timestamptz,
  watermark    timestamptz
);
INSERT INTO public.specialization_league_state (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

-- Server-only tables: no client access at all, read only through the SECURITY DEFINER RPC.
ALTER TABLE public.specialization_flight_facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.specialization_league_ranks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.specialization_butter_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.specialization_league_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.specialization_flight_facts, public.specialization_league_ranks,
  public.specialization_butter_tiers, public.specialization_league_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.specialization_flight_facts, public.specialization_league_ranks,
  public.specialization_butter_tiers, public.specialization_league_state TO service_role;

-- 2) Helper: safe JSON number (a malformed value must never break the refresh) ----------------------

CREATE OR REPLACE FUNCTION public.specialization_jnum(j jsonb)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = public AS $$
  SELECT CASE WHEN jsonb_typeof(j) = 'number' THEN (j #>> '{}')::numeric END
$$;
REVOKE ALL ON FUNCTION public.specialization_jnum(jsonb) FROM PUBLIC, anon, authenticated;

-- 3) Refresh (internal) ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.refresh_specialization_leagues(p_force boolean DEFAULT false)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  st public.specialization_league_state%ROWTYPE;
  started timestamptz := now();
BEGIN
  SELECT * INTO st FROM public.specialization_league_state WHERE id;
  IF NOT p_force AND st.refreshed_at IS NOT NULL AND st.refreshed_at > now() - interval '15 minutes' THEN
    RETURN false;
  END IF;
  -- One refresher at a time; everybody else serves the previous snapshot instead of waiting.
  IF NOT pg_try_advisory_xact_lock(4141041) THEN RETURN false; END IF;
  SELECT * INTO st FROM public.specialization_league_state WHERE id;  -- re-read after the lock
  IF NOT p_force AND st.refreshed_at IS NOT NULL AND st.refreshed_at > now() - interval '15 minutes' THEN
    RETURN false;
  END IF;

  -- 3a) Ingest new completed flights (incremental; full scan only on the very first run).
  INSERT INTO public.specialization_flight_facts AS ff (
    flight_id, company_id, completed_at, is_acars, is_ferry, tier, hours, distance_nm, passengers,
    cargo_kg, vip_revenue, is_bush, origin_country, dest_country, landing_vs_abs)
  SELECT
    f.id, f.company_id, f.completed_at,
    f.execution_source = 'ACARS_AGENT',
    coalesce(f.estimate->>'ferry', 'false') = 'true',
    t.tier,
    greatest(coalesce(specialization_jnum(f.settlement->'minutes'), f.estimated_minutes, 0), 0) / 60,
    greatest(coalesce(specialization_jnum(f.settlement->'distance_nm'), f.distance_nm, 0), 0),
    greatest(coalesce(f.passengers, 0), 0),
    greatest(coalesce(specialization_jnum(f.settlement->'cargo_kg'), specialization_jnum(f.estimate->'cargo_kg'), 0), 0),
    CASE WHEN f.settlement->>'mission_category' = 'CHARTER' AND coalesce(f.passengers, 0) <= 20
         THEN greatest(coalesce(specialization_jnum(f.settlement->'revenue'), 0), 0) ELSE 0 END,
    ob.bush OR db.bush,
    oa.country, da.country,
    abs(coalesce(specialization_jnum(f.settlement->'landing_rate_fpm'),
                 specialization_jnum(f.telemetry->'landing_rate_fpm'),
                 specialization_jnum(f.telemetry->'pirep'->'landing_rate_fpm')))
  FROM public.flights f
  LEFT JOIN public.fleet_aircraft fa ON fa.id = f.aircraft_id
  LEFT JOIN public.aircraft_types t ON t.id = fa.aircraft_type_id
  JOIN public.airports oa ON oa.icao = f.origin_icao
  JOIN public.airports da ON da.icao = f.destination_icao
  LEFT JOIN public.airport_runway_overrides oo ON oo.icao = f.origin_icao
  LEFT JOIN public.airport_runway_overrides dov ON dov.icao = f.destination_icao
  CROSS JOIN LATERAL (SELECT
      (coalesce(oo.longest_unpaved_ft, oa.longest_unpaved_ft, 0) > 0 AND coalesce(oo.longest_paved_ft, oa.longest_paved_ft, 0) < 2500)
      OR coalesce(greatest(coalesce(oo.longest_paved_ft, oa.longest_paved_ft), coalesce(oo.longest_unpaved_ft, oa.longest_unpaved_ft)), oa.longest_runway_ft) < 2500
      OR (oa.freight_code & 128) <> 0 AS bush) ob
  CROSS JOIN LATERAL (SELECT
      (coalesce(dov.longest_unpaved_ft, da.longest_unpaved_ft, 0) > 0 AND coalesce(dov.longest_paved_ft, da.longest_paved_ft, 0) < 2500)
      OR coalesce(greatest(coalesce(dov.longest_paved_ft, da.longest_paved_ft), coalesce(dov.longest_unpaved_ft, da.longest_unpaved_ft)), da.longest_runway_ft) < 2500
      OR (da.freight_code & 128) <> 0 AS bush) db
  WHERE f.status = 'COMPLETED'
    AND f.completed_at IS NOT NULL
    AND (st.watermark IS NULL OR f.completed_at >= st.watermark - interval '2 hours')
  ON CONFLICT (flight_id) DO NOTHING;

  -- 3b) Rebuild rankings from the slim fact table (no JSONB, no flights scan).
  DELETE FROM public.specialization_league_ranks;
  INSERT INTO public.specialization_league_ranks (league, company_id, rank, value, secondary, flights)
  WITH facts AS MATERIALIZED (
    SELECT ff.*, c.icao_code
    FROM public.specialization_flight_facts ff
    JOIN public.companies c ON c.id = ff.company_id AND NOT c.is_personal
    WHERE ff.is_acars
  ),
  agg AS (
    SELECT 'bush'::text AS league, company_id, icao_code, count(*)::numeric AS value, sum(hours) AS secondary, count(*)::int AS flights
      FROM facts WHERE NOT is_ferry AND is_bush GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'globetrotter', g.company_id, g.icao_code, count(DISTINCT g.country), max(g.flights), max(g.flights)
      FROM (SELECT company_id, icao_code, x.country, count(*) OVER (PARTITION BY company_id) / 2 AS flights
              FROM facts CROSS JOIN LATERAL (VALUES (origin_country), (dest_country)) x(country)
             WHERE NOT is_ferry) g
     WHERE nullif(g.country, '') IS NOT NULL
     GROUP BY g.company_id, g.icao_code
    UNION ALL
    SELECT 'ga', company_id, icao_code, sum(hours), count(*), count(*)
      FROM facts WHERE NOT is_ferry AND tier IN (1, 2) GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'bizjet', company_id, icao_code, sum(vip_revenue), sum(hours), count(*)
      FROM facts WHERE NOT is_ferry AND tier = 4 GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'regional', company_id, icao_code, sum(passengers), count(*), count(*)
      FROM facts WHERE NOT is_ferry AND tier = 5 GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'longhaul', company_id, icao_code, sum(distance_nm), count(*), count(*)
      FROM facts WHERE NOT is_ferry AND (tier >= 6 OR distance_nm > 1500) GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'cargo', company_id, icao_code, sum(cargo_kg), count(*), count(*)
      FROM facts WHERE NOT is_ferry AND cargo_kg > 0 GROUP BY company_id, icao_code
    UNION ALL
    SELECT 'butter', company_id, icao_code, round(avg(landing_vs_abs), 1), count(*), count(*)
      FROM facts WHERE landing_vs_abs >= 5 GROUP BY company_id, icao_code HAVING count(*) >= 10
  )
  SELECT league, company_id,
         row_number() OVER (PARTITION BY league ORDER BY
           CASE WHEN league = 'butter' THEN value ELSE -value END, secondary DESC, icao_code)::int,
         round(value, 2), round(coalesce(secondary, 0), 2), flights
  FROM agg
  WHERE league = 'butter' OR (league = 'bizjet' AND (value > 0 OR secondary > 0)) OR value > 0;

  -- 3c) Butter Boss by tier: lowest AVG(|V/S|), min. 5 valid landings in that tier.
  DELETE FROM public.specialization_butter_tiers;
  INSERT INTO public.specialization_butter_tiers (tier, company_id, avg_vs, flights)
  SELECT DISTINCT ON (b.tier) b.tier, b.company_id, b.avg_vs, b.flights
  FROM (
    SELECT ff.tier, ff.company_id, c.icao_code, round(avg(ff.landing_vs_abs), 1) AS avg_vs, count(*)::int AS flights
    FROM public.specialization_flight_facts ff
    JOIN public.companies c ON c.id = ff.company_id AND NOT c.is_personal
    WHERE ff.is_acars AND ff.tier IS NOT NULL AND ff.landing_vs_abs >= 5
    GROUP BY ff.tier, ff.company_id, c.icao_code
    HAVING count(*) >= 5
  ) b
  ORDER BY b.tier, b.avg_vs, b.flights DESC, b.icao_code;

  UPDATE public.specialization_league_state SET refreshed_at = started, watermark = started WHERE id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.refresh_specialization_leagues(boolean) FROM PUBLIC, anon, authenticated;

-- 4) Client RPC ------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_specialization_leaderboard(p_league text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid();
  my_company uuid;
  result jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  IF p_league IS NULL OR p_league NOT IN ('bush','globetrotter','ga','bizjet','regional','longhaul','cargo','butter') THEN
    RAISE EXCEPTION 'Unknown league' USING ERRCODE = '22023';
  END IF;

  PERFORM public.refresh_specialization_leagues(false);

  SELECT c.id INTO my_company FROM public.companies c WHERE c.user_id = uid AND NOT c.is_personal LIMIT 1;

  SELECT jsonb_build_object(
    'league', p_league,
    'refreshed_at', (SELECT refreshed_at FROM public.specialization_league_state WHERE id),
    'total', (SELECT count(*) FROM public.specialization_league_ranks r WHERE r.league = p_league),
    'rows', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'rank', r.rank, 'company_name', c.name, 'icao_code', c.icao_code, 'home_base_icao', c.home_base_icao,
               'is_supporter', c.is_supporter, 'value', r.value, 'secondary', r.secondary, 'flights', r.flights,
               'is_me', c.id = my_company) ORDER BY r.rank)
      FROM public.specialization_league_ranks r JOIN public.companies c ON c.id = r.company_id
      WHERE r.league = p_league AND r.rank <= 25), '[]'::jsonb),
    'me', CASE WHEN my_company IS NULL THEN NULL ELSE (
      SELECT jsonb_build_object(
               'rank', r.rank, 'company_name', c.name, 'icao_code', c.icao_code, 'home_base_icao', c.home_base_icao,
               'is_supporter', c.is_supporter, 'value', r.value, 'secondary', coalesce(r.secondary, 0),
               'flights', coalesce(r.flights, 0), 'is_me', true)
      FROM public.companies c
      LEFT JOIN public.specialization_league_ranks r ON r.company_id = c.id AND r.league = p_league
      WHERE c.id = my_company) END,
    'tiers', CASE WHEN p_league <> 'butter' THEN '[]'::jsonb ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'tier', b.tier, 'company_name', c.name, 'icao_code', c.icao_code, 'is_supporter', c.is_supporter,
               'avg_vs', b.avg_vs, 'flights', b.flights, 'is_me', c.id = my_company) ORDER BY b.tier)
      FROM public.specialization_butter_tiers b JOIN public.companies c ON c.id = b.company_id), '[]'::jsonb) END
  ) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.get_specialization_leaderboard(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_specialization_leaderboard(text) TO authenticated;

-- 5) Initial backfill (one full pass over COMPLETED flights; later refreshes are incremental) ------
SELECT public.refresh_specialization_leagues(true);

COMMIT;

-- Post-check (optional):
--   SELECT league, count(*) FROM public.specialization_league_ranks GROUP BY 1 ORDER BY 1;
--   SELECT count(*) FROM public.specialization_flight_facts;
--   SELECT * FROM public.specialization_league_state;
