-- 0217 · CR-126 · A landing at a divert alternate counts for maintenance like any other landing
-- Manual, replayable migration (Supabase SQL Editor, whole file). Requires 0064, 0090, 0091 and 0215.
-- Replaying 0090 recreates apply_flight_maintenance: run 0091 (patch block), 0215 and 0217 again afterwards.
--
-- Why: apply_flight_maintenance ran only on COMPLETED and saw only the last leg. A hard landing at the alternate caused
-- no wear, defect or AOG on an owned / leased aircraft and no surcharge or deposit forfeit on a Spot Rental, and the hours
-- of that leg never reached the A / C / D counters.
-- Now: the same function also runs when a flight gets a NEW divert leg. Leg hours = the longer of the reported time and
-- distance / cruise speed. Each leg has its own ledger key; the rental deposit can be forfeited only once per flight.
-- Not retroactive: flights that are already DIVERTED or finished are not recalculated. No ledger rows are changed.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $patch$
DECLARE
  d text; a text[]; r text[]; i int;
  leg constant text := 'CASE WHEN NEW.status=''DIVERTED'' THEN '':leg:''||jsonb_array_length(NEW.divert_state->''legs'') ELSE '''' END';
BEGIN
  IF to_regprocedure('public.apply_flight_maintenance()') IS NULL
     OR to_regprocedure('public.record_divert(public.flights,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION '0217 needs 0064 and 0090 first';
  END IF;
  d := pg_get_functiondef('public.apply_flight_maintenance()'::regprocedure);
  IF position('/*CR122:normal*/' IN d) = 0 THEN RAISE EXCEPTION '0217 needs 0215 first'; END IF;
  IF position('/*CR126:leg*/' IN d) > 0 THEN RAISE NOTICE '0217: function already patched'; RETURN; END IF;
  a := ARRAY[
    'hrs := greatest(0,coalesce(NEW.estimated_minutes,0)/60.0);',
    '''landing_forfeit:''||NEW.id)',
    '''landing_surcharge:''||NEW.id)',
    'IF dep>0 THEN'];
  r := ARRAY[
    'hrs := greatest(0,CASE WHEN NEW.status=''DIVERTED'' THEN greatest(coalesce((NEW.divert_state->''legs''->-1->>''minutes'')::numeric,0),coalesce((NEW.divert_state->''legs''->-1->>''distance_nm'')::numeric,0)/nullif(t.cruise_kts,0)*60) ELSE coalesce(NEW.estimated_minutes,0) END/60.0); /*CR126:leg*/',
    '''landing_forfeit:''||NEW.id||' || leg || ')',
    '''landing_surcharge:''||NEW.id||' || leg || ')',
    'IF dep>0 AND NOT EXISTS(SELECT 1 FROM company_ledger WHERE company_id=a.company_id AND (idempotency_key=''landing_forfeit:''||NEW.id OR idempotency_key LIKE ''landing_forfeit:''||NEW.id||'':%'')) THEN'];
  FOR i IN 1..array_length(a, 1) LOOP
    IF (length(d) - length(replace(d, a[i], ''))) / length(a[i]) <> 1 THEN
      RAISE EXCEPTION '0217: anchor % missing or not unique, nothing changed', i;
    END IF;
    d := replace(d, a[i], r[i]);
  END LOOP;
  EXECUTE d;
END $patch$;

-- Only a new landed leg: cancel_continuation also returns a flight to DIVERTED, but adds no leg.
DROP TRIGGER IF EXISTS apply_divert_leg_maintenance ON public.flights;
CREATE TRIGGER apply_divert_leg_maintenance AFTER UPDATE OF status ON public.flights
FOR EACH ROW WHEN (NEW.status = 'DIVERTED'
  AND coalesce(jsonb_array_length(NEW.divert_state->'legs'), 0) > coalesce(jsonb_array_length(OLD.divert_state->'legs'), 0))
EXECUTE FUNCTION public.apply_flight_maintenance();

COMMIT;

-- Check (read-only), expect true | true:
SELECT position('/*CR126:leg*/' IN pg_get_functiondef('public.apply_flight_maintenance()'::regprocedure)) > 0 AS patched,
       EXISTS(SELECT 1 FROM pg_trigger WHERE tgname = 'apply_divert_leg_maintenance' AND tgrelid = 'public.flights'::regclass) AS trigger_on;
