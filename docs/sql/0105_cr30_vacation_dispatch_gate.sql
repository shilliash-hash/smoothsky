-- CR-30: close planning as well as dispatch for every aircraft of a paused company.
-- Run manually on DEV and PROD AFTER 0104. Atomic and replayable; no data overwritten.
BEGIN;

CREATE OR REPLACE FUNCTION public.assert_aircraft_company_open(p_aircraft uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid; owner_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT c.id, c.user_id INTO cid, owner_id
    FROM fleet_aircraft a JOIN companies c ON c.id = a.company_id
    WHERE a.id = p_aircraft AND a.returned_at IS NULL;
  IF cid IS NULL THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  IF owner_id <> auth.uid() AND pilot_mode_for(auth.uid(), p_aircraft) IS NULL THEN
    RAISE EXCEPTION 'You are not cleared to fly this aircraft';
  END IF;
  -- Same company-row lock as start_vacation; expiration settles lazily once.
  IF settle_company_vacation(cid) THEN
    RAISE EXCEPTION 'Company is on vacation — planning, reservations and dispatch are closed';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.assert_aircraft_company_open(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_aircraft_company_open(uuid) TO service_role;

-- Preserve installed production economics and pilot guards. Fail atomically if unfamiliar.
DO $patch$
DECLARE fn regprocedure; definition text; anchor text; replacement text; name text; count_targets integer;
BEGIN
  FOREACH name IN ARRAY ARRAY['flight_quote_full', 'flight_quote', 'get_route_board'] LOOP
    count_targets := 0;
    FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = name AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
    LOOP
      count_targets := count_targets + 1;
      definition := pg_get_functiondef(fn);
      IF strpos(definition, 'PERFORM public.assert_aircraft_company_open(') > 0 THEN CONTINUE; END IF;
      anchor := substring(definition FROM '\mBEGIN\M');
      IF anchor IS NULL THEN RAISE EXCEPTION 'Cannot patch vacation gate in %', fn; END IF;
      replacement := E'BEGIN\n  PERFORM public.assert_aircraft_company_open(' ||
        CASE WHEN name = 'get_route_board' THEN 'p_aircraft_id' ELSE 'p_aircraft' END || E');';
      EXECUTE regexp_replace(definition, '\mBEGIN\M', replacement);
    END LOOP;
    IF count_targets = 0 THEN RAISE EXCEPTION 'Missing required vacation gate target: %', name; END IF;
  END LOOP;

  fn := 'public.pilot_flight_action(text,uuid,text,text,uuid)'::regprocedure;
  definition := pg_get_functiondef(fn);
  IF strpos(definition, 'PERFORM public.assert_aircraft_company_open(a.id)') = 0 THEN
    anchor := 'SELECT * INTO c FROM companies WHERE id=a.company_id;';
    IF strpos(definition, anchor) = 0 THEN RAISE EXCEPTION 'Unexpected pilot_flight_action definition'; END IF;
    EXECUTE replace(definition, anchor, anchor || E'\n  PERFORM public.assert_aircraft_company_open(a.id);');
  END IF;

  fn := 'public.pilot_operations()'::regprocedure;
  definition := pg_get_functiondef(fn);
  IF strpos(definition, '-- cr30_vacation_fleet_filter') = 0 THEN
    anchor := 'WHERE a.returned_at IS NULL AND pilot_mode_for(uid,a.id) IS NOT NULL';
    IF strpos(definition, anchor) = 0 THEN RAISE EXCEPTION 'Unexpected pilot_operations definition'; END IF;
    EXECUTE replace(definition, anchor, anchor || E'\n     -- cr30_vacation_fleet_filter\n     AND NOT (c.vacation_starts_at IS NOT NULL AND c.vacation_ends_at > now())');
  END IF;
END $patch$;

COMMIT;