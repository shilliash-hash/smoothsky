-- 0179 — CR-85: Real-weather ops (METAR at the landing airport vs the simulator's wind on final).
-- Manual, replayable migration (Supabase SQL Editor). Every UPDATE/DELETE has a WHERE clause (pg_safeupdate on PROD).
-- REQUIRES: 0139/0153/0168 (reputation_apply), 0144/0145/0166 (discord_feed_render), 0146 (CR-60 review flags),
--           drizzle 0023 (acars_pilot), 0025 (company_post / act_as), 0041 (airport_distance_nm), 0128 (flight_career_grade).
-- Before running: PROD_readonly_Q1_cr85.sql (anchors must be found exactly once).
--
-- What it does (one fact per flight, never recalculated):
--   1. The Worker (src/lib/weather-ops.server.ts), on every PIREP, asks acars_weather_target(key) where the aircraft stands,
--      fetches the METAR reports of the nearest reporting station (aviationweather.gov, edge-cached per airport, 10 min) and
--      stages them with the client's approach samples through weather_ops_stage (service_role only: players cannot write
--      METAR). Then it calls acars_pirep as before. acars_pirep and settle_flight are NOT changed.
--   2. AFTER UPDATE trigger on flights (EN_ROUTE -> COMPLETED, ACARS): weather_ops_finalize picks the METAR valid at touchdown,
--      derives the conditions (crosswind vs the final approach track, gusts, IMC, winter precipitation, thunderstorm) and a
--      level 0..3, compares the simulator wind on short final with the METAR (speed ±weather_match_wind_kt, direction
--      ±weather_match_dir_deg) and checks the drift: the ground track measured from the positions must show the crab the
--      reported wind implies (anti-cheat: a faked wind without a matching trajectory fails).
--   3. Only MATCH + level >= 1 gives anything:
--        * reputation (CR-55): landing component x (1 + 0.10 x level), capped at 100; a late arrival is not rated
--          (punctuality component skipped, note WEATHER) — anchor patches /*CR85:landing*/ and /*CR85:punct*/ in reputation_apply;
--        * SC bonus WEATHER_OPS_BONUS = least(cap, settled revenue x pct x level), only without CR-60 review flags, not HARD,
--          >= weather_bonus_min_nm, <= weather_bonus_daily_cap per company per 24 h (system-minted, never between players);
--        * Discord: one line on the #flights-logbook card (/*CR85:wxline*/) and a "Crosswind record" post (LANDING_RECORD
--          with payload.record = CROSSWIND, /*CR85:wxrec*/), re-verified at send time like every record.
--      CAVOK, a clear-sky simulator, an old ACARS or a missing METAR lose nothing: the flight is rated exactly as before.
--   4. get_flight_weather_ops(flight) — one PK read for the Flight Debrief chart (owner / pilot only, called when the dialog opens).
-- No cron, no polling, frozen quotes and settled flights untouched (the fact lives in its own table).
-- REPLAY: re-running 0139/0153/0168 (reputation_apply) or 0144/0145/0166 (render) needs 0179 again (markers make 0179 idempotent).
-- Rollback (instant, no code): UPDATE public.economy_config SET value='false' WHERE key='weather_ops_enabled';

BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.reputation_apply(uuid,text)') IS NULL THEN RAISE EXCEPTION '0179 needs reputation_apply (0139/0153)'; END IF;
  IF to_regprocedure('public.discord_feed_render(public.discord_feed_outbox)') IS NULL THEN RAISE EXCEPTION '0179 needs discord_feed_render (0144/0145)'; END IF;
  IF to_regprocedure('public.acars_pilot(text)') IS NULL OR to_regprocedure('public.company_post(uuid,text,text,text,numeric,text,text,text)') IS NULL
     OR to_regprocedure('public.act_as(uuid)') IS NULL OR to_regprocedure('public.flight_career_grade(numeric)') IS NULL THEN
    RAISE EXCEPTION '0179 needs acars_pilot / company_post / act_as / flight_career_grade';
  END IF;
END $$;

-- 1) Rules -------------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config(key, value, description) VALUES
  ('weather_ops_enabled',            'true',  'CR-85: master switch (false = no evaluation, no bonus, nothing changes in reputation)'),
  ('weather_station_max_nm',         '20',    'CR-85: farthest METAR station used for an airport without its own METAR'),
  ('weather_metar_max_age_min',      '75',    'CR-85: oldest METAR (before touchdown) still valid for the landing'),
  ('weather_match_wind_kt',          '10',    'CR-85: simulator wind speed on short final vs METAR (± kt; gusts and the 1.3 x low-level gradient widen the top)'),
  ('weather_match_dir_deg',          '30',    'CR-85: simulator wind direction vs METAR (± deg)'),
  ('weather_match_dir_min_kt',       '5',     'CR-85: below this speed (or VRB) the direction is not compared'),
  ('weather_drift_tol_kt',           '8',     'CR-85: crab check: measured cross-track drift vs the reported crosswind (median, ± kt)'),
  ('weather_xwind_kt',               '15',    'CR-85: crosswind component (METAR vs final track) for the CROSSWIND condition (+1); 25 kt = +2'),
  ('weather_gust_kt',                '25',    'CR-85: gusts at or above (or a 15 kt spread) = GUSTS condition (+1)'),
  ('weather_rep_landing_per_level',  '0.10',  'CR-85: landing component multiplier per weather level (MATCH only)'),
  ('weather_bonus_pct_per_level',    '0.03',  'CR-85: SC bonus = settled revenue x this x level (MATCH only)'),
  ('weather_bonus_cap_sc',           '3000',  'CR-85: SC bonus cap per flight'),
  ('weather_bonus_daily_cap',        '3',     'CR-85: bonuses per company per rolling 24 h'),
  ('weather_bonus_min_nm',           '20',    'CR-85: no bonus below this route distance'),
  ('weather_record_min_xwind_kt',    '15',    'CR-85: Discord crosswind record only from this crosswind up')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.cr85_cfg(p_key text, p_default numeric) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT CASE WHEN (e.value #>> '{}') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (e.value #>> '{}')::numeric END
                     FROM economy_config e WHERE e.key = p_key), p_default) $$;
CREATE OR REPLACE FUNCTION public.cr85_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT (e.value #>> '{}') = 'true' FROM economy_config e WHERE e.key = 'weather_ops_enabled'), false) $$;
REVOKE ALL ON FUNCTION public.cr85_cfg(text, numeric), public.cr85_on() FROM PUBLIC, anon, authenticated;

-- 2) Ledger type WEATHER_OPS_BONUS (rebuilt from the LIVE constraint, 0133 pattern) ----------------------------------------
DO $$
DECLARE d text; types text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'company_ledger_entry_type_check' AND conrelid = 'public.company_ledger'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'CR-85: company_ledger_entry_type_check missing'; END IF;
  IF position('WEATHER_OPS_BONUS' IN d) > 0 THEN RETURN; END IF;
  SELECT array_agg(DISTINCT t) INTO types FROM (
    SELECT m[1] AS t FROM regexp_matches(d, '''([A-Z0-9_]+)''', 'g') m
    UNION
    SELECT trim(x) AS t FROM regexp_matches(d, '\{([A-Z0-9_,]+)\}', 'g') b, regexp_split_to_table(b[1], ',') x
  ) s WHERE t <> '';
  IF coalesce(array_length(types, 1), 0) < 5 THEN RAISE EXCEPTION 'CR-85: could not parse the live ledger constraint: %', d; END IF;
  types := types || ARRAY['WEATHER_OPS_BONUS'];
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))', types);
END $$;

-- 3) The fact table (server-only: RLS on, no policies, read through get_flight_weather_ops) ---------------------------------
CREATE TABLE IF NOT EXISTS public.flight_weather_ops (
  flight_id     uuid PRIMARY KEY REFERENCES public.flights(id) ON DELETE CASCADE,
  company_id    uuid NOT NULL,
  state         text NOT NULL DEFAULT 'STAGED' CHECK (state IN ('STAGED','FINAL')),
  airport_icao  text NOT NULL,
  metars        jsonb,                 -- STAGED: up to 8 normalized reports of one station (Worker); FINAL: NULL
  sim           jsonb,                 -- client evidence {v, sim, touchdown_at, samples:[[dt,lat,lon,agl,gs,hdg,wdir,wspd,vis]]}
  metar         jsonb,                 -- FINAL: the report valid at touchdown (normalized + raw)
  station_icao  text,
  station_nm    numeric(5,1),
  touchdown_at  timestamptz,
  final_track   smallint,
  xwind_kt      smallint,
  headwind_kt   smallint,
  sim_wdir      smallint,
  sim_wspd      smallint,
  sim_vis_m     integer,
  drift_err_kt  numeric(5,1),
  conditions    text[] NOT NULL DEFAULT '{}',
  level         smallint NOT NULL DEFAULT 0,
  match         text CHECK (match IN ('MATCH','MISMATCH','DRIFT_MISMATCH','NO_TRACK','NO_SIM_DATA','NO_METAR','OFF')),
  landing_grade text,
  rep_mult      numeric(4,2) NOT NULL DEFAULT 1,
  punct_exempt  boolean NOT NULL DEFAULT false,
  bonus_sc      numeric NOT NULL DEFAULT 0,
  bonus_note    text,
  is_record     boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  evaluated_at  timestamptz
);
CREATE INDEX IF NOT EXISTS flight_weather_ops_staged ON public.flight_weather_ops (created_at) WHERE state = 'STAGED';
CREATE INDEX IF NOT EXISTS flight_weather_ops_bonus ON public.flight_weather_ops (company_id, evaluated_at DESC) WHERE bonus_sc > 0;
CREATE INDEX IF NOT EXISTS flight_weather_ops_xwind ON public.flight_weather_ops (xwind_kt DESC)
  WHERE state = 'FINAL' AND match = 'MATCH' AND landing_grade IN ('BUTTER','SMOOTH','NORMAL');
ALTER TABLE public.flight_weather_ops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.flight_weather_ops FROM PUBLIC, anon, authenticated;

-- A FINAL fact never changes (deletion only by cascade with the flight)
CREATE OR REPLACE FUNCTION public.cr85_final_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF OLD.state = 'FINAL' THEN RAISE EXCEPTION 'flight_weather_ops: a FINAL fact is immutable'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cr85_final_immutable ON public.flight_weather_ops;
CREATE TRIGGER cr85_final_immutable BEFORE UPDATE ON public.flight_weather_ops FOR EACH ROW EXECUTE FUNCTION public.cr85_final_immutable();

-- 4) Small pure helpers ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cr85_num(p jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN jsonb_typeof(p) = 'number' AND (p #>> '{}') NOT IN ('NaN','Infinity','-Infinity') THEN (p #>> '{}')::numeric END $$;

-- signed smallest difference a - b in degrees (-180, 180]
CREATE OR REPLACE FUNCTION public.cr85_angdiff(a numeric, b numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN a IS NULL OR b IS NULL THEN NULL ELSE
    (((a - b + 180)::numeric % 360 + 360) % 360) - 180 END $$;

-- initial great-circle bearing (deg true) from point 1 to point 2
CREATE OR REPLACE FUNCTION public.cr85_bearing(lat1 double precision, lon1 double precision, lat2 double precision, lon2 double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN lat1 = lat2 AND lon1 = lon2 THEN NULL ELSE
    (degrees(atan2(sin(radians(lon2 - lon1)) * cos(radians(lat2)),
                   cos(radians(lat1)) * sin(radians(lat2)) - sin(radians(lat1)) * cos(radians(lat2)) * cos(radians(lon2 - lon1)))) + 360)::numeric % 360 END $$;

-- flight category from the (Worker-normalized, trusted) METAR fields
CREATE OR REPLACE FUNCTION public.cr85_flight_cat(p_vis_m numeric, p_ceil_ft numeric) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN coalesce(p_ceil_ft, 99999) < 500  OR coalesce(p_vis_m, 99999) < 1600 THEN 'LIFR'
    WHEN coalesce(p_ceil_ft, 99999) < 1000 OR coalesce(p_vis_m, 99999) < 4800 THEN 'IFR'
    WHEN coalesce(p_ceil_ft, 99999) <= 3000 OR coalesce(p_vis_m, 99999) <= 8000 THEN 'MVFR'
    ELSE 'VFR' END $$;
REVOKE ALL ON FUNCTION public.cr85_num(jsonb), public.cr85_angdiff(numeric, numeric),
  public.cr85_bearing(double precision, double precision, double precision, double precision), public.cr85_flight_cat(numeric, numeric)
  FROM PUBLIC, anon, authenticated;

-- 5) Worker step 1: where does the aircraft stand? (key-checked, read-only apart from acars_last_seen) ----------------------
--    Same airport choice as acars_pirep: the destination when within 3 NM of the live position, else the nearest airport <= 3 NM.
CREATE OR REPLACE FUNCTION public.acars_weather_target(p_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := acars_pilot(p_key); f flights; live jsonb; la double precision; lo double precision; b airports; st text;
BEGIN
  IF NOT cr85_on() THEN RETURN NULL; END IF;
  SELECT x.* INTO f FROM flights x JOIN companies c ON c.id = x.company_id
   WHERE (c.user_id = uid OR x.pilot_id = uid) AND x.status = 'EN_ROUTE' AND x.execution_source = 'ACARS_AGENT'
   ORDER BY x.departed_at DESC NULLS LAST LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  live := f.telemetry->'live';
  la := cr85_num(live->'lat'); lo := cr85_num(live->'lon');
  IF la IS NULL OR lo IS NULL OR abs(la) > 90 OR abs(lo) > 180 THEN RETURN NULL; END IF;
  SELECT * INTO b FROM airports WHERE icao = f.destination_icao AND airport_distance_nm(la, lo, airports.lat, airports.lon) <= 3;
  IF NOT FOUND THEN
    SELECT * INTO b FROM airports WHERE airports.lat BETWEEN la - 0.06 AND la + 0.06
       AND airport_distance_nm(la, lo, airports.lat, airports.lon) <= 3
     ORDER BY airport_distance_nm(la, lo, airports.lat, airports.lon), icao LIMIT 1;
  END IF;
  IF b.icao IS NULL OR b.lat IS NULL THEN RETURN NULL; END IF;
  SELECT w.state INTO st FROM flight_weather_ops w WHERE w.flight_id = f.id;
  RETURN jsonb_build_object('flight_id', f.id, 'icao', b.icao, 'lat', b.lat, 'lon', b.lon,
                            'departed_at', f.departed_at, 'station_max_nm', cr85_cfg('weather_station_max_nm', 20),
                            'state', st);
END $$;
REVOKE ALL ON FUNCTION public.acars_weather_target(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.acars_weather_target(text) TO anon, authenticated;

-- 6) Worker step 2: stage METAR (trusted, fetched by the Worker) + client samples. service_role ONLY. -----------------------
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
REVOKE ALL ON FUNCTION public.weather_ops_stage(uuid, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.weather_ops_stage(uuid, text, jsonb, jsonb) TO service_role;

-- 7) Evaluation at settlement (AFTER UPDATE, same transaction as settle_flight, never blocks it) ------------------------------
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
  prev_x int; rec boolean := false; xt numeric := cr85_cfg('weather_xwind_kt', 15);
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
  ELSIF mdir IS NOT NULL AND sdir IS NOT NULL AND mspd >= cr85_cfg('weather_match_dir_min_kt', 5) AND sspd >= cr85_cfg('weather_match_dir_min_kt', 5)
        AND abs(cr85_angdiff(sdir, mdir)) > cr85_cfg('weather_match_dir_deg', 30) THEN verdict := 'MISMATCH';
  ELSE verdict := 'MATCH';
  END IF;
  -- IMC is credited only when the simulator also showed low visibility (when the client reports it)
  IF verdict = 'MATCH' AND 'IMC' = ANY (conds) AND svis IS NOT NULL AND svis > greatest(coalesce(mvis, 0) * 2, 5000) THEN
    conds := array_remove(conds, 'IMC');
    lvl := least(3, greatest(0, pts - CASE WHEN cat = 'LIFR' THEN 2 ELSE 1 END));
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
    bonus_sc = bonus, bonus_note = bnote, is_record = rec, evaluated_at = now()
  WHERE flight_id = p_flight;
  RETURN jsonb_build_object('match', verdict, 'level', lvl, 'conditions', to_jsonb(conds), 'bonus', bonus, 'xwind', xw);
END $$;
REVOKE ALL ON FUNCTION public.weather_ops_finalize(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.cr85_flight_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  BEGIN
    PERFORM public.weather_ops_finalize(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'weather_ops_finalize(%) failed: %', NEW.id, SQLERRM;   -- never blocks settlement
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.cr85_flight_trigger() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS cr85_weather_ops ON public.flights;
CREATE TRIGGER cr85_weather_ops AFTER UPDATE OF status ON public.flights FOR EACH ROW
  WHEN (OLD.status = 'EN_ROUTE' AND NEW.status = 'COMPLETED' AND NEW.execution_source = 'ACARS_AGENT')
  EXECUTE FUNCTION public.cr85_flight_trigger();

-- 8) Reputation hooks (read by reputation_apply at commit, after the trigger above) -------------------------------------------
CREATE OR REPLACE FUNCTION public.weather_ops_landing_mult(p_flight uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT w.rep_mult FROM flight_weather_ops w WHERE w.flight_id = p_flight AND w.state = 'FINAL' AND w.match = 'MATCH'), 1) $$;
CREATE OR REPLACE FUNCTION public.weather_ops_punct_exempt(p_flight uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT w.punct_exempt FROM flight_weather_ops w WHERE w.flight_id = p_flight AND w.state = 'FINAL'), false) $$;
REVOKE ALL ON FUNCTION public.weather_ops_landing_mult(uuid), public.weather_ops_punct_exempt(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION pg_temp.cr85_patch(p_fn text, p_marker text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*CR85:' || p_marker || '*/' IN d) > 0 THEN RAISE NOTICE 'CR85: % already patched', p_marker; RETURN; END IF;
  IF position(p_old IN d) = 0 THEN RAISE EXCEPTION 'CR85: anchor % not found in % (send the PROD definition)', p_marker, p_fn; END IF;
  IF position(p_old IN substr(d, position(p_old IN d) + length(p_old))) > 0 THEN
    RAISE EXCEPTION 'CR85: anchor % is not unique in %', p_marker, p_fn; END IF;
  EXECUTE replace(d, p_old, p_new || '/*CR85:' || p_marker || '*/');
END $$;

-- 8a) landing component x weather multiplier (MATCH only), still capped at 100; the HARD cap stays
SELECT pg_temp.cr85_patch('public.reputation_apply(uuid,text)', 'landing',
  $a$WHEN 'NORMAL' THEN (cfg->>'reputation_landing_normal')::numeric WHEN 'HARD' THEN (cfg->>'reputation_landing_hard')::numeric END;$a$,
  $a$WHEN 'NORMAL' THEN (cfg->>'reputation_landing_normal')::numeric WHEN 'HARD' THEN (cfg->>'reputation_landing_hard')::numeric END;
    IF cl IS NOT NULL THEN cl := least(100, cl * public.weather_ops_landing_mult(f.id)); END IF; $a$);

-- 8b) a late arrival in matched bad weather is not rated (component skipped, no late cap); on time stays 100
SELECT pg_temp.cr85_patch('public.reputation_apply(uuid,text)', 'punct',
  $a$late_cap := actual > zero_at;$a$,
  $a$late_cap := actual > zero_at;
        IF cp < 100 AND public.weather_ops_punct_exempt(f.id) THEN cp := NULL; late_cap := false; note := coalesce(note, 'WEATHER'); END IF; $a$);

-- 9) Discord ----------------------------------------------------------------------------------------------------------------------
-- 9a) one line on the #flights-logbook card (MATCH + level >= 1 only; read-only, never throws)
CREATE OR REPLACE FUNCTION public.discord_feed_weather_line(p_flight uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE w flight_weather_ops; parts text[] := '{}';
BEGIN
  SELECT * INTO w FROM flight_weather_ops WHERE flight_id = p_flight AND state = 'FINAL' AND match = 'MATCH' AND level >= 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF 'CROSSWIND' = ANY (w.conditions) THEN parts := parts || ('crosswind ' || w.xwind_kt || ' kt'); END IF;
  IF 'GUSTS' = ANY (w.conditions) THEN parts := parts || ('gusts ' || coalesce(w.metar->>'wgst', '?') || ' kt'); END IF;
  IF 'IMC' = ANY (w.conditions) THEN parts := parts || 'IMC'::text; END IF;
  IF 'WINTER' = ANY (w.conditions) THEN parts := parts || 'snow / freezing'::text; END IF;
  IF 'TS' = ANY (w.conditions) THEN parts := parts || 'thunderstorm'::text; END IF;
  RETURN '☁ **Real weather** · ' || array_to_string(parts, ' · ') || ' · METAR match';
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'discord_feed_weather_line(%) failed: %', p_flight, SQLERRM;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.discord_feed_weather_line(uuid) FROM PUBLIC, anon, authenticated;

-- 9b) the crosswind record embed (still the best MATCH crosswind on a clean landing, flight still valid)
CREATE OR REPLACE FUNCTION public.discord_feed_wx_record_embed(r public.discord_feed_outbox) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE fid uuid := (r.payload->>'flight_id')::uuid; xw int := (r.payload->>'xw')::int; better int;
BEGIN
  IF NOT public.discord_feed_flight_ok(fid) THEN RETURN NULL; END IF;
  SELECT max(x.xwind_kt) INTO better FROM flight_weather_ops x
   WHERE x.state = 'FINAL' AND x.match = 'MATCH' AND x.landing_grade IN ('BUTTER','SMOOTH','NORMAL') AND x.flight_id <> fid
     AND public.discord_feed_flight_ok(x.flight_id) AND x.xwind_kt >= xw
     AND x.evaluated_at < (SELECT w.evaluated_at FROM flight_weather_ops w WHERE w.flight_id = fid);
  IF better IS NOT NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'title', left('Crosswind record · ' || xw || ' kt', 250),
    'description', concat_ws(E'\n', public.discord_feed_who(r.subject_user, r.company_id),
       public.discord_feed_type_label(r.payload->>'type') || ' · ' || public.discord_escape(r.payload->>'origin', 8) || ' → '
         || public.discord_feed_airport_label(r.payload->>'dest') || ' · ' || (r.payload->>'nm') || ' NM · ' || initcap(lower(coalesce(r.payload->>'grade', ''))),
       CASE WHEN r.payload->>'raw' IS NOT NULL THEN '`' || replace(public.discord_escape(r.payload->>'raw', 160), '`', '''') || '`' END,
       CASE WHEN r.payload->>'prev' IS NOT NULL THEN 'Previous record: ' || (r.payload->>'prev') || ' kt' ELSE 'First crosswind record' END,
       'Simulator wind matched the real METAR.'),
    'color', 3447003);
END $$;
REVOKE ALL ON FUNCTION public.discord_feed_wx_record_embed(public.discord_feed_outbox) FROM PUBLIC, anon, authenticated;

SELECT pg_temp.cr85_patch('public.discord_feed_render(public.discord_feed_outbox)', 'wxrec',
  $a$ELSIF r.kind = 'LANDING_RECORD' THEN$a$,
  $a$ELSIF r.kind = 'LANDING_RECORD' AND r.payload->>'record' = 'CROSSWIND' THEN
    embed := public.discord_feed_wx_record_embed(r);
    IF embed IS NULL THEN drop_reason := 'FLIGHT_INVALID'; RETURN; END IF;
  ELSIF r.kind = 'LANDING_RECORD' THEN$a$);

SELECT pg_temp.cr85_patch('public.discord_feed_render(public.discord_feed_outbox)', 'wxline',
  $a$'Arrived at ' || public.discord_feed_airport_label(fx.dest_icao),$a$,
  $a$'Arrived at ' || public.discord_feed_airport_label(fx.dest_icao),
         public.discord_feed_weather_line(fx.flight_id),$a$);

-- 10) Flight Debrief read (one PK row, owner or pilot of the flight; called only when the dialog opens) --------------------------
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
    'rep_mult', w.rep_mult, 'punct_exempt', w.punct_exempt, 'bonus_sc', w.bonus_sc, 'bonus_note', w.bonus_note, 'is_record', w.is_record,
    -- chart series only: [dt_s, agl_ft, wdir, wspd]
    'samples', coalesce((SELECT jsonb_agg(jsonb_build_array(x->0, x->3, x->6, x->7) ORDER BY (x->>0)::numeric)
                           FROM jsonb_array_elements(coalesce(w.sim->'samples', '[]'::jsonb)) x), '[]'::jsonb),
    'sim', w.sim->>'sim');
END $$;
REVOKE ALL ON FUNCTION public.get_flight_weather_ops(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_flight_weather_ops(uuid) TO authenticated;

COMMIT;

-- Verification (read-only):
-- SELECT proname, (length(prosrc) - length(replace(prosrc, '/*CR85:', ''))) / 7 AS markers FROM pg_proc
--  WHERE pronamespace = 'public'::regnamespace AND proname IN ('reputation_apply','discord_feed_render');   -- 2 and 2
-- SELECT position('WEATHER_OPS_BONUS' IN pg_get_constraintdef(oid)) > 0 FROM pg_constraint WHERE conname = 'company_ledger_entry_type_check';
-- SELECT tgname FROM pg_trigger WHERE tgname = 'cr85_weather_ops';
