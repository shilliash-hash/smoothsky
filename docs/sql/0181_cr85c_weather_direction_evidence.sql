-- 0181 — CR-85c: lighter direction check at light wind, METAR variable sector, "not credited" list for conditions without evidence.
-- Manual, replayable migration (Supabase SQL Editor). Requires 0179 + 0180. Every UPDATE/DELETE has a WHERE clause.
-- Trigger (Maciek, 2026-12-19, first test flight ENVA -> ENKB with live METAR through SayIntentions / Strata Wx): METAR 100° 6 kt
-- (variable 070V140), simulator 161° 6 kt = "No match" because the direction was compared from 5 kt up. Direction at 6 kt is noise
-- even with perfectly injected weather (the station is not at your runway), and the day was "easy" (level 0) anyway.
--   1. Direction is compared only when BOTH winds are >= weather_match_dir_min_kt (5 -> 8 kt). Below that: speed + drift check only.
--   2. A variable sector in the METAR (070V140) widens the accepted direction range by weather_dir_sector_pad_deg (20°).
--   3. Closing the hole that (1) would open: conditions that rest on the wind or on precipitation the simulator cannot confirm
--      (CROSSWIND, GUSTS, WINTER = snow / freezing, TS) are credited only when the direction WAS compared (from weather_dir_strict_kt,
--      5 kt, both sides). Otherwise they are listed as "not credited" in the Debrief (flight_weather_ops.unverified) and do not
--      count towards the level. IMC keeps its visibility check. (ACARS 1.6.1 will add the simulator's precipitation / temperature.)
--   4. flight_weather_ops gets dir_checked + unverified (display only); get_flight_weather_ops returns them.
-- Settled flights, frozen quotes and existing FINAL facts are not recalculated (FINAL rows stay immutable; the new columns are NULL there).
-- REPLAY: re-running 0179 restores the old weather_ops_finalize / weather_ops_stage: run 0180 and 0181 again.
-- Rollback: UPDATE public.economy_config SET value='5' WHERE key='weather_match_dir_min_kt';  (the sector and the evidence rule stay)

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.flight_weather_ops') IS NULL OR to_regprocedure('public.weather_ops_punct_tol(uuid)') IS NULL THEN
    RAISE EXCEPTION '0181 needs 0179 and 0180 (CR-85 / CR-85a) first';
  END IF;
END $$;

ALTER TABLE public.flight_weather_ops ADD COLUMN IF NOT EXISTS dir_checked boolean;
ALTER TABLE public.flight_weather_ops ADD COLUMN IF NOT EXISTS unverified text[];

INSERT INTO public.economy_config(key, value, description) VALUES
  ('weather_dir_strict_kt',       '5',  'CR-85c: direction compared from this wind (both sides) when the credited conditions rest on wind / snow / thunderstorm'),
  ('weather_dir_sector_pad_deg',  '20', 'CR-85c: a variable sector in the METAR (070V140) is widened by this many degrees on both sides')
ON CONFLICT (key) DO NOTHING;
-- 5 -> 8 only while still at the 0179 default (a value tuned by hand is kept)
UPDATE public.economy_config SET value = '8'::jsonb,
  description = 'CR-85c: direction is compared only when both winds are at least this strong (kt)'
 WHERE key = 'weather_match_dir_min_kt' AND value = '5'::jsonb;

CREATE OR REPLACE FUNCTION public.weather_ops_stage(p_flight uuid, p_airport text, p_metars jsonb, p_sim jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f flights; m jsonb := '[]'::jsonb; o jsonb; s jsonb := NULL; smp jsonb := '[]'::jsonb; r jsonb; i int; n int;
        v numeric; row_ jsonb; td numeric; obs timestamptz;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'server only' USING ERRCODE = '42501'; END IF;
  IF NOT cr85_on() THEN RETURN 'OFF'; END IF;
  -- housekeeping: staged rows of flights that never settled
  DELETE FROM flight_weather_ops WHERE state = 'STAGED' AND created_at < now() - interval '3 days';
  SELECT * INTO f FROM flights WHERE id = p_flight;
  IF NOT FOUND OR f.status <> 'EN_ROUTE' OR f.execution_source <> 'ACARS_AGENT' THEN RETURN 'NOT_EN_ROUTE'; END IF;
  IF p_airport IS NULL OR p_airport !~ '^[A-Z0-9]{3,4}$' OR NOT EXISTS (SELECT 1 FROM airports WHERE icao = p_airport) THEN RETURN 'BAD_AIRPORT'; END IF;

  -- METAR: keep only well-formed, bounded fields (max 8 reports)
  IF jsonb_typeof(p_metars) = 'array' THEN
    FOR o IN SELECT x FROM jsonb_array_elements(p_metars) x LIMIT 8 LOOP
      BEGIN
        obs := (o->>'obs_at')::timestamptz;
      EXCEPTION WHEN others THEN obs := NULL; END;
      CONTINUE WHEN obs IS NULL OR coalesce(o->>'station', '') !~ '^[A-Z0-9]{3,4}$' OR cr85_num(o->'wspd') IS NULL
                 OR cr85_num(o->'wspd') NOT BETWEEN 0 AND 150;
      m := m || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'station', o->>'station', 'obs_at', obs, 'raw', left(o->>'raw', 300),
        'wdir', CASE WHEN cr85_num(o->'wdir') BETWEEN 0 AND 360 THEN round(cr85_num(o->'wdir')) END,
        'vfrom', CASE WHEN cr85_num(o->'vfrom') BETWEEN 0 AND 360 AND cr85_num(o->'vto') BETWEEN 0 AND 360 THEN round(cr85_num(o->'vfrom')) END,
        'vto', CASE WHEN cr85_num(o->'vfrom') BETWEEN 0 AND 360 AND cr85_num(o->'vto') BETWEEN 0 AND 360 THEN round(cr85_num(o->'vto')) END,
        'wspd', round(cr85_num(o->'wspd')),
        'wgst', CASE WHEN cr85_num(o->'wgst') BETWEEN 0 AND 200 THEN round(cr85_num(o->'wgst')) END,
        'vis_m', CASE WHEN cr85_num(o->'vis_m') BETWEEN 0 AND 99999 THEN round(cr85_num(o->'vis_m')) END,
        'ceil_ft', CASE WHEN cr85_num(o->'ceil_ft') BETWEEN 0 AND 99999 THEN round(cr85_num(o->'ceil_ft')) END,
        'wx', nullif(left(regexp_replace(coalesce(o->>'wx', ''), '[^A-Z+\- ]', '', 'g'), 40), ''),
        'temp_c', CASE WHEN cr85_num(o->'temp_c') BETWEEN -90 AND 60 THEN cr85_num(o->'temp_c') END,
        'nm', CASE WHEN cr85_num(o->'nm') BETWEEN 0 AND 100 THEN round(cr85_num(o->'nm'), 1) END)));
    END LOOP;
  END IF;

  -- Client evidence: up to 60 samples of 9 numbers (null allowed for wind / visibility)
  IF jsonb_typeof(p_sim) = 'object' AND jsonb_typeof(p_sim->'samples') = 'array' THEN
    n := 0;
    FOR r IN SELECT x FROM jsonb_array_elements(p_sim->'samples') x LIMIT 60 LOOP
      CONTINUE WHEN jsonb_typeof(r) <> 'array' OR jsonb_array_length(r) < 6;
      row_ := '[]'::jsonb;
      FOR i IN 0..8 LOOP
        v := cr85_num(r->i);
        IF i < 6 AND v IS NULL THEN row_ := NULL; EXIT; END IF;
        row_ := row_ || jsonb_build_array(CASE
          WHEN v IS NULL THEN NULL
          WHEN i = 0 AND v BETWEEN -1800 AND 60 THEN round(v, 1)
          WHEN i = 1 AND v BETWEEN -90 AND 90 THEN round(v, 6)
          WHEN i = 2 AND v BETWEEN -180 AND 180 THEN round(v, 6)
          WHEN i = 3 AND v BETWEEN -500 AND 20000 THEN round(v)
          WHEN i = 4 AND v BETWEEN 0 AND 700 THEN round(v, 1)
          WHEN i IN (5, 6) AND v BETWEEN 0 AND 360 THEN round(v)
          WHEN i = 7 AND v BETWEEN 0 AND 200 THEN round(v, 1)
          WHEN i = 8 AND v BETWEEN 0 AND 200000 THEN round(v)
        END);
        IF i < 6 AND row_->i = 'null'::jsonb THEN row_ := NULL; EXIT; END IF;
      END LOOP;
      CONTINUE WHEN row_ IS NULL;
      smp := smp || jsonb_build_array(row_); n := n + 1;
    END LOOP;
    td := cr85_num(p_sim->'touchdown_at');
    s := jsonb_build_object('v', 1, 'sim', left(coalesce(p_sim->>'sim', ''), 12),
                            'touchdown_at', CASE WHEN td BETWEEN 1.5e9 AND 4e9 THEN td END, 'samples', smp);
  END IF;

  INSERT INTO flight_weather_ops(flight_id, company_id, state, airport_icao, metars, sim)
  VALUES (f.id, f.company_id, 'STAGED', p_airport, m, s)
  ON CONFLICT (flight_id) DO UPDATE SET airport_icao = EXCLUDED.airport_icao, metars = EXCLUDED.metars,
         sim = coalesce(EXCLUDED.sim, flight_weather_ops.sim), created_at = now()
   WHERE flight_weather_ops.state = 'STAGED';
  RETURN 'STAGED';
END $$;

CREATE OR REPLACE FUNCTION public.weather_ops_finalize(p_flight uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  w flight_weather_ops; f flights; co companies; a airports;
  td timestamptz; mt jsonb; o jsonb; best_at timestamptz; age_min numeric := cr85_cfg('weather_metar_max_age_min', 75);
  live jsonb; la double precision; lo double precision;
  smp jsonb; n int; i int; s0 jsonb; s1 jsonb;
  t_first jsonb; t_last jsonb; track numeric; mdir numeric; mspd numeric; mgst numeric; mvis numeric; mceil numeric; wx text; cat text;
  xw numeric; hw numeric; pts int := 0; conds text[] := '{}'; lvl int;
  sx numeric := 0; sy numeric := 0; sc int := 0; svis numeric; sdir numeric; sspd numeric;
  pairs numeric[] := '{}'; bad_speed int := 0; jumps int := 0; npairs int := 0; dt numeric; dist numeric; trk numeric; gs numeric; hdg numeric;
  wr numeric; drift numeric; derr numeric; top numeric;
  verdict text; grade text; vs numeric; flags int; rev numeric; bonus numeric := 0; bnote text; old_claims text; nday int; k text;
  prev_x int; rec boolean := false; vfrom numeric; vto numeric; sec_w numeric; sec_off numeric; in_sector boolean := false;
  dchk boolean := false; eff_min numeric; v_drop int := 0; unver text[] := '{}'; needs_dir boolean; xt numeric := cr85_cfg('weather_xwind_kt', 15);
BEGIN
  SELECT * INTO w FROM flight_weather_ops WHERE flight_id = p_flight FOR UPDATE;
  IF NOT FOUND OR w.state <> 'STAGED' THEN RETURN NULL; END IF;
  SELECT * INTO f FROM flights WHERE id = p_flight;
  SELECT * INTO co FROM companies WHERE id = f.company_id;
  SELECT * INTO a FROM airports WHERE icao = w.airport_icao;

  IF NOT cr85_on() THEN
    UPDATE flight_weather_ops SET state = 'FINAL', match = 'OFF', metars = NULL, evaluated_at = now() WHERE flight_id = p_flight;
    RETURN jsonb_build_object('match', 'OFF');
  END IF;

  -- the staged airport must be where the aircraft actually stopped (live position at settlement)
  live := f.telemetry->'live'; la := cr85_num(live->'lat'); lo := cr85_num(live->'lon');
  IF a.icao IS NULL OR la IS NULL OR airport_distance_nm(la, lo, a.lat, a.lon) > 3 THEN
    UPDATE flight_weather_ops SET state = 'FINAL', match = 'NO_METAR', metars = NULL, evaluated_at = now() WHERE flight_id = p_flight;
    RETURN jsonb_build_object('match', 'NO_METAR');
  END IF;

  -- touchdown time: client value bounded by departure and now, else the last live report
  td := CASE WHEN cr85_num(w.sim->'touchdown_at') IS NOT NULL THEN to_timestamp(cr85_num(w.sim->'touchdown_at')::double precision) END;
  IF td IS NULL OR td > now() + interval '1 minute' OR (f.departed_at IS NOT NULL AND td < f.departed_at) OR td < now() - interval '3 hours' THEN
    td := coalesce((live->>'received_at')::timestamptz, now());
  END IF;

  -- METAR valid at touchdown: the newest report not later than td + 10 min and not older than td - max age
  FOR o IN SELECT x FROM jsonb_array_elements(coalesce(w.metars, '[]'::jsonb)) x LOOP
    IF (o->>'obs_at')::timestamptz BETWEEN td - make_interval(mins => age_min::int) AND td + interval '10 minutes'
       AND (best_at IS NULL OR (o->>'obs_at')::timestamptz > best_at) THEN
      mt := o; best_at := (o->>'obs_at')::timestamptz;
    END IF;
  END LOOP;
  IF mt IS NULL THEN
    UPDATE flight_weather_ops SET state = 'FINAL', match = 'NO_METAR', metars = NULL, touchdown_at = td, evaluated_at = now() WHERE flight_id = p_flight;
    RETURN jsonb_build_object('match', 'NO_METAR');
  END IF;
  vfrom := cr85_num(mt->'vfrom'); vto := cr85_num(mt->'vto');
  mdir := cr85_num(mt->'wdir'); mspd := cr85_num(mt->'wspd'); mgst := cr85_num(mt->'wgst');
  mvis := cr85_num(mt->'vis_m'); mceil := cr85_num(mt->'ceil_ft'); wx := coalesce(mt->>'wx', '');
  cat := cr85_flight_cat(mvis, mceil);

  -- Final approach track: first -> last airborne sample below 1000 ft AGL in the last 90 s before touchdown
  smp := coalesce(w.sim->'samples', '[]'::jsonb); n := jsonb_array_length(smp);
  SELECT x INTO t_first FROM jsonb_array_elements(smp) x
   WHERE (x->>3)::numeric BETWEEN 15 AND 1000 AND (x->>0)::numeric BETWEEN -90 AND 0 ORDER BY (x->>0)::numeric LIMIT 1;
  SELECT x INTO t_last FROM jsonb_array_elements(smp) x
   WHERE (x->>3)::numeric BETWEEN 15 AND 1000 AND (x->>0)::numeric BETWEEN -90 AND 0 ORDER BY (x->>0)::numeric DESC LIMIT 1;
  IF t_first IS NOT NULL AND t_last IS NOT NULL AND (t_last->>0)::numeric - (t_first->>0)::numeric >= 10 THEN
    track := cr85_bearing((t_first->>1)::double precision, (t_first->>2)::double precision, (t_last->>1)::double precision, (t_last->>2)::double precision);
  END IF;

  -- Conditions (METAR only: trusted)
  IF mdir IS NOT NULL AND track IS NOT NULL THEN
    xw := round(abs(mspd * sin(radians(cr85_angdiff(mdir, track)))));
    hw := round(mspd * cos(radians(cr85_angdiff(mdir, track))));
    IF xw >= 25 THEN pts := pts + 2; conds := conds || 'CROSSWIND'::text;
    ELSIF xw >= xt THEN pts := pts + 1; conds := conds || 'CROSSWIND'::text; END IF;
  END IF;
  IF mgst IS NOT NULL AND (mgst >= cr85_cfg('weather_gust_kt', 25) OR mgst - mspd >= 15) THEN pts := pts + 1; conds := conds || 'GUSTS'::text; END IF;
  IF cat = 'LIFR' THEN pts := pts + 2; conds := conds || 'IMC'::text;
  ELSIF cat = 'IFR' THEN pts := pts + 1; conds := conds || 'IMC'::text; END IF;
  IF wx ~ '(^|[ +\-]|BL|SH|DR)(SN|SG|PL|GS|GR)' OR wx ~ 'FZ(RA|DZ|FG)' THEN pts := pts + 1; conds := conds || 'WINTER'::text; END IF;
  IF wx ~ 'TS' THEN pts := pts + 1; conds := conds || 'TS'::text; END IF;
  lvl := least(3, pts);

  -- Simulator wind on short final: vector mean of airborne samples <= 500 ft AGL with wind (else the 3 lowest airborne ones)
  SELECT sum((x->>7)::numeric * sin(radians((x->>6)::numeric))), sum((x->>7)::numeric * cos(radians((x->>6)::numeric))), count(*),
         avg((x->>8)::numeric)
    INTO sx, sy, sc, svis
    FROM jsonb_array_elements(smp) x
   WHERE jsonb_typeof(x->6) = 'number' AND jsonb_typeof(x->7) = 'number' AND (x->>3)::numeric BETWEEN 15 AND 500 AND (x->>0)::numeric <= 0;
  IF coalesce(sc, 0) = 0 THEN
    SELECT sum((x->>7)::numeric * sin(radians((x->>6)::numeric))), sum((x->>7)::numeric * cos(radians((x->>6)::numeric))), count(*),
           avg((x->>8)::numeric)
      INTO sx, sy, sc, svis
      FROM (SELECT x FROM jsonb_array_elements(smp) x
             WHERE jsonb_typeof(x->6) = 'number' AND jsonb_typeof(x->7) = 'number' AND (x->>3)::numeric >= 15 AND (x->>0)::numeric <= 0
             ORDER BY (x->>3)::numeric LIMIT 3) q;
  END IF;
  IF coalesce(sc, 0) > 0 THEN
    sspd := round(sqrt(sx * sx + sy * sy) / sc, 1);
    sdir := CASE WHEN sspd < 0.5 THEN NULL ELSE round(((degrees(atan2(sx, sy)) + 360)::numeric % 360)) END;
  END IF;

  -- Drift (crab) check on consecutive airborne samples 100..3000 ft AGL, 3..20 s apart
  FOR i IN 1..greatest(n - 1, 0) LOOP
    s0 := smp->(i - 1); s1 := smp->i;
    CONTINUE WHEN (s0->>3)::numeric NOT BETWEEN 100 AND 3000 OR (s1->>3)::numeric NOT BETWEEN 100 AND 3000
               OR jsonb_typeof(s0->6) <> 'number' OR jsonb_typeof(s0->7) <> 'number';
    dt := (s1->>0)::numeric - (s0->>0)::numeric;
    CONTINUE WHEN dt NOT BETWEEN 3 AND 20;
    dist := airport_distance_nm((s0->>1)::double precision, (s0->>2)::double precision, (s1->>1)::double precision, (s1->>2)::double precision);
    trk := cr85_bearing((s0->>1)::double precision, (s0->>2)::double precision, (s1->>1)::double precision, (s1->>2)::double precision);
    gs := ((s0->>4)::numeric + (s1->>4)::numeric) / 2;
    CONTINUE WHEN trk IS NULL OR gs < 40;
    npairs := npairs + 1;
    IF abs(dist / dt * 3600 - gs) > greatest(25, gs * 0.3) THEN bad_speed := bad_speed + 1; END IF;
    IF dist / dt * 3600 > gs * 2 + 60 THEN jumps := jumps + 1; END IF;                 -- position jump (slew / teleport)
    hdg := (s0->>5)::numeric + cr85_angdiff((s1->>5)::numeric, (s0->>5)::numeric) / 2;
    wr := -(s0->>7)::numeric * sin(radians(cr85_angdiff((s0->>6)::numeric, hdg)));   -- wind component to the right of the nose
    drift := gs * sin(radians(cr85_angdiff(trk, hdg)));                               -- measured cross-track drift
    pairs := pairs || abs(drift - wr);
  END LOOP;
  IF npairs > 0 THEN
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY v) INTO derr FROM unnest(pairs) v;
  END IF;

  -- Verdict
  top := greatest(coalesce(mgst, mspd), mspd * 1.3) + cr85_cfg('weather_match_wind_kt', 10);
  IF sc IS NULL OR sc = 0 OR n = 0 THEN verdict := 'NO_SIM_DATA';
  ELSIF npairs < 3 OR t_last IS NULL
        OR airport_distance_nm((t_last->>1)::double precision, (t_last->>2)::double precision, a.lat, a.lon) > 5 THEN verdict := 'NO_TRACK';
  ELSIF jumps > 0 OR bad_speed > npairs * 0.2 OR derr > cr85_cfg('weather_drift_tol_kt', 8) THEN verdict := 'DRIFT_MISMATCH';
  ELSIF sspd < mspd - cr85_cfg('weather_match_wind_kt', 10) OR sspd > top THEN verdict := 'MISMATCH';
  ELSE verdict := 'MATCH';
  END IF;

  -- Direction (CR-85c): compared only when the wind is strong enough to have a direction worth comparing (default 8 kt on
  -- both sides; 5 kt when the credited conditions rest on the wind: crosswind, gusts, snow, thunderstorm). A variable sector
  -- reported in the METAR (e.g. 070V140) widens the accepted range by weather_dir_sector_pad_deg.
  needs_dir := conds && ARRAY['CROSSWIND','GUSTS','WINTER','TS']::text[];
  eff_min := CASE WHEN needs_dir THEN cr85_cfg('weather_dir_strict_kt', 5) ELSE cr85_cfg('weather_match_dir_min_kt', 8) END;
  IF verdict = 'MATCH' AND mdir IS NOT NULL AND sdir IS NOT NULL AND mspd >= eff_min AND sspd >= eff_min THEN
    dchk := true;
    IF vfrom IS NOT NULL AND vto IS NOT NULL THEN
      sec_w := ((vto - vfrom + 360)::numeric % 360) + 2 * cr85_cfg('weather_dir_sector_pad_deg', 20);
      sec_off := ((sdir - vfrom + cr85_cfg('weather_dir_sector_pad_deg', 20) + 720)::numeric % 360);
      in_sector := sec_w >= 360 OR sec_off <= sec_w;
    END IF;
    IF abs(cr85_angdiff(sdir, mdir)) > cr85_cfg('weather_match_dir_deg', 30) AND NOT in_sector THEN verdict := 'MISMATCH'; END IF;
  END IF;

  IF verdict = 'MATCH' THEN
    -- IMC is credited only when the simulator also showed low visibility (when the client reports it)
    IF 'IMC' = ANY (conds) AND svis IS NOT NULL AND svis > greatest(coalesce(mvis, 0) * 2, 5000) THEN
      conds := array_remove(conds, 'IMC'); unver := unver || 'IMC'::text;
      v_drop := v_drop + CASE WHEN cat = 'LIFR' THEN 2 ELSE 1 END;
    END IF;
    -- Wind-based and precipitation conditions need a compared wind direction; without it they are listed as "not credited"
    IF needs_dir AND NOT dchk THEN
      IF 'CROSSWIND' = ANY (conds) THEN v_drop := v_drop + CASE WHEN xw >= 25 THEN 2 ELSE 1 END; END IF;
      IF 'GUSTS' = ANY (conds) THEN v_drop := v_drop + 1; END IF;
      IF 'WINTER' = ANY (conds) THEN v_drop := v_drop + 1; END IF;
      IF 'TS' = ANY (conds) THEN v_drop := v_drop + 1; END IF;
      unver := unver || ARRAY(SELECT c FROM unnest(conds) c WHERE c IN ('CROSSWIND','GUSTS','WINTER','TS'));
      conds := ARRAY(SELECT c FROM unnest(conds) c WHERE c NOT IN ('CROSSWIND','GUSTS','WINTER','TS'));
    END IF;
    lvl := least(3, greatest(0, pts - v_drop));
  END IF;

  -- Landing grade (same rule as reputation / career facts)
  vs := round(abs(coalesce(cr85_num(f.settlement->'landing_rate_fpm'), cr85_num(f.telemetry->'pirep'->'landing_rate_fpm'))));
  IF vs BETWEEN 5 AND 5000 THEN grade := flight_career_grade(vs); END IF;

  -- SC bonus (MATCH + level >= 1 only)
  IF verdict = 'MATCH' AND lvl >= 1 THEN
    flags := CASE WHEN jsonb_typeof(f.telemetry->'review_flags') = 'array' THEN jsonb_array_length(f.telemetry->'review_flags') ELSE 0 END;
    rev := cr85_num(f.settlement->'revenue');
    SELECT count(*) INTO nday FROM flight_weather_ops x
     WHERE x.company_id = f.company_id AND x.bonus_sc > 0 AND x.evaluated_at > now() - interval '24 hours';
    bnote := CASE
      WHEN flags > 0 THEN 'REVIEW_FLAGS'
      WHEN grade IS NULL OR grade = 'HARD' THEN 'HARD_LANDING'
      WHEN coalesce(f.distance_nm, 0) < cr85_cfg('weather_bonus_min_nm', 20) THEN 'SHORT'
      WHEN nday >= cr85_cfg('weather_bonus_daily_cap', 3) THEN 'DAILY_CAP'
      WHEN coalesce(rev, 0) <= 0 THEN 'NO_REVENUE' END;
    IF bnote IS NULL THEN
      bonus := round(least(cr85_cfg('weather_bonus_cap_sc', 3000), rev * cr85_cfg('weather_bonus_pct_per_level', 0.03) * lvl));
      IF bonus > 0 THEN
        k := 'wx:' || f.id;
        IF NOT EXISTS (SELECT 1 FROM company_ledger WHERE idempotency_key = k) THEN
          old_claims := act_as(co.user_id);
          PERFORM company_post(co.id, 'WEATHER_OPS_BONUS', 'COMPANY_CASH', 'WEATHER_OPS_REVENUE', bonus,
            'Real-weather ops · ' || coalesce(f.flight_number, '') || ' · ' || w.airport_icao || ' · ' || array_to_string(conds, ', '),
            f.id::text, k);
          PERFORM set_config('request.jwt.claims', coalesce(nullif(old_claims, ''), '{}'), true);
        END IF;
      END IF;
    END IF;
  END IF;

  -- Crosswind record candidate (Discord re-verifies at send time)
  IF verdict = 'MATCH' AND 'CROSSWIND' = ANY (conds) AND xw >= cr85_cfg('weather_record_min_xwind_kt', 15) AND grade IN ('BUTTER','SMOOTH','NORMAL') THEN
    SELECT max(x.xwind_kt) INTO prev_x FROM flight_weather_ops x
     WHERE x.state = 'FINAL' AND x.match = 'MATCH' AND x.landing_grade IN ('BUTTER','SMOOTH','NORMAL') AND x.flight_id <> f.id;
    IF prev_x IS NULL OR xw > prev_x THEN
      rec := true;
      IF to_regprocedure('public.discord_feed_enqueue(text,text,uuid,uuid,uuid,jsonb,numeric)') IS NOT NULL THEN
        PERFORM discord_feed_enqueue('LANDING_RECORD', 'wxrec:' || f.id, f.company_id, coalesce(f.operator_id, f.pilot_id, co.user_id), f.id,
          jsonb_build_object('record', 'CROSSWIND', 'flight_id', f.id, 'xw', xw, 'prev', prev_x, 'wdir', mdir, 'wspd', mspd, 'wgst', mgst,
                             'track', round(track), 'type', (SELECT aircraft_type_id FROM fleet_aircraft WHERE id = f.aircraft_id),
                             'origin', f.origin_icao, 'dest', w.airport_icao, 'nm', round(coalesce(f.distance_nm, 0)), 'grade', grade,
                             'raw', mt->>'raw'),
          coalesce((discord_feed_cfg('flight_delay_min'))::text::numeric, 30));
      END IF;
    END IF;
  END IF;

  UPDATE flight_weather_ops SET
    state = 'FINAL', metars = NULL, metar = mt, station_icao = mt->>'station', station_nm = cr85_num(mt->'nm'), touchdown_at = td,
    final_track = round(track), xwind_kt = xw, headwind_kt = hw, sim_wdir = sdir, sim_wspd = round(sspd),
    sim_vis_m = round(svis), drift_err_kt = round(derr, 1), conditions = conds, level = lvl, match = verdict, landing_grade = grade,
    rep_mult = CASE WHEN verdict = 'MATCH' AND lvl >= 1 THEN 1 + lvl * cr85_cfg('weather_rep_landing_per_level', 0.10) ELSE 1 END,
    punct_exempt = (verdict = 'MATCH' AND lvl >= 1),
    bonus_sc = bonus, bonus_note = bnote, is_record = rec, dir_checked = dchk, unverified = unver, evaluated_at = now()
  WHERE flight_id = p_flight;
  RETURN jsonb_build_object('match', verdict, 'level', lvl, 'conditions', to_jsonb(conds), 'bonus', bonus, 'xwind', xw);
END $$;
REVOKE ALL ON FUNCTION public.weather_ops_finalize(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.weather_ops_stage(uuid, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.weather_ops_stage(uuid, text, jsonb, jsonb) TO service_role;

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
    'dir_checked', w.dir_checked, 'unverified', to_jsonb(coalesce(w.unverified, '{}'::text[])), 'rep_mult', w.rep_mult, 'punct_exempt', w.punct_exempt, 'punct_tol', public.weather_ops_punct_tol(p_flight), 'bonus_sc', w.bonus_sc, 'bonus_note', w.bonus_note, 'is_record', w.is_record,
    -- chart series only: [dt_s, agl_ft, wdir, wspd]
    'samples', coalesce((SELECT jsonb_agg(jsonb_build_array(x->0, x->3, x->6, x->7) ORDER BY (x->>0)::numeric)
                           FROM jsonb_array_elements(coalesce(w.sim->'samples', '[]'::jsonb)) x), '[]'::jsonb),
    'sim', w.sim->>'sim');
END $$;
COMMIT;

-- Verification (read-only):
-- SELECT position('vfrom' IN prosrc) > 0 AS stage_ok FROM pg_proc WHERE proname = 'weather_ops_stage';                -- true
-- SELECT position('dchk' IN prosrc) > 0 AS finalize_ok FROM pg_proc WHERE proname = 'weather_ops_finalize';           -- true
-- SELECT key, value FROM economy_config WHERE key LIKE 'weather\_%dir%' ORDER BY key;                                  -- dir_min 8, sector_pad 20, strict 5
