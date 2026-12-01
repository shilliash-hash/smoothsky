-- MANUAL DEPLOY: run on DEV and PROD before enabling adaptive telemetry.
-- Patches the installed functions without replacing unrelated pilot/mission logic.
BEGIN;
DO $migration$
DECLARE d text; n text;
BEGIN
 d:=pg_get_functiondef('public.acars_connect(text)'::regprocedure);
 IF position('gps_reconnect_at' IN d)=0 THEN
  n:=replace(d,'''gps_reconnect_pending'',true', $p$'gps_reconnect_pending',true,'gps_reconnect_at',CASE WHEN coalesce((f.telemetry->>'gps_reconnect_pending')::boolean,false) THEN coalesce((f.telemetry->>'gps_reconnect_at')::timestamptz,now()) ELSE now() END$p$);
  IF n=d THEN RAISE EXCEPTION 'CR21: connect continuity baseline missing'; END IF;
  -- Read back the updated row for the response, under the same row lock.
  n:=replace(n,'WHERE id=f.id; END IF; RETURN jsonb_build_object', 'WHERE id=f.id RETURNING * INTO f; END IF; RETURN jsonb_build_object');
  n:=replace(n,'acars_flight_json(f)||', $p$acars_flight_json(f)||jsonb_build_object('last_observed_fuel_gal',f.last_observed_fuel_gal,'expected_fuel_gal',coalesce(f.last_observed_fuel_gal,(f.telemetry->'live'->>'fuel_gal')::numeric),'max_fuel_gal',coalesce(f.last_observed_fuel_gal,(f.telemetry->'live'->>'fuel_gal')::numeric)+12.0)||$p$);
  IF position('RETURNING * INTO f' IN n)=0 OR position('expected_fuel_gal' IN n)=0 THEN RAISE EXCEPTION 'CR21: connect response baseline missing'; END IF;
  -- Serialize parallel reconnects so the pending window cannot be extended.
  n:=replace(n,'LIMIT 1;', 'LIMIT 1 FOR UPDATE OF x;');
  EXECUTE n;
 END IF;
 d:=pg_get_functiondef('public.acars_position(text,jsonb)'::regprocedure);
 IF position('resume_fuel_window' IN d)=0 THEN
  n:=replace(d,'cur_fuel numeric;', 'cur_fuel numeric; resume_fuel_window boolean; resume_expected numeric;');
  IF n=d THEN RAISE EXCEPTION 'CR21: fuel declarations missing'; END IF; d:=n;
  n:=replace(d,'IF (p->>''fuel_gal'')::numeric > cap*1.05 THEN', $p$
 -- Recovery validation must precede tank capacity and all telemetry writes.
 resume_expected:=coalesce(f.last_observed_fuel_gal,(f.telemetry->'live'->>'fuel_gal')::numeric);
 resume_fuel_window:=coalesce((f.telemetry->>'gps_reconnect_pending')::boolean,false)
  AND now() <= (f.telemetry->>'gps_reconnect_at')::timestamptz+interval '180 seconds';
 IF f.fuel_tracking_started AND resume_fuel_window AND (p->>'fuel_gal')::numeric > resume_expected+12.0 THEN
  RAISE EXCEPTION 'P0422: Resume fuel mismatch — reduce simulator fuel to % gal within 3 minutes',round(resume_expected,1)
   USING ERRCODE='P0422', DETAIL=jsonb_build_object('expected_fuel_gal',resume_expected,'max_fuel_gal',resume_expected+12.0,'resume_until',(f.telemetry->>'gps_reconnect_at')::timestamptz+interval '180 seconds')::text;
 END IF;
 -- Expired recovery follows the existing refund-aware invalidation contract,
 -- even when the reset simulator fuel exceeds tank capacity.
 IF f.fuel_tracking_started AND coalesce((f.telemetry->>'gps_reconnect_pending')::boolean,false)
 AND NOT coalesce(resume_fuel_window,false) AND (p->>'fuel_gal')::numeric > resume_expected+2.0 THEN
  RETURN public.acars_invalidate(f,'ILLEGAL_REFUEL_IN_FLIGHT',jsonb_build_object('previous_fuel_gal',resume_expected,'reported_fuel_gal',(p->>'fuel_gal')::numeric,'tolerance_gal',2.0));
 END IF;
 IF (p->>'fuel_gal')::numeric > cap*1.05 THEN$p$);
  IF n=d THEN RAISE EXCEPTION 'CR21: tank guard baseline missing'; END IF; d:=n;
  n:=replace(d,'+ 2.0 THEN', '+ (CASE WHEN resume_fuel_window THEN 12.0 ELSE 2.0 END) THEN');
  IF n=d THEN RAISE EXCEPTION 'CR21: refuel baseline missing'; END IF;
  EXECUTE n;
 END IF;
 d:=pg_get_functiondef('public.acars_position(text,jsonb)'::regprocedure);
 n:=regexp_replace(d,'secs\s*<=\s*120\s+AND\s+nm\s*<=\s*20','secs<=300 AND nm<=55','g');
 n:=regexp_replace(n,'speed_secs\s*>=\s*10','speed_secs>=30','g');
 IF position('secs<=300 AND nm<=55' IN n)=0 OR position('speed_secs>=30' IN n)=0 THEN RAISE EXCEPTION 'CR25: GPS continuity baseline missing'; END IF;
 EXECUTE n;
END $migration$;
COMMIT;
