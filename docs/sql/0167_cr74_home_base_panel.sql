-- 0167 · CR-74 · Dashboard Home base panel: airport level, the airline's daily cap and the two Satellite FBOs in one read
-- Manual, replayable migration (Supabase SQL Editor, whole file). A second run changes nothing.
-- Requires 0155 (CR-65) and 0162 (CR-70). Adds ONE read-only function, my_bases_development(uuid). Nothing else is replaced:
-- no change to airport_development_card, airport_dev_ingest, airport_dev_facts, levels, progress, quotes or settled flights.
--   Airports: the company's home base + its open FBOs (company_fobs.closed_at IS NULL) -> at most 3 rows (MAIN + 2 SATELLITE).
--   my_today_pct uses exactly the predicate of airport_development_card (0162), so the dashboard and the radar card always agree.
--   The cap stays per company owner (companies.user_id) and its value stays airport_dev_owner_daily_pct.
--   target_pax / target_cargo_kg: the bar's frozen targets (L1 targets when the airport has no state yet), used by the UI to turn the
--   remaining cap into "room for ~N PAX or ~N kg" (same maths as devCapRoom on the radar card).
-- Cost: <= 3 primary-key reads on airport_dev_state + <= 3 range sums on airport_dev_facts_owner_day (icao, owner_id, completed_at).
BEGIN;

CREATE OR REPLACE FUNCTION public.my_bases_development(p_company uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid  uuid := auth.uid();
  day0 timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  hb   text;
  rows jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  SELECT c.home_base_icao INTO hb FROM companies c
   WHERE c.id = p_company AND c.user_id = uid AND NOT c.is_personal;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not your company' USING ERRCODE = '42501'; END IF;

  WITH a AS (
    SELECT hb AS icao WHERE hb IS NOT NULL
    UNION
    SELECT f.airport_icao FROM company_fobs f WHERE f.company_id = p_company AND f.closed_at IS NULL
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'icao', a.icao,
           'level', coalesce(s.level, 1),
           'progress_pct', round(least(coalesce(s.progress, 0), 1) * 100, 1),
           'frozen', coalesce(s.frozen, false),
           'target_pax', round(coalesce(s.target_pax, t.pax)),
           'target_cargo_kg', round(coalesce(s.target_cargo_kg, t.cargo_kg)),
           'my_today_pct', round(coalesce((
               SELECT sum(x.credit) FROM airport_dev_facts x
                WHERE x.icao = a.icao AND x.owner_id = uid AND x.level = coalesce(s.level, 1) AND NOT x.voided
                  AND x.completed_at >= day0 AND x.completed_at < day0 + interval '1 day'), 0) * 100, 1)
         ) ORDER BY a.icao), '[]'::jsonb)
    INTO rows
    FROM a LEFT JOIN airport_dev_state s ON s.icao = a.icao
    LEFT JOIN LATERAL (SELECT g.pax, g.cargo_kg FROM airport_dev_targets(a.icao, 1) g WHERE s.icao IS NULL) t ON true;

  RETURN jsonb_build_object(
    'enabled',   airport_dev_on('airport_dev_enabled'),
    'max_level', airport_dev_cfg('airport_dev_max_level', 5)::int,
    'cap_pct',   round(airport_dev_cfg('airport_dev_owner_daily_pct', 0.2) * 100, 1),
    'day',       to_char(day0 AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
    'airports',  rows);
END $$;

REVOKE ALL ON FUNCTION public.my_bases_development(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_bases_development(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.my_bases_development(uuid) TO authenticated;

COMMIT;

-- Check after the run (read-only):
--   SELECT proname, prosecdef, provolatile FROM pg_proc WHERE proname = 'my_bases_development';   -- 1 row, t, s
