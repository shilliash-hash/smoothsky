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

  IF (prev IS NOT NULL AND prev ? 'received_at') OR f.last_observed_fuel_gal IS NOT NULL THEN
    secs := greatest(1, extract(epoch FROM now() - (prev->>'received_at')::timestamptz));
    nm := airport_distance_nm((prev->>'lat')::double precision, (prev->>'lon')::double precision, (p->>'lat')::double precision, (p->>'lon')::double precision);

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

      -- Pojedynczy skok segmentowy (tylko w normalnym oknie bez laga <= 45 s)
      IF secs >= 10 AND secs <= 45 AND nm / (secs / 3600.0) > segment_limit THEN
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
      IF secs <= 45 THEN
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
    IF f.fuel_tracking_started AND is_airborne AND secs <= 45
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
      'live', p || jsonb_build_object('received_at', now())
    ) 
  WHERE id = f.id;

  RETURN jsonb_build_object(
    'ok', true,
    'flight_id', f.id,
    'flight_number', f.flight_number,
    'flagged', jsonb_array_length(review_flags) > 0
  ); 
END;
$function$;
