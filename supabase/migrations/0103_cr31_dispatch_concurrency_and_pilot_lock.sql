-- CR-31: one active flight per pilot (auth.uid()) and per airframe.
-- Atomic; run manually on DEV and PROD. Additive only: pilot_id semantics are untouched
-- (it still marks roster/pilot-career flights for commission splits); the new
-- operator_id column records who actually flies every flight.
BEGIN;

ALTER TABLE public.flights ADD COLUMN IF NOT EXISTS operator_id uuid;
COMMENT ON COLUMN public.flights.operator_id IS 'User flying this flight: pilot_id for pilot flights, otherwise the dispatching user (auth.uid()).';

-- Backfill active flights only (history is irrelevant for the lock).
UPDATE public.flights f
   SET operator_id = coalesce(f.pilot_id, c.user_id)
  FROM public.companies c
 WHERE c.id = f.company_id AND f.operator_id IS NULL
   AND f.status IN ('DISPATCHED','EN_ROUTE','DIVERTED');

CREATE OR REPLACE FUNCTION public.enforce_dispatch_concurrency()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE pid text := nullif(current_setting('smoothsky.pilot_id', true), ''); ac_status text;
BEGIN
  NEW.operator_id := coalesce(NEW.operator_id, NEW.pilot_id, pid::uuid, auth.uid(),
                              (SELECT user_id FROM companies WHERE id = NEW.company_id));
  IF NEW.status NOT IN ('DISPATCHED','EN_ROUTE','DIVERTED') THEN RETURN NEW; END IF;
  -- Serialize per pilot and per airframe so concurrent dispatches cannot both pass.
  PERFORM pg_advisory_xact_lock(hashtext('flight-operator:' || NEW.operator_id::text));
  SELECT status INTO ac_status FROM fleet_aircraft WHERE id = NEW.aircraft_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM flights WHERE aircraft_id = NEW.aircraft_id
               AND status IN ('DISPATCHED','EN_ROUTE','DIVERTED')) THEN
    RAISE EXCEPTION 'Aircraft is not available (status: %)', coalesce(ac_status, 'IN FLIGHT');
  END IF;
  IF EXISTS (SELECT 1 FROM flights WHERE operator_id = NEW.operator_id
               AND status IN ('DISPATCHED','EN_ROUTE','DIVERTED')) THEN
    RAISE EXCEPTION 'Pilot already has an active flight in progress';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.enforce_dispatch_concurrency() FROM public, anon, authenticated;

-- "a_" prefix: runs before the other BEFORE INSERT triggers (alphabetical order).
DROP TRIGGER IF EXISTS a_enforce_dispatch_concurrency ON public.flights;
CREATE TRIGGER a_enforce_dispatch_concurrency BEFORE INSERT ON public.flights
  FOR EACH ROW EXECUTE FUNCTION public.enforce_dispatch_concurrency();

-- Hard guarantees. Skipped with a NOTICE if legacy duplicates exist (trigger still guards new dispatches).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.flights WHERE status IN ('DISPATCHED','EN_ROUTE','DIVERTED')
                 GROUP BY aircraft_id HAVING count(*) > 1) THEN
    DROP INDEX IF EXISTS public.one_active_flight_per_aircraft;
    CREATE UNIQUE INDEX one_active_flight_per_aircraft ON public.flights (aircraft_id)
      WHERE status IN ('DISPATCHED','EN_ROUTE','DIVERTED');
  ELSE RAISE NOTICE 'one_active_flight_per_aircraft not widened: legacy duplicates exist'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.flights WHERE status IN ('DISPATCHED','EN_ROUTE','DIVERTED') AND operator_id IS NOT NULL
                 GROUP BY operator_id HAVING count(*) > 1) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_flight_per_operator ON public.flights (operator_id)
      WHERE status IN ('DISPATCHED','EN_ROUTE','DIVERTED') AND operator_id IS NOT NULL;
  ELSE RAISE NOTICE 'one_active_flight_per_operator not created: legacy duplicates exist'; END IF;
END $$;

COMMIT;
