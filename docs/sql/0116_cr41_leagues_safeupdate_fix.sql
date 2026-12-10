-- 0116 — CR-41 hotfix: refresh_specialization_leagues() failed with "DELETE requires a WHERE clause".
-- Cause: Supabase loads pg_safeupdate for API (PostgREST) requests. The first refresh ran in the SQL Editor
-- (no safeupdate), but the lazy 15-minute refresh runs inside get_specialization_leaderboard() called via the API,
-- where a bare DELETE is rejected. Fix: DELETE ... WHERE true. No data, ranking rule or grant changes.
-- Manual, replayable: run once in the Supabase SQL Editor (DEV, then PROD). Independent of 0115 (CR-43). Frontend unchanged.

BEGIN;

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

  UPDATE public.specialization_league_state SET refreshed_at = started, watermark = started WHERE id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.refresh_specialization_leagues(boolean) FROM PUBLIC, anon, authenticated;

COMMIT;
