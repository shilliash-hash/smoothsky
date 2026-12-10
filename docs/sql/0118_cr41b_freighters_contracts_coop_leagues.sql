-- 0118 — CR-41b: three more Specialization Leagues (Freighters, Contract Hunter, Apes Strong Together / coop).
-- Manual, replayable migration (Supabase SQL Editor, DEV first, then PROD).
-- REQUIRES on the target database: 0114 + 0116 (CR-41), 0115 (CR-43: aircraft_types.is_freighter),
-- 0117 (CR-32: coop_cargo_legs). The pre-check below aborts cleanly if any is missing.
--
-- Sources (all frozen at settlement; settled flights, quotes and the ledger are only READ):
--   freighter    aircraft_types.is_freighter via fleet_aircraft, frozen into the fact row
--   relay        estimate ? 'coop_leg_id' (flight_quote_coop); delivered kg = cargo_kg, 0 when
--                settlement.coop.cargo_factor = 0 (cargo DESTROYED on a hard landing)
--   contracts    settlement.mission_category MEDEVAC / AOG / CHARTER (VIP <= 20 PAX, GROUP > 20 PAX);
--                on time = no settlement.late_penalty; payout = settlement.revenue
--   coop         coop_cargo_legs status SETTLED with payout_amount > 0 (destroyer legs get 0 and do not count);
--                partners = distinct OTHER users' airlines that settled legs on the same contracts
-- Rules kept from CR-41: ACARS only, personal companies excluded, ferry excluded (freighters),
-- refresh max once / 15 min, try-lock, every DELETE has a WHERE (pg_safeupdate).
-- New fact columns for flights already in the fact table are filled once (backfill below); existing values untouched.

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.specialization_flight_facts') IS NULL THEN RAISE EXCEPTION '0118 needs 0114 (CR-41) first'; END IF;
  IF to_regclass('public.coop_cargo_legs') IS NULL THEN RAISE EXCEPTION '0118 needs 0117 (CR-32) first'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='is_freighter')
    THEN RAISE EXCEPTION '0118 needs 0115 (CR-43) first'; END IF;
END $$;

-- 1) New fact columns + grid table -----------------------------------------------------------------
ALTER TABLE public.specialization_flight_facts
  ADD COLUMN IF NOT EXISTS is_freighter   boolean,
  ADD COLUMN IF NOT EXISTS is_relay       boolean,
  ADD COLUMN IF NOT EXISTS freight_kg     numeric,
  ADD COLUMN IF NOT EXISTS mission_kind   text,
  ADD COLUMN IF NOT EXISTS mission_late   boolean,
  ADD COLUMN IF NOT EXISTS mission_payout numeric;

CREATE TABLE IF NOT EXISTS public.specialization_league_grid (
  league     text     NOT NULL,
  slot       text     NOT NULL,
  sort       smallint NOT NULL DEFAULT 0,
  company_id uuid     NOT NULL,
  value      numeric  NOT NULL,
  flights    integer  NOT NULL,
  PRIMARY KEY (league, slot)
);
ALTER TABLE public.specialization_league_grid ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.specialization_league_grid FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.specialization_league_grid TO service_role;

-- 2) One-time fill of the new columns for facts ingested before 0118 (only rows still NULL) --------
UPDATE public.specialization_flight_facts ff SET
  is_freighter   = coalesce(t.is_freighter, false),
  is_relay       = f.estimate ? 'coop_leg_id',
  freight_kg     = CASE WHEN f.estimate ? 'coop_leg_id' AND public.specialization_jnum(f.settlement->'coop'->'cargo_factor') = 0 THEN 0
                        ELSE ff.cargo_kg END,
  mission_kind   = CASE f.settlement->>'mission_category'
                     WHEN 'MEDEVAC' THEN 'MEDEVAC' WHEN 'AOG' THEN 'AOG'
                     WHEN 'CHARTER' THEN CASE WHEN coalesce(f.passengers, 0) <= 20 THEN 'VIP' ELSE 'GROUP' END END,
  mission_late   = coalesce(public.specialization_jnum(f.settlement->'late_penalty'), 0) > 0,
  mission_payout = CASE WHEN f.settlement->>'mission_category' IN ('MEDEVAC','AOG','CHARTER')
                        THEN greatest(coalesce(public.specialization_jnum(f.settlement->'revenue'), 0), 0) ELSE 0 END
FROM public.flights f
LEFT JOIN public.fleet_aircraft fa ON fa.id = f.aircraft_id
LEFT JOIN public.aircraft_types t ON t.id = fa.aircraft_type_id
WHERE f.id = ff.flight_id AND ff.is_freighter IS NULL;

ALTER TABLE public.specialization_flight_facts
  ALTER COLUMN is_freighter SET DEFAULT false, ALTER COLUMN is_relay SET DEFAULT false,
  ALTER COLUMN freight_kg SET DEFAULT 0, ALTER COLUMN mission_late SET DEFAULT false,
  ALTER COLUMN mission_payout SET DEFAULT 0;

-- 3) Refresh with the three new leagues + grid ------------------------------------------------------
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

  -- 3a) Ingest new completed flights (CR-41b adds freighter/relay/mission columns) (incremental; full scan only on the very first run).
  INSERT INTO public.specialization_flight_facts AS ff (
    flight_id, company_id, completed_at, is_acars, is_ferry, tier, hours, distance_nm, passengers,
    cargo_kg, vip_revenue, is_bush, origin_country, dest_country, landing_vs_abs,
    is_freighter, is_relay, freight_kg, mission_kind, mission_late, mission_payout)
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
                 specialization_jnum(f.telemetry->'pirep'->'landing_rate_fpm'))),
    coalesce(t.is_freighter, false),
    f.estimate ? 'coop_leg_id',
    CASE WHEN f.estimate ? 'coop_leg_id' AND specialization_jnum(f.settlement->'coop'->'cargo_factor') = 0 THEN 0
         ELSE greatest(coalesce(specialization_jnum(f.settlement->'cargo_kg'), specialization_jnum(f.estimate->'cargo_kg'), 0), 0) END,
    CASE f.settlement->>'mission_category'
         WHEN 'MEDEVAC' THEN 'MEDEVAC' WHEN 'AOG' THEN 'AOG'
         WHEN 'CHARTER' THEN CASE WHEN coalesce(f.passengers, 0) <= 20 THEN 'VIP' ELSE 'GROUP' END END,
    coalesce(specialization_jnum(f.settlement->'late_penalty'), 0) > 0,
    CASE WHEN f.settlement->>'mission_category' IN ('MEDEVAC','AOG','CHARTER')
         THEN greatest(coalesce(specialization_jnum(f.settlement->'revenue'), 0), 0) ELSE 0 END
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
  DELETE FROM public.specialization_league_ranks WHERE true;  -- pg_safeupdate (PostgREST) rejects DELETE without WHERE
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
    UNION ALL
    -- CR-41b: dedicated freighters (CR-43) + Relay Freight sectors (CR-32), delivered kg
    SELECT 'freighters', company_id, icao_code, sum(freight_kg), count(*), count(*)
      FROM facts WHERE NOT is_ferry AND (is_freighter OR is_relay) AND freight_kg > 0 GROUP BY company_id, icao_code
    UNION ALL
    -- CR-41b: special missions delivered on time (no late_penalty in the frozen settlement)
    SELECT 'contracts', company_id, icao_code, count(*), sum(mission_payout), count(*)
      FROM facts WHERE mission_kind IS NOT NULL AND NOT mission_late GROUP BY company_id, icao_code
    UNION ALL
    -- CR-41b: Apes Strong Together = settled Relay legs with a payout; secondary = distinct partner airlines
    SELECT 'coop', l.company_id, c.icao_code, count(*),
           (SELECT count(DISTINCT o.company_id) FROM public.coop_cargo_legs o
             JOIN public.companies oc ON oc.id = o.company_id AND NOT oc.is_personal AND oc.user_id <> c.user_id
            WHERE o.status = 'SETTLED' AND o.payout_amount > 0
              AND o.contract_id IN (SELECT m.contract_id FROM public.coop_cargo_legs m
                                     WHERE m.company_id = l.company_id AND m.status = 'SETTLED' AND m.payout_amount > 0)),
           count(*)
      FROM public.coop_cargo_legs l
      JOIN public.companies c ON c.id = l.company_id AND NOT c.is_personal
     WHERE l.status = 'SETTLED' AND l.payout_amount > 0
     GROUP BY l.company_id, c.icao_code, c.user_id
  )
  SELECT league, company_id,
         row_number() OVER (PARTITION BY league ORDER BY
           CASE WHEN league = 'butter' THEN value ELSE -value END, secondary DESC, icao_code)::int,
         round(value, 2), round(coalesce(secondary, 0), 2), flights
  FROM agg
  WHERE league = 'butter' OR (league = 'bizjet' AND (value > 0 OR secondary > 0)) OR value > 0;

  -- 3c) Butter Boss by tier: lowest AVG(|V/S|), min. 5 valid landings in that tier.
  DELETE FROM public.specialization_butter_tiers WHERE true;  -- pg_safeupdate (PostgREST) rejects DELETE without WHERE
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

  -- 3d) CR-41b grid: Freighters leader per tier, Contract Hunter leader per mission kind.
  DELETE FROM public.specialization_league_grid WHERE true;  -- pg_safeupdate (PostgREST) rejects DELETE without WHERE
  INSERT INTO public.specialization_league_grid (league, slot, sort, company_id, value, flights)
  SELECT DISTINCT ON (g.slot) 'freighters', g.slot, g.sort, g.company_id, g.value, g.flights
  FROM (
    SELECT 'T' || ff.tier AS slot, ff.tier::smallint AS sort, ff.company_id, c.icao_code,
           round(sum(ff.freight_kg), 2) AS value, count(*)::int AS flights
    FROM public.specialization_flight_facts ff
    JOIN public.companies c ON c.id = ff.company_id AND NOT c.is_personal
    WHERE ff.is_acars AND NOT ff.is_ferry AND ff.tier IS NOT NULL AND (ff.is_freighter OR ff.is_relay) AND ff.freight_kg > 0
    GROUP BY ff.tier, ff.company_id, c.icao_code
  ) g
  ORDER BY g.slot, g.value DESC, g.flights DESC, g.icao_code;
  INSERT INTO public.specialization_league_grid (league, slot, sort, company_id, value, flights)
  SELECT DISTINCT ON (g.slot) 'contracts', g.slot, g.sort, g.company_id, g.value, g.flights
  FROM (
    SELECT ff.mission_kind AS slot,
           CASE ff.mission_kind WHEN 'MEDEVAC' THEN 1 WHEN 'AOG' THEN 2 WHEN 'VIP' THEN 3 ELSE 4 END::smallint AS sort,
           ff.company_id, c.icao_code, count(*)::numeric AS value, count(*)::int AS flights,
           sum(ff.mission_payout) AS payout
    FROM public.specialization_flight_facts ff
    JOIN public.companies c ON c.id = ff.company_id AND NOT c.is_personal
    WHERE ff.is_acars AND ff.mission_kind IS NOT NULL AND NOT ff.mission_late
    GROUP BY ff.mission_kind, ff.company_id, c.icao_code
  ) g
  ORDER BY g.slot, g.value DESC, g.payout DESC, g.icao_code;

  UPDATE public.specialization_league_state SET refreshed_at = started, watermark = started WHERE id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.refresh_specialization_leagues(boolean) FROM PUBLIC, anon, authenticated;

-- 4) Client RPC: 11 leagues + generic 'grid' ('tiers' kept for the CR-41 frontend) -----------------

CREATE OR REPLACE FUNCTION public.get_specialization_leaderboard(p_league text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid();
  my_company uuid;
  result jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '42501'; END IF;
  IF p_league IS NULL OR p_league NOT IN ('bush','globetrotter','ga','bizjet','regional','longhaul','cargo','butter','freighters','contracts','coop') THEN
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
      FROM public.specialization_butter_tiers b JOIN public.companies c ON c.id = b.company_id), '[]'::jsonb) END,
    -- CR-41b: generic leader grid (Butter by tier, Freighters by tier, Contract Hunter by mission kind).
    'grid', CASE WHEN p_league = 'butter' THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'slot', 'T' || b.tier, 'company_name', c.name, 'icao_code', c.icao_code, 'is_supporter', c.is_supporter,
               'value', b.avg_vs, 'flights', b.flights, 'is_me', c.id = my_company) ORDER BY b.tier)
      FROM public.specialization_butter_tiers b JOIN public.companies c ON c.id = b.company_id), '[]'::jsonb)
    ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'slot', g.slot, 'company_name', c.name, 'icao_code', c.icao_code, 'is_supporter', c.is_supporter,
               'value', g.value, 'flights', g.flights, 'is_me', c.id = my_company) ORDER BY g.sort, g.slot)
      FROM public.specialization_league_grid g JOIN public.companies c ON c.id = g.company_id
      WHERE g.league = p_league), '[]'::jsonb) END
  ) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.get_specialization_leaderboard(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_specialization_leaderboard(text) TO authenticated;


-- 5) Rebuild now so the new leagues are visible immediately --------------------------------------
SELECT public.refresh_specialization_leagues(true);

COMMIT;

-- Post-check (optional):
--   SELECT league, count(*) FROM public.specialization_league_ranks GROUP BY 1 ORDER BY 1;
--   SELECT * FROM public.specialization_league_grid ORDER BY league, sort;
--   SELECT count(*) FILTER (WHERE is_freighter IS NULL) AS unfilled FROM public.specialization_flight_facts;  -- expect 0
