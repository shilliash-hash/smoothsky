-- 0214 · CR-120 · Dashboard ACARS printer: what other airlines did at my bases on the previous UTC day
-- Manual, replayable migration (Supabase SQL Editor, whole file). A second run changes nothing. Run it BEFORE the frontend.
-- Requires 0115 (freighter pools), 0117 (CR-32 relay) and 0130 (indexes idx_flights_cr44_dest_done / _orig_done).
-- Adds ONE read-only function, acars_daily_report(uuid). No table, index, trigger, cron or write; nothing existing is replaced.
--
-- Rules (Maciek, 2026-12-27):
--   * Airports = home base + own open FBOs (<= 3). Day = previous UTC day by flights.completed_at (settlement time), so fuel drawn
--     at 23:50 for a landing after midnight appears in the next report.
--   * Other airlines = another owner (companies.user_id). Own private aircraft are neither rival nor own-airline traffic.
--   * Privacy as in 0130: airline name / ICAO code and daily totals only. No flight numbers, routes, aircraft, pilots or money.
--     Private aircraft of other players are one nameless PRIVATE line.
--   * Relay: cargo landed here by another airline. 'handoff' = the leg ended here and waits for the next carrier, 'final' = delivered.
--     Technical stops and destroyed cargo are left out.
--   * Large uplift = one airline took >= 10 % of the airport's pool capacity in the day (each fuel type, belly cargo and freighter pool
--     apart). Read from the frozen estimate, never recalculated. Relay, missions and warehouse goods do not come from the pools;
--     flights continued after a diversion are skipped (their frozen origin and fuel belong to different airports).
--   * At most 5 lines per airport and section; the remaining airlines are one OTHER line in the traffic section.
-- Cost: <= 6 index range scans over one day; JSONB is read only for the flights found.
--
-- Rollback (frontend first): DROP FUNCTION public.acars_daily_report(uuid);
BEGIN;

DO $pre$ BEGIN
  IF to_regclass('public.coop_cargo_sectors') IS NULL THEN RAISE EXCEPTION '0214 needs 0117 (CR-32) first'; END IF;
  IF to_regprocedure('public.freighter_capacity(text)') IS NULL THEN RAISE EXCEPTION '0214 needs 0115 (CR-43) first'; END IF;
  IF to_regclass('public.idx_flights_cr44_dest_done') IS NULL OR to_regclass('public.idx_flights_cr44_orig_done') IS NULL THEN
    RAISE EXCEPTION '0214 needs 0130 (CR-44) first'; END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.acars_daily_report(p_company uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid  uuid := auth.uid();
  day1 timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';   -- end of the reported day (exclusive)
  day0 timestamptz := day1 - interval '24 hours';                                       -- UTC has no DST
  hb   text;
  own  integer;
  res  jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  SELECT c.home_base_icao INTO hb FROM companies c
   WHERE c.id = p_company AND c.user_id = uid AND NOT c.is_personal;
  IF NOT FOUND THEN RAISE EXCEPTION 'Not your company' USING ERRCODE = '42501'; END IF;

  SELECT count(*)::integer INTO own FROM flights f
   WHERE f.company_id = p_company AND f.status = 'COMPLETED' AND f.completed_at >= day0 AND f.completed_at < day1;

  WITH a AS MATERIALIZED (
    SELECT hb AS icao WHERE hb IS NOT NULL
    UNION
    SELECT b.airport_icao FROM company_fobs b WHERE b.company_id = p_company AND b.closed_at IS NULL
  ), mv AS MATERIALIZED (                                   -- one row per movement of another owner's aircraft at my base
    SELECT a.icao, 'ARR' AS role, f.id, f.company_id FROM a JOIN flights f
        ON f.status = 'COMPLETED' AND f.destination_icao = a.icao AND f.completed_at >= day0 AND f.completed_at < day1
    UNION ALL
    SELECT a.icao, 'DEP', f.id, f.company_id FROM a JOIN flights f
        ON f.status = 'COMPLETED' AND f.origin_icao = a.icao AND f.completed_at >= day0 AND f.completed_at < day1
  ), riv AS MATERIALIZED (
    SELECT mv.icao, mv.role, mv.id,
           CASE WHEN c.is_personal THEN 'PRIVATE' ELSE c.id::text END AS k,
           CASE WHEN c.is_personal THEN 'PRIVATE' ELSE c.icao_code::text END AS code,
           CASE WHEN c.is_personal THEN NULL ELSE c.name::text END AS name
      FROM mv JOIN companies c ON c.id = mv.company_id AND c.user_id <> uid
  ), tr AS (
    SELECT r.icao, r.k, r.code, r.name, count(*) FILTER (WHERE r.role = 'ARR')::integer AS arr,
           count(*) FILTER (WHERE r.role = 'DEP')::integer AS dep,
           row_number() OVER (PARTITION BY r.icao ORDER BY count(*) DESC, r.code, r.k) AS n
      FROM riv r GROUP BY r.icao, r.k, r.code, r.name
  ), traffic AS (
    SELECT t.icao, jsonb_agg(jsonb_build_object('code', t.code, 'name', t.name, 'arr', t.arr, 'dep', t.dep) ORDER BY t.n)
                     FILTER (WHERE t.n <= 5) AS lines,
           count(*) FILTER (WHERE t.n > 5)::integer AS more,
           coalesce(sum(t.arr) FILTER (WHERE t.n > 5), 0)::integer AS more_arr,
           coalesce(sum(t.dep) FILTER (WHERE t.n > 5), 0)::integer AS more_dep
      FROM tr t GROUP BY t.icao
  ), rl AS (
    SELECT r.icao, r.k, r.code, CASE WHEN k.final_dest_icao = r.icao THEN 'final' ELSE 'handoff' END AS kind,
           sum(k.cargo_kg)::integer AS kg,
           row_number() OVER (PARTITION BY r.icao ORDER BY sum(k.cargo_kg) DESC, r.code, r.k) AS n
      FROM riv r
      JOIN coop_cargo_sectors s ON s.flight_id = r.id AND s.status = 'SETTLED'
      JOIN coop_cargo_legs l ON l.id = s.leg_id
      JOIN coop_cargo_contracts k ON k.id = s.contract_id
     WHERE r.role = 'ARR' AND s.touchdown_rating IS DISTINCT FROM 'CRITICAL'
       AND (k.final_dest_icao = r.icao OR l.planned_to_icao = r.icao)
     GROUP BY r.icao, r.k, r.code, 4
  ), relay AS (
    SELECT x.icao, jsonb_agg(jsonb_build_object('code', x.code, 'kind', x.kind, 'kg', x.kg) ORDER BY x.n) AS lines
      FROM rl x WHERE x.n <= 5 GROUP BY x.icao
  ), draw AS (
    SELECT r.icao, r.k, r.code, p.pool, sum(p.qty) AS qty
      FROM riv r JOIN flights f ON f.id = r.id
      CROSS JOIN LATERAL (VALUES
        (f.estimate->>'fuel_type', (f.estimate->>'fuel_reserved_gal')::numeric),
        (CASE WHEN f.estimate ? 'mission_id' OR f.estimate ? 'coop_leg_id' THEN NULL
              WHEN f.estimate->>'cargo_pool' = 'WAREHOUSE' THEN CASE WHEN f.estimate->'warehouse'->>'market_pool' = 'FREIGHTER' THEN 'FREIGHTER' ELSE 'CARGO' END
              WHEN f.estimate->>'cargo_pool' = 'FREIGHTER' THEN 'FREIGHTER' ELSE 'CARGO' END,
         CASE WHEN f.estimate->>'cargo_pool' = 'WAREHOUSE' THEN (f.estimate->'warehouse'->>'market_kg')::numeric
              ELSE (f.estimate->>'cargo_kg')::numeric END)) p(pool, qty)
     WHERE r.role = 'DEP' AND p.pool IS NOT NULL AND p.qty > 0
       AND (jsonb_typeof(f.divert_state->'legs') = 'array' AND f.divert_state->'legs' <> '[]'::jsonb) IS NOT TRUE
     GROUP BY r.icao, r.k, r.code, p.pool
  ), cap AS MATERIALIZED (                                  -- one capacity read per airport and pool
    SELECT q.icao, q.pool, CASE q.pool WHEN 'CARGO' THEN cargo_capacity(q.icao) WHEN 'FREIGHTER' THEN freighter_capacity(q.icao)
                                       ELSE airport_fuel_capacity(q.icao, q.pool) END AS capacity
      FROM (SELECT DISTINCT d.icao, d.pool FROM draw d) q
  ), big AS (
    SELECT d.icao, d.code, d.pool, round(d.qty)::integer AS qty,
           row_number() OVER (PARTITION BY d.icao ORDER BY d.qty / cap.capacity DESC, d.code, d.k, d.pool) AS n
      FROM draw d JOIN cap USING (icao, pool)
     WHERE cap.capacity > 0 AND d.qty >= 0.10 * cap.capacity
  ), uplift AS (
    SELECT b.icao, jsonb_agg(jsonb_build_object('code', b.code, 'pool', b.pool, 'qty', b.qty) ORDER BY b.n) AS lines
      FROM big b WHERE b.n <= 5 GROUP BY b.icao
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('icao', a.icao, 'home', a.icao = hb,
           'traffic', coalesce(t.lines, '[]'::jsonb), 'more', coalesce(t.more, 0),
           'more_arr', coalesce(t.more_arr, 0), 'more_dep', coalesce(t.more_dep, 0),
           'relay', coalesce(rel.lines, '[]'::jsonb), 'uplift', coalesce(u.lines, '[]'::jsonb))
           ORDER BY (a.icao = hb) DESC NULLS LAST, a.icao), '[]'::jsonb)
    INTO res
    FROM a LEFT JOIN traffic t ON t.icao = a.icao LEFT JOIN relay rel ON rel.icao = a.icao LEFT JOIN uplift u ON u.icao = a.icao;

  RETURN jsonb_build_object('day', to_char(day0 AT TIME ZONE 'UTC', 'YYYY-MM-DD'), 'own_flights', own, 'airports', res);
END $$;

REVOKE ALL ON FUNCTION public.acars_daily_report(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acars_daily_report(uuid) TO authenticated;

COMMIT;

-- Check (read-only), expected: true, true, false
SELECT to_regprocedure('public.acars_daily_report(uuid)') IS NOT NULL                        AS function_ok,
       has_function_privilege('authenticated', 'public.acars_daily_report(uuid)', 'EXECUTE') AS players_can_read,
       has_function_privilege('anon', 'public.acars_daily_report(uuid)', 'EXECUTE')          AS anon_can_read;
