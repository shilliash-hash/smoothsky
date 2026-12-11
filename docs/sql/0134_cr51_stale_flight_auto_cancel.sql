-- 0134 — CR-51 Stale flight auto-cancel (ghost flights)
--
-- Manual, replayable migration. Run once in the Supabase SQL Editor on PROD. Never auto-applied.
--
-- What it does
--   One global sweep, `cancel_stale_flights()`, run by pg_cron every 15 minutes (no frontend polling, no new RPC for the
--   browser). It ends active flights that have shown no ACARS sign of life for `stale_flight_cancel_hours` (default 3 h),
--   using ONLY the existing owner paths, so refunds stay exactly what the owner's own buttons do:
--     * public.cancel_test_flight(id) (= "Cancel flight" / "Recall aircraft"); for an airborne continuation leg it runs
--       cancel_continuation, so the flight returns to DIVERTED at the divert airport (never abandoned automatically).
--   DIVERTED flights (aircraft on the ground, owner decides continue / abandon / recall) are never touched.
--   Every refund (airport fuel, FUEL_REFUND, Spot Rental deposit, PAX/cargo pools, mission release, relay sector, pilot lock)
--   comes from the existing status-transition triggers with their own idempotency keys. This migration posts nothing to
--   company_ledger itself and never touches COMPLETED / CANCELLED / ABANDONED flights or frozen quotes.
--
-- "Sign of life" (last_activity_at) = the latest of
--     flights.created_at, flights.departed_at, telemetry.live.received_at (written only by acars_position),
--     landed_at of the last divert leg (divert_state.legs[-1]) — informational; continuation legs use departure/position only.
--   ACARS connect / reconnect attempts do NOT move it (they only set gps_reconnect_*), so a crashed client retrying in a loop
--   cannot keep a flight alive: the 3 h clock counts from the last real GPS position, across all reconnect attempts.
--   ACARS itself refuses to resume an EN_ROUTE flight 20 min after the last position, so 3 h never kills a resumable flight.
--
-- Rules (reason is stamped in flights.telemetry.auto_cancel_reason):
--   DISPATCH_TIMEOUT       DISPATCHED, not departed, no divert: the CR-01 rule (dispatch_timeout_hours from dispatch and no
--                          telemetry for dispatch_telemetry_grace_minutes), now global instead of only in the owner's session.
--   DISPATCH_PREFLIGHT_CAP DISPATCHED, not departed, no divert, older than dispatch_preflight_max_hours (default 6 h) even with
--                          live telemetry: a simulator parked at the gate with ACARS on can no longer hold an aircraft forever.
--   ACARS_STALE_TIMEOUT    ACARS flight in DISPATCHED/EN_ROUTE that has departed (or has telemetry), no divert, last activity
--                          older than stale_flight_cancel_hours.
--   CONTINUATION_STALE_TIMEOUT  ACARS continuation leg that took off (EN_ROUTE / departed_at) and sent no position for
--                          stale_flight_cancel_hours -> continuation cancelled, flight back to DIVERTED at the divert
--                          airport with its continuation fuel refunded (same as the owner's Cancel). Not yet departed
--                          continuation legs and DIVERTED flights are left to the owner.
--
-- Rollback (manual):
--   SELECT cron.unschedule('smoothsky-stale-flights');
--   UPDATE public.economy_config SET value='false' WHERE key='stale_flight_sweep_enabled';
--   (Cancelled flights stay as they are — same as after a manual cancel.)

BEGIN;

-- 0) Pre-check ------------------------------------------------------------------------------------------------------------
DO $$ BEGIN
  IF to_regprocedure('public.cancel_test_flight(uuid)') IS NULL THEN RAISE EXCEPTION '0134 needs public.cancel_test_flight(uuid) (0083)'; END IF;
  IF to_regprocedure('public.cancel_continuation(public.flights)') IS NULL THEN RAISE EXCEPTION '0134 needs public.cancel_continuation(flights) (0064)'; END IF;
  IF to_regprocedure('public.act_as(uuid)') IS NULL THEN RAISE EXCEPTION '0134 needs public.act_as(uuid) (0025)'; END IF;
  IF to_regprocedure('public.economy_number_or(text,numeric)') IS NULL THEN RAISE EXCEPTION '0134 needs public.economy_number_or (0026)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='flights' AND column_name='divert_state')
    THEN RAISE EXCEPTION '0134 needs flights.divert_state (0064)'; END IF;
END $$;

-- 1) Configuration (editable in /admin; applies from the next sweep) -----------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
  ('stale_flight_sweep_enabled',  'true', 'CR-51: global sweep cancels flights without ACARS activity (pg_cron, every 15 min)'),
  ('stale_flight_cancel_hours',   '3',    'CR-51: hours since the last ACARS position after which an airborne flight is cancelled (continuation leg: back to DIVERTED)'),
  ('dispatch_preflight_max_hours','6',    'CR-51: hard cap for a DISPATCHED flight that never departed, even with live telemetry at the gate'),
  ('stale_flight_sweep_batch',    '200',  'CR-51: maximum flights handled per sweep run')
ON CONFLICT (key) DO NOTHING;

-- 2) Helpers ---------------------------------------------------------------------------------------------------------------
-- Tolerant timestamp parse: a malformed client value must never break the sweep.
CREATE OR REPLACE FUNCTION public.cr51_try_ts(p text) RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path = public AS $$
BEGIN
  IF p IS NULL OR p = '' THEN RETURN NULL; END IF;
  RETURN p::timestamptz;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.flight_last_activity_at(f public.flights) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT greatest(
    f.created_at,
    f.departed_at,
    public.cr51_try_ts(f.telemetry->'live'->>'received_at'),
    CASE WHEN jsonb_typeof(f.divert_state->'legs') = 'array'
         THEN public.cr51_try_ts(f.divert_state->'legs'->-1->>'landed_at') END
  )
$$;

-- NULL = keep the flight; otherwise the reason it is due. Same function for selection and for the re-check under lock.
CREATE OR REPLACE FUNCTION public.stale_flight_reason(f public.flights) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  stale_h  numeric := economy_number_or('stale_flight_cancel_hours', 3);
  cap_h    numeric := economy_number_or('dispatch_preflight_max_hours', 6);
  recall_h numeric := economy_number_or('dispatch_timeout_hours', 3);
  grace_m  numeric := economy_number_or('dispatch_telemetry_grace_minutes', 30);
  live_at  timestamptz := public.cr51_try_ts(f.telemetry->'live'->>'received_at');
BEGIN
  IF f.status NOT IN ('DISPATCHED','EN_ROUTE','DIVERTED') THEN RETURN NULL; END IF;
  IF stale_h <= 0 OR cap_h <= 0 OR recall_h <= 0 OR grace_m <= 0 THEN RAISE EXCEPTION 'CR-51 timeout settings must be positive'; END IF;

  -- DIVERTED is a normal mechanic: the aircraft is on the ground, the owner keeps control (continue / abandon), the player
  -- may resume tomorrow. Never touched. A continuation leg that has not taken off is on the ground too: left alone.
  IF f.status = 'DIVERTED' THEN RETURN NULL; END IF;
  IF f.divert_state IS NOT NULL THEN
    IF f.execution_source = 'ACARS_AGENT' AND (f.status = 'EN_ROUTE' OR f.departed_at IS NOT NULL)
       AND greatest(f.departed_at, live_at) < now() - make_interval(secs => (stale_h*3600)::double precision) THEN
      RETURN 'CONTINUATION_STALE_TIMEOUT';   -- airborne continuation lost: back to DIVERTED at the divert airport
    END IF;
    RETURN NULL;
  END IF;

  IF f.status = 'DISPATCHED' AND f.departed_at IS NULL THEN
    IF f.created_at < now() - make_interval(secs => (recall_h*3600)::double precision)
       AND (live_at IS NULL OR live_at < now() - make_interval(secs => (grace_m*60)::double precision)) THEN
      RETURN 'DISPATCH_TIMEOUT';
    END IF;
    IF f.created_at < now() - make_interval(secs => (cap_h*3600)::double precision) THEN
      RETURN 'DISPATCH_PREFLIGHT_CAP';
    END IF;
    RETURN NULL;
  END IF;

  -- Departed (EN_ROUTE, or DISPATCHED with departed_at). Web-simulated flights complete on their own timer: leave them.
  IF f.execution_source = 'ACARS_AGENT'
     AND public.flight_last_activity_at(f) < now() - make_interval(secs => (stale_h*3600)::double precision) THEN
    RETURN 'ACARS_STALE_TIMEOUT';
  END IF;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public.cr51_try_ts(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.flight_last_activity_at(public.flights) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stale_flight_reason(public.flights) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cr51_try_ts(text), public.flight_last_activity_at(public.flights),
  public.stale_flight_reason(public.flights) TO service_role;

-- 3) Sweep -----------------------------------------------------------------------------------------------------------------
-- p_dry_run => only lists what would happen (read-only). Each flight runs in its own subtransaction: one failure is
-- reported and skipped, the others proceed. Lock order matches ACARS (company, then flight); a company row that is busy
-- (ACARS call / dispatch in progress) is skipped and retried by the next run.
CREATE OR REPLACE FUNCTION public.cancel_stale_flights(p_limit integer DEFAULT NULL, p_dry_run boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  claims   text := current_setting('request.jwt.claims', true);
  batch    integer := least(1000, greatest(1, coalesce(p_limit, economy_number_or('stale_flight_sweep_batch', 200)::integer)));
  r        record;
  f        public.flights;
  owner_id uuid;
  reason   text;
  last_at  timestamptz;
  old      text;
  done     jsonb := '[]'::jsonb;
  failed   jsonb := '[]'::jsonb;
  skipped  integer := 0;
BEGIN
  -- Only pg_cron / SQL Editor / service_role. A signed-in player can never trigger it for other companies.
  IF coalesce(nullif(claims, '')::jsonb->>'role', '') IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'cancel_stale_flights is a server job';
  END IF;
  IF NOT p_dry_run
     AND coalesce((SELECT lower(value #>> '{}') FROM economy_config WHERE key = 'stale_flight_sweep_enabled'), 'true') IN ('false', '0') THEN
    RETURN jsonb_build_object('enabled', false);
  END IF;

  FOR r IN
    SELECT x.id, x.company_id, x.flight_number, x.status, public.stale_flight_reason(x) AS why,
           public.flight_last_activity_at(x) AS last_activity_at
      FROM public.flights x
     WHERE x.status IN ('DISPATCHED','EN_ROUTE','DIVERTED')
       AND public.stale_flight_reason(x) IS NOT NULL
     ORDER BY public.flight_last_activity_at(x), x.id
     LIMIT batch
  LOOP
    IF p_dry_run THEN
      done := done || jsonb_build_array(jsonb_build_object('flight_id', r.id, 'flight_number', r.flight_number,
        'status', r.status, 'reason', r.why, 'last_activity_at', r.last_activity_at));
      CONTINUE;
    END IF;

    BEGIN
      SELECT c.user_id INTO owner_id FROM public.companies c WHERE c.id = r.company_id FOR UPDATE SKIP LOCKED;
      IF NOT FOUND THEN skipped := skipped + 1; CONTINUE; END IF;

      SELECT * INTO f FROM public.flights WHERE id = r.id FOR UPDATE;
      reason := public.stale_flight_reason(f);           -- re-check: a position may have arrived meanwhile
      IF reason IS NULL THEN skipped := skipped + 1; CONTINUE; END IF;
      last_at := public.flight_last_activity_at(f);

      old := public.act_as(owner_id);                     -- existing owner path checks auth.uid()
      PERFORM public.cancel_test_flight(f.id);            -- with divert_state it runs cancel_continuation (back to DIVERTED)
      PERFORM set_config('request.jwt.claims', old, true);

      -- A continuation returns to DIVERTED with telemetry cleared; keep it that way (the divert flow owns that row).
      IF f.divert_state IS NULL THEN
      UPDATE public.flights
         SET telemetry = coalesce(telemetry, '{}'::jsonb) || jsonb_build_object(
               'auto_cancel_reason', reason, 'auto_cancelled_at', now(), 'last_activity_at', last_at)
               || CASE WHEN reason = 'DISPATCH_TIMEOUT'
                       THEN jsonb_build_object('recall_reason', 'DISPATCH_TIMEOUT', 'recalled_at', now())
                       ELSE '{}'::jsonb END
       WHERE id = f.id;
      END IF;

      done := done || jsonb_build_array(jsonb_build_object('flight_id', f.id, 'flight_number', f.flight_number,
        'from', f.status, 'to', (SELECT status FROM public.flights WHERE id = f.id), 'reason', reason,
        'last_activity_at', last_at));
    EXCEPTION WHEN others THEN
      failed := failed || jsonb_build_array(jsonb_build_object('flight_id', r.id, 'error', left(SQLERRM, 200)));
    END;
  END LOOP;

  PERFORM set_config('request.jwt.claims', coalesce(claims, ''), true);
  RETURN jsonb_build_object('dry_run', p_dry_run, 'handled', jsonb_array_length(done), 'skipped', skipped,
    'failed', jsonb_array_length(failed), 'flights', done, 'errors', failed);
END $$;

REVOKE ALL ON FUNCTION public.cancel_stale_flights(integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_stale_flights(integer, boolean) TO service_role;

COMMENT ON FUNCTION public.cancel_stale_flights(integer, boolean) IS
  'CR-51: pg_cron sweep. Cancels airborne/never-departed flights without ACARS activity (DIVERTED untouched) for stale_flight_cancel_hours through the existing owner cancel paths; refunds come from the existing idempotent triggers.';

-- 4) Index: the sweep reads only active flights ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_flights_cr51_active ON public.flights (created_at)
  WHERE status IN ('DISPATCHED','EN_ROUTE','DIVERTED');

-- 5) Schedule (cron.schedule with an existing name updates the job, so a re-run does not duplicate it) ----------------------
DO $$ BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.schedule('smoothsky-stale-flights', '*/15 * * * *', 'SELECT public.cancel_stale_flights()');
  ELSE
    RAISE NOTICE 'pg_cron not installed: run SELECT public.cancel_stale_flights(); manually or enable pg_cron';
  END IF;
END $$;

COMMIT;

-- Preview without changing anything (SQL Editor):
--   SELECT public.cancel_stale_flights(200, true);
-- First real run without waiting for the cron:
--   SELECT public.cancel_stale_flights();
-- Post-check (read-only):
--   SELECT jobname, schedule, command FROM cron.job WHERE jobname = 'smoothsky-stale-flights';
--   SELECT status, return_message, start_time FROM cron.job_run_details
--    WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'smoothsky-stale-flights') ORDER BY start_time DESC LIMIT 5;
--   SELECT id, flight_number, status, telemetry->>'auto_cancel_reason', telemetry->>'auto_cancelled_at'
--     FROM public.flights WHERE telemetry ? 'auto_cancel_reason' ORDER BY (telemetry->>'auto_cancelled_at') DESC LIMIT 20;
