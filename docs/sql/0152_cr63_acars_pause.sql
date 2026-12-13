-- 0152 CR-63: ACARS pause / TOD hold - server side (ACARS 1.3.3+ sends "paused": true while the simulator is paused)
-- Manual migration - run in the Supabase SQL editor. Repeatable (CREATE OR REPLACE, ON CONFLICT DO NOTHING).
-- Base: public.acars_position from supabase/migrations/20261204223000_acars_position_review_flags.sql (nothing newer redefines it).
--
-- What changes (acars_position only):
--   * `paused: true` reports (heartbeat every 60 s) keep the flight alive without the 20 min resume window and without the
--     CR-51 3 h sweep. Time between two consecutive paused reports is counted in telemetry.pause_used_sec
--     (ordinary pause, budget acars_pause_budget_min = 90) or telemetry.tod_hold_used_sec (`pause_kind: "TOD"`, only for
--     routes of at least acars_tod_min_block_hours at cruise speed, budget acars_tod_hold_max_hours = 12).
--     A paused report beyond the budget (+ acars_pause_slack_sec) is rejected with P0409; the flight then has the normal
--     20 min from the last accepted report to resume - nothing is cancelled here.
--   * Speed windows (TIME_ACCELERATION) are restarted around a pause, so a pause cannot create a false speed violation.
--   * Soft flag PAUSE_POSITION_JUMP: aircraft moved >1 nm between two paused reports, or farther than a heartbeat of cruise
--     flight after resuming.
--   * Fuel after a pause: up to acars_pause_fuel_tolerance_gal (12) in total per flight (some aircraft only take +10 gal),
--     more raises ILLEGAL_REFUEL_IN_FLIGHT with context PAUSE. Previously a refuel after a 60 s heartbeat gap was not checked.
--   * Response additionally contains pause_used_sec and pause_budget_sec.
-- Not touched: frozen quotes, settled flights, PIREP (hours stay net on the client; wall-clock punctuality unchanged - CR-55).
-- Rollback: re-run supabase/migrations/20261204223000_acars_position_review_flags.sql (config rows below are harmless).

INSERT INTO public.economy_config (key, value, description) VALUES
  ('acars_pause_budget_min',         '90',  'CR-63: total minutes of ACARS pause per flight'),
  ('acars_pause_slack_sec',          '300', 'CR-63: tolerance on top of the pause / TOD budgets (backdated start, heartbeat jitter)'),
  ('acars_tod_hold_max_hours',       '12',  'CR-63: maximum TOD hold per flight (long-haul), hours'),
  ('acars_tod_min_block_hours',      '4.5', 'CR-63: minimum route length / cruise speed (hours) for a TOD hold'),
  ('acars_pause_fuel_tolerance_gal', '12',  'CR-63: fuel that may be added while paused, total per flight (gal)')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.acars_position(p_key text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE 
  uid uuid := acars_pilot(p_key); 
  cid uuid; 
  f flights; 
  n int; 
  last timestamptz; 
  prev jsonb; 
  secs numeric; 
  nm numeric; 
  cap numeric; 
  cur_fuel numeric; 
  resume_fuel_window boolean; 
  resume_expected numeric; 
  min_safe numeric; 
  tracking boolean; 
  gps_started boolean; 
  cruise numeric; 
  segment_limit numeric; 
  tracked numeric; 
  airborne_at timestamptz; 
  speed_anchor timestamptz; 
  speed_distance numeric; 
  speed_secs numeric; 
  speed_violations int;
  is_airborne boolean;
  review_flags jsonb;
  -- CR-63 pause
  is_paused boolean;
  prev_paused boolean;
  pause_kind text;
  pause_ctx boolean;
  pause_used numeric;
  tod_used numeric;
  pause_fuel_added numeric;
  pause_budget_sec numeric := economy_number_or('acars_pause_budget_min', 90) * 60;
  tod_budget_sec numeric := economy_number_or('acars_tod_hold_max_hours', 12) * 3600;
  pause_slack_sec numeric := economy_number_or('acars_pause_slack_sec', 300);
  pause_fuel_cap numeric := economy_number_or('acars_pause_fuel_tolerance_gal', 12);
  tod_min_hours numeric := economy_number_or('acars_tod_min_block_hours', 4.5);
  route_nm numeric;
BEGIN
  SELECT last_position_at INTO last FROM profiles WHERE id=uid FOR UPDATE;
  IF last IS NOT NULL AND now()-last < interval '3 seconds' THEN 
    RAISE EXCEPTION 'Rate limit: max 1 position report per 3 seconds' USING ERRCODE='P0429'; 
  END IF;
  UPDATE profiles SET last_position_at=now() WHERE id=uid;

  SELECT c.id INTO cid FROM companies c 
  WHERE c.id IN (
    SELECT company_id FROM flights WHERE pilot_id=uid AND status IN ('DISPATCHED','EN_ROUTE') 
    UNION 
    SELECT company_id FROM flights WHERE status IN ('DISPATCHED','EN_ROUTE') AND company_id IN (SELECT id FROM companies WHERE user_id=uid)
  ) 
  ORDER BY c.id LIMIT 1 FOR UPDATE; 
  IF cid IS NULL THEN RAISE EXCEPTION 'No company'; END IF;

  SELECT * INTO f FROM flights 
  WHERE company_id=cid AND (pilot_id=uid OR company_id IN (SELECT id FROM companies WHERE user_id=uid)) 
    AND status='EN_ROUTE' AND execution_source='ACARS_AGENT' FOR UPDATE;
  IF NOT FOUND THEN
    SELECT count(*) INTO n FROM flights 
    WHERE company_id=cid AND (pilot_id=uid OR company_id IN (SELECT id FROM companies WHERE user_id=uid)) 
      AND status IN ('DISPATCHED','EN_ROUTE');
    IF n=0 THEN RAISE EXCEPTION 'No dispatched flight' USING ERRCODE='P0002'; END IF;
    IF n>1 THEN RAISE EXCEPTION 'Only one active flight may be flown via ACARS; cancel or finish the others' USING ERRCODE='P0409'; END IF;
    SELECT * INTO f FROM flights 
    WHERE company_id=cid AND (pilot_id=uid OR company_id IN (SELECT id FROM companies WHERE user_id=uid)) 
      AND status IN ('DISPATCHED','EN_ROUTE') FOR UPDATE;
    UPDATE flights SET execution_source='ACARS_AGENT',status='EN_ROUTE',departed_at=coalesce(departed_at,now()) WHERE id=f.id;
    UPDATE fleet_aircraft SET status='EN_ROUTE' WHERE id=f.aircraft_id;
  END IF;

  IF f.status='EN_ROUTE' AND f.execution_source='ACARS_AGENT' AND now()>=coalesce((f.telemetry->'live'->>'received_at')::timestamptz,f.departed_at,f.created_at)+interval '20 minutes' THEN 
    RAISE EXCEPTION 'ACARS resume window expired — use Cancel flight' USING ERRCODE='P0409'; 
  END IF; 

  SELECT t.fuel_capacity_gal, t.cruise_kts INTO cap, cruise 
  FROM fleet_aircraft a JOIN aircraft_types t ON t.id=a.aircraft_type_id WHERE a.id=f.aircraft_id;

  IF jsonb_typeof(p->'lat') IS DISTINCT FROM 'number' OR jsonb_typeof(p->'lon') IS DISTINCT FROM 'number' OR abs((p->>'lat')::numeric)>90 OR abs((p->>'lon')::numeric)>180 THEN 
    RAISE EXCEPTION 'Invalid GPS position' USING ERRCODE='P0422'; 
  END IF;

  gps_started := coalesce((f.telemetry->>'gps_tracking_started')::boolean, false);
  tracked := coalesce((f.telemetry->>'tracked_distance_nm')::numeric, 0);
  airborne_at := (f.telemetry->>'gps_airborne_at')::timestamptz;
  speed_anchor := (f.telemetry->>'gps_speed_anchor_at')::timestamptz;
  speed_distance := coalesce((f.telemetry->>'gps_speed_distance_nm')::numeric, 0); 
  speed_violations := coalesce((f.telemetry->>'gps_speed_violations')::int, 0);
  review_flags := coalesce(f.telemetry->'review_flags', '[]'::jsonb);
  segment_limit := least(740, greatest(220, cruise*1.60));

  is_airborne := upper(coalesce(p->>'phase','')) IN ('TAKEOFF','CLIMB','CRUISE','EN_ROUTE','DESCENT','APPROACH')
    AND coalesce((p->>'on_ground')::boolean, false) = false;

  -- CR-63: the client marks reports sent while the simulator is paused ("paused": true, optional "pause_kind": "TOD")
  is_paused := CASE WHEN jsonb_typeof(p->'paused') = 'boolean' THEN (p->>'paused')::boolean ELSE false END;
  pause_kind := CASE WHEN is_paused AND upper(coalesce(p->>'pause_kind','')) = 'TOD' THEN 'TOD' ELSE 'PAUSE' END;
  pause_used := coalesce((f.telemetry->>'pause_used_sec')::numeric, 0);
  tod_used := coalesce((f.telemetry->>'tod_hold_used_sec')::numeric, 0);
  pause_fuel_added := coalesce((f.telemetry->>'pause_fuel_added_gal')::numeric, 0);
  -- a TOD hold is only legal on a long-haul flight (route length / cruise speed); otherwise it counts as an ordinary pause
  route_nm := coalesce(f.distance_nm, (f.estimate->>'distance_nm')::numeric, 0);
  IF pause_kind = 'TOD' AND (cruise IS NULL OR cruise <= 0 OR route_nm / cruise < tod_min_hours) THEN
    pause_kind := 'PAUSE';
  END IF;
 
  -- Recovery validation
  resume_expected := coalesce(f.last_observed_fuel_gal, (f.telemetry->'live'->>'fuel_gal')::numeric);
  resume_fuel_window := coalesce((f.telemetry->>'gps_reconnect_pending')::boolean, false)
    AND now() <= (f.telemetry->>'gps_reconnect_at')::timestamptz + interval '180 seconds';

  IF f.fuel_tracking_started AND is_airborne AND resume_fuel_window AND (p->>'fuel_gal')::numeric > resume_expected + 12.0 THEN
    RAISE EXCEPTION 'P0422: Resume fuel mismatch — reduce simulator fuel to % gal within 3 minutes', round(resume_expected, 1)
      USING ERRCODE='P0422', DETAIL=jsonb_build_object('expected_fuel_gal', resume_expected, 'max_fuel_gal', resume_expected + 12.0, 'resume_until', (f.telemetry->>'gps_reconnect_at')::timestamptz + interval '180 seconds')::text;
  END IF;

  IF f.fuel_tracking_started AND is_airborne AND coalesce((f.telemetry->>'gps_reconnect_pending')::boolean, false)
    AND NOT coalesce(resume_fuel_window, false) AND (p->>'fuel_gal')::numeric > resume_expected + 5.0 THEN
    review_flags := review_flags || jsonb_build_array(jsonb_build_object(
      'code', 'ILLEGAL_REFUEL_IN_FLIGHT',
      'at', now(),
      'phase', p->>'phase',
      'previous_fuel_gal', resume_expected,
      'reported_fuel_gal', (p->>'fuel_gal')::numeric
    ));
  END IF;

  IF (p->>'fuel_gal')::numeric > cap*1.05 THEN 
    RAISE EXCEPTION 'Implausible fuel: exceeds aircraft tank capacity' USING ERRCODE='P0422'; 
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', (SELECT user_id FROM companies WHERE id=f.company_id), 'role', 'authenticated')::text, true); 

  IF jsonb_typeof(p->'fuel_gal') IS DISTINCT FROM 'number' THEN 
    RAISE EXCEPTION 'Valid fuel observation required' USING ERRCODE='P0422'; 
  END IF;
  cur_fuel := (p->>'fuel_gal')::numeric;
  IF cur_fuel < 0 OR cur_fuel::text IN ('NaN','Infinity','-Infinity') THEN 
    RAISE EXCEPTION 'Invalid fuel observation' USING ERRCODE='P0422'; 
  END IF;

  IF NOT gps_started AND NOT coalesce((f.telemetry->>'departure_fuel_checked')::boolean, false)
    AND upper(coalesce(p->>'phase','')) IN ('TAXI','TAXI_OUT','TAKEOFF','CLIMB','CRUISE','EN_ROUTE','DESCENT','APPROACH','LANDING') THEN
    min_safe := (f.estimate->'weight_budget'->>'min_safe_fuel_gal')::numeric;
    IF min_safe IS NOT NULL AND min_safe > 0 AND cur_fuel < min_safe * 0.70 THEN
      review_flags := review_flags || jsonb_build_array(jsonb_build_object(
        'code', 'INSUFFICIENT_DEPARTURE_FUEL',
        'at', now(),
        'sim_fuel_gal', cur_fuel,
        'min_safe_fuel_gal', min_safe,
        'phase', p->>'phase'
      ));
    END IF;
    UPDATE flights SET telemetry = coalesce(telemetry, '{}'::jsonb) || jsonb_build_object('departure_fuel_checked', true, 'departure_observed_fuel_gal', cur_fuel) WHERE id=f.id;
  END IF;

  IF NOT f.fuel_tracking_started THEN 
    PERFORM public.ramp_fuel_adjust(f.id, p); 
  END IF;

  SELECT * INTO f FROM flights WHERE id=f.id; 
  prev := f.telemetry->'live';
  prev_paused := coalesce(prev->>'paused', 'false') = 'true';
  pause_ctx := is_paused OR prev_paused;

  IF (prev IS NOT NULL AND prev ? 'received_at') OR f.last_observed_fuel_gal IS NOT NULL THEN
    secs := greatest(1, extract(epoch FROM now() - (prev->>'received_at')::timestamptz));
    nm := airport_distance_nm((prev->>'lat')::double precision, (prev->>'lon')::double precision, (p->>'lat')::double precision, (p->>'lon')::double precision);

    -- CR-63: pause budget. Only time between two consecutive paused reports is counted (a heartbeat is sent every 60 s,
    -- a gap is capped at 120 s so a lost connection cannot be turned into free pause time). Reports that would exceed
    -- the budget are rejected; the flight then keeps the normal 20 min resume window measured from the last accepted report.
    IF is_paused AND prev_paused THEN
      IF pause_kind = 'TOD' THEN tod_used := tod_used + least(secs, 120); ELSE pause_used := pause_used + least(secs, 120); END IF;
      IF pause_used > pause_budget_sec + pause_slack_sec THEN
        RAISE EXCEPTION 'Pause limit reached - resume the flight' USING ERRCODE='P0409';
      END IF;
      IF tod_used > tod_budget_sec + pause_slack_sec THEN
        RAISE EXCEPTION 'TOD hold limit reached - resume the flight' USING ERRCODE='P0409';
      END IF;
      IF nm > 1 THEN
        review_flags := review_flags || jsonb_build_array(jsonb_build_object(
          'code', 'PAUSE_POSITION_JUMP', 'at', now(), 'delta_nm', nm, 'elapsed_seconds', secs, 'while_paused', true));
      END IF;
    END IF;

    -- CR-63: first report after a pause - the aircraft may legitimately have moved for up to one heartbeat interval
    IF prev_paused AND NOT is_paused AND nm > 3 + (secs / 3600.0) * coalesce(cruise, 500) * 1.3 THEN
      review_flags := review_flags || jsonb_build_array(jsonb_build_object(
        'code', 'PAUSE_POSITION_JUMP', 'at', now(), 'delta_nm', nm, 'elapsed_seconds', secs, 'while_paused', false));
    END IF;

    -- CR-63: fuel after a pause. A pilot may add a little fuel while paused (e.g. +10 gal steps), at most
    -- acars_pause_fuel_tolerance_gal in total per flight; anything above is the usual in-flight refuel flag.
    IF prev_paused AND NOT is_paused AND f.fuel_tracking_started AND is_airborne
      AND cur_fuel > coalesce(f.last_observed_fuel_gal, (prev->>'fuel_gal')::numeric) + 0.5 THEN
      pause_fuel_added := pause_fuel_added + (cur_fuel - coalesce(f.last_observed_fuel_gal, (prev->>'fuel_gal')::numeric));
      IF pause_fuel_added > pause_fuel_cap THEN
        review_flags := review_flags || jsonb_build_array(jsonb_build_object(
          'code', 'ILLEGAL_REFUEL_IN_FLIGHT', 'at', now(), 'phase', p->>'phase', 'context', 'PAUSE',
          'previous_fuel_gal', coalesce(f.last_observed_fuel_gal, (prev->>'fuel_gal')::numeric),
          'reported_fuel_gal', cur_fuel, 'added_while_paused_gal', round(pause_fuel_added, 1)));
      END IF;
    END IF;

    -- Lag guard (> 45 s przerwy sieciowej / laga bazy): reset wszystkich okien pomiarowych anti-cheat
    IF secs > 45 THEN
      speed_anchor := now();
      speed_distance := 0;
      speed_violations := 0;
    END IF;

    IF gps_started THEN
      IF nm > greatest(80, coalesce(f.distance_nm, (f.estimate->>'distance_nm')::numeric, 0) * 0.35) THEN
        review_flags := review_flags || jsonb_build_array(jsonb_build_object(
          'code', 'TELEMETRY_GAP_EXCEEDED',
          'at', now(),
          'delta_nm', nm,
          'elapsed_seconds', secs
        ));
      END IF;

      -- CR-63: a pause makes the elapsed time meaningless for the speed windows - restart them
      IF pause_ctx THEN
        speed_anchor := now();
        speed_distance := 0;
        speed_violations := 0;
      END IF;

      -- Pojedynczy skok segmentowy (tylko w normalnym oknie bez laga <= 45 s)
      IF NOT pause_ctx AND secs >= 10 AND secs <= 45 AND nm / (secs / 3600.0) > segment_limit THEN
        IF speed_violations >= 1 THEN
          review_flags := review_flags || jsonb_build_array(jsonb_build_object(
            'code', 'TIME_ACCELERATION_DETECTED',
            'at', now(),
            'delta_nm', nm,
            'elapsed_seconds', secs,
            'speed_kt', round((nm / (secs / 3600.0))::numeric, 1),
            'limit_kt', segment_limit
          ));
          speed_violations := 0;
        ELSE
          speed_violations := 1;
          speed_anchor := now();
          speed_distance := 0;
        END IF;
      END IF;

      -- Pomiar okienkowy dla czestych raportow (okno 30 s, wylacznie ciagle pakiety <= 45 s)
      IF pause_ctx THEN
        speed_secs := 0;
      ELSIF secs <= 45 THEN
        speed_anchor := coalesce(speed_anchor, (prev->>'received_at')::timestamptz);
        speed_distance := speed_distance + coalesce(nm, 0);
        speed_secs := extract(epoch FROM now() - speed_anchor);
      ELSE
        speed_anchor := now();
        speed_distance := 0;
        speed_secs := 0;
      END IF;

      IF speed_secs >= 30 THEN
        IF speed_distance / (speed_secs / 3600.0) > segment_limit THEN
          IF speed_violations >= 1 THEN
            review_flags := review_flags || jsonb_build_array(jsonb_build_object(
              'code', 'TIME_ACCELERATION_DETECTED',
              'at', now(),
              'delta_nm', speed_distance,
              'elapsed_seconds', speed_secs,
              'speed_kt', round((speed_distance / (speed_secs / 3600.0))::numeric, 1),
              'limit_kt', segment_limit
            ));
            speed_violations := 0;
          ELSE
            speed_violations := 1;
          END IF;
        ELSE
          speed_violations := 0;
        END IF;
        speed_anchor := now();
        speed_distance := 0;
      END IF;

      IF secs <= 300 AND nm <= 55 AND NOT coalesce((f.telemetry->>'gps_reconnect_pending')::boolean, false) THEN 
        tracked := tracked + coalesce(nm, 0); 
      END IF;
    END IF;

    -- Kontrola nielegalnego tankowania: wylacznie w powietrzu (is_airborne) i bez laga (> 45 s)
    IF f.fuel_tracking_started AND is_airborne AND secs <= 45 AND NOT prev_paused
      AND cur_fuel > coalesce(f.last_observed_fuel_gal, (prev->>'fuel_gal')::numeric) + (CASE WHEN resume_fuel_window THEN 12.0 ELSE 5.0 END) THEN
      review_flags := review_flags || jsonb_build_array(jsonb_build_object(
        'code', 'ILLEGAL_REFUEL_IN_FLIGHT',
        'at', now(),
        'phase', p->>'phase',
        'previous_fuel_gal', coalesce(f.last_observed_fuel_gal, (prev->>'fuel_gal')::numeric),
        'reported_fuel_gal', cur_fuel
      ));
    END IF;
  END IF;

  IF NOT gps_started AND upper(coalesce(p->>'phase', '')) IN ('TAKEOFF','CLIMB','CRUISE','EN_ROUTE','DESCENT','APPROACH','LANDING') THEN 
    gps_started := true; 
    airborne_at := now(); 
    speed_anchor := now(); 
    speed_distance := 0; 
  END IF;

  tracking := f.fuel_tracking_started OR upper(coalesce(p->>'phase', '')) <> 'PREFLIGHT';

  UPDATE flights SET 
    cumulative_fuel_used_gal = f.cumulative_fuel_used_gal + CASE WHEN tracking THEN greatest(0, coalesce(f.last_observed_fuel_gal, cur_fuel) - cur_fuel) ELSE 0 END,
    last_observed_fuel_gal = cur_fuel,
    fuel_tracking_started = tracking,
    telemetry = coalesce(telemetry, '{}'::jsonb) || jsonb_build_object(
      'schema_version', 1,
      'source', 'ACARS_AGENT',
      'tracked_distance_nm', tracked,
      'gps_tracking_started', gps_started,
      'gps_airborne_at', airborne_at,
      'gps_reconnect_pending', false,
      'gps_speed_anchor_at', speed_anchor,
      'gps_speed_distance_nm', speed_distance,
      'gps_speed_violations', speed_violations,
      'review_flags', review_flags,
      'pause_used_sec', round(pause_used),
      'tod_hold_used_sec', round(tod_used),
      'pause_fuel_added_gal', round(pause_fuel_added, 1),
      'live', p || jsonb_build_object('received_at', now())
    ) 
  WHERE id = f.id;

  RETURN jsonb_build_object(
    'ok', true,
    'flight_id', f.id,
    'flight_number', f.flight_number,
    'flagged', jsonb_array_length(review_flags) > 0,
    'pause_used_sec', round(pause_used),
    'pause_budget_sec', pause_budget_sec
  ); 
END;
$function$;
