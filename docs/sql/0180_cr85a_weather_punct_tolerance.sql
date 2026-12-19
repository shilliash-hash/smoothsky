-- 0180 — CR-85a: delay tolerance for every METAR-matched flight (real weather = real headwinds), no new anti-tailwind rule.
-- Manual, replayable migration (Supabase SQL Editor). Requires 0179. Every UPDATE/DELETE has a WHERE clause.
-- Decision (Maciek, 2026-12-19): flying with real weather can mean a delay (stronger real wind aloft than the destination METAR shows).
--   * MATCH at level 1-3: unchanged from 0179 (a late arrival is not rated at all).
--   * MATCH at level 0 (calm / easy destination weather) now gets a punctuality tolerance: the scheduled block
--     (est x block_factor + taxi) is stretched by weather_punct_tol_pct (+15 %), which moves the on-time window AND the
--     zero point of the punctuality curve. Only when the METAR itself shows real wind (weather_punct_tol_min_wind_kt, 8 kt,
--     gusts count) AND the simulator wind on final was at least half of the METAR wind: a calm default sim sitting inside the
--     ±10 kt match window of a light METAR proves nothing about the weather en route.
--   * No change to arrivals ahead of time: reputation_apply already ignores them (EARLY below 75 % of the estimate, otherwise
--     punctuality is capped at 100 = the same as on time) and acars_pirep rejects average ground speed above 1.5 x cruise.
--     Fuel is untouched on purpose: a tailwind pays itself back in fuel, a headwind costs fuel.
-- Frozen quotes, settled flights and existing reputation events are never recalculated (the tolerance is read only when
-- reputation_apply runs for a flight, once, at settlement).
-- REPLAY: after re-running 0139 / 0153 / 0168 (reputation_apply) run 0179 and then 0180 again (the marker makes 0180 idempotent).
-- Rollback (instant): UPDATE public.economy_config SET value='0' WHERE key='weather_punct_tol_pct';

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.flight_weather_ops') IS NULL OR to_regprocedure('public.weather_ops_punct_exempt(uuid)') IS NULL THEN
    RAISE EXCEPTION '0180 needs 0179 (CR-85) first';
  END IF;
END $$;

INSERT INTO public.economy_config(key, value, description) VALUES
  ('weather_punct_tol_pct',          '0.15', 'CR-85a: scheduled block stretched by this share for a METAR MATCH at level 0 (0 = off)'),
  ('weather_punct_tol_min_wind_kt',  '8',    'CR-85a: the METAR must show at least this wind (or gust) for the tolerance')
ON CONFLICT (key) DO NOTHING;

-- Block multiplier for punctuality (1 = no tolerance). Level >= 1 is already fully exempt in 0179.
CREATE OR REPLACE FUNCTION public.weather_ops_punct_tol(p_flight uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((
    SELECT 1 + greatest(0, least(0.5, public.cr85_cfg('weather_punct_tol_pct', 0.15)))
      FROM flight_weather_ops w
     WHERE w.flight_id = p_flight AND w.state = 'FINAL' AND w.match = 'MATCH' AND w.level = 0
       AND greatest(coalesce(public.cr85_num(w.metar->'wspd'), 0), coalesce(public.cr85_num(w.metar->'wgst'), 0))
           >= public.cr85_cfg('weather_punct_tol_min_wind_kt', 8)
       AND coalesce(w.sim_wspd, 0) >= 0.5 * coalesce(public.cr85_num(w.metar->'wspd'), 0)      -- the simulator really blew
  ), 1) $$;
REVOKE ALL ON FUNCTION public.weather_ops_punct_tol(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION pg_temp.cr85a_patch(p_fn text, p_marker text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*CR85a:' || p_marker || '*/' IN d) > 0 THEN RAISE NOTICE 'CR85a: % already patched', p_marker; RETURN; END IF;
  IF position(p_old IN d) = 0 THEN RAISE EXCEPTION 'CR85a: anchor % not found in % (send the PROD definition)', p_marker, p_fn; END IF;
  IF position(p_old IN substr(d, position(p_old IN d) + length(p_old))) > 0 THEN
    RAISE EXCEPTION 'CR85a: anchor % is not unique in %', p_marker, p_fn; END IF;
  EXECUTE replace(d, p_old, p_new || '/*CR85a:' || p_marker || '*/');
END $$;

-- the scheduled block is stretched BEFORE allowed / zero_at are derived from it
SELECT pg_temp.cr85a_patch('public.reputation_apply(uuid,text)', 'tol',
  $a$sched := est * (cfg->>'reputation_punct_block_factor')::numeric + (cfg->>'reputation_punct_taxi_min')::numeric;$a$,
  $a$sched := est * (cfg->>'reputation_punct_block_factor')::numeric + (cfg->>'reputation_punct_taxi_min')::numeric;
        sched := sched * public.weather_ops_punct_tol(f.id);$a$);

-- Debrief read: + punct_tol (same function as 0179 plus one field)
CREATE OR REPLACE FUNCTION public.get_flight_weather_ops(p_flight uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE w flight_weather_ops; uid uuid := auth.uid();
BEGIN
  IF uid IS NULL THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM flights f JOIN companies c ON c.id = f.company_id
                  WHERE f.id = p_flight AND (c.user_id = uid OR f.pilot_id = uid OR f.operator_id = uid)) THEN RETURN NULL; END IF;
  SELECT * INTO w FROM flight_weather_ops WHERE flight_id = p_flight AND state = 'FINAL';
  IF NOT FOUND OR w.match = 'OFF' THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'match', w.match, 'level', w.level, 'conditions', to_jsonb(w.conditions),
    'airport', w.airport_icao, 'station', w.station_icao, 'station_nm', w.station_nm,
    'metar', CASE WHEN w.metar IS NULL THEN NULL ELSE w.metar - 'nm' END,
    'flight_cat', CASE WHEN w.metar IS NULL THEN NULL ELSE public.cr85_flight_cat(cr85_num(w.metar->'vis_m'), cr85_num(w.metar->'ceil_ft')) END,
    'touchdown_at', w.touchdown_at, 'final_track', w.final_track, 'xwind_kt', w.xwind_kt, 'headwind_kt', w.headwind_kt,
    'sim_wdir', w.sim_wdir, 'sim_wspd', w.sim_wspd, 'sim_vis_m', w.sim_vis_m, 'drift_err_kt', w.drift_err_kt,
    'rep_mult', w.rep_mult, 'punct_exempt', w.punct_exempt, 'punct_tol', public.weather_ops_punct_tol(p_flight), 'bonus_sc', w.bonus_sc, 'bonus_note', w.bonus_note, 'is_record', w.is_record,
    -- chart series only: [dt_s, agl_ft, wdir, wspd]
    'samples', coalesce((SELECT jsonb_agg(jsonb_build_array(x->0, x->3, x->6, x->7) ORDER BY (x->>0)::numeric)
                           FROM jsonb_array_elements(coalesce(w.sim->'samples', '[]'::jsonb)) x), '[]'::jsonb),
    'sim', w.sim->>'sim');
END $$;
REVOKE ALL ON FUNCTION public.get_flight_weather_ops(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_flight_weather_ops(uuid) TO authenticated;

COMMIT;

-- Verification (read-only):
-- SELECT (length(prosrc) - length(replace(prosrc, '/*CR85a:', ''))) / 8 AS tol_markers FROM pg_proc WHERE proname = 'reputation_apply';   -- 1
