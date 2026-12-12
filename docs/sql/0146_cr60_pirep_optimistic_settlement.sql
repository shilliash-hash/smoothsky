-- =====================================================================================================================
-- 0146 · CR-60 — Optimistic PIREP settlement + PIREP audit in Admin
-- =====================================================================================================================
-- Run manually in the Supabase SQL Editor (PROD) as ONE script. Replayable: running it again changes nothing.
-- Requires 0145 (CR-59b) on PROD. Before running, check the md5 of acars_pirep (PROD_weryfikacja_readonly.sql, Q1):
-- the script refuses to replace a function whose live definition differs from the repository one (CRLF vs LF ignored).
--
-- What changes
--   1. acars_pirep: IMPLAUSIBLE_LOW_FUEL_BURN no longer cancels by default. The flight is settled (COMPLETED) and gets
--      a soft flag in telemetry.review_flags (LOW_FUEL_BURN / LOW_FUEL_BURN_AFTER_RESUME) plus telemetry.tracking_evidence.
--      Hard cancel (CANCELLED) only with evident abuse in the same flight:
--        - GPS speed/teleport evidence: gps_speed_violations > 0 or a TIME_ACCELERATION_DETECTED / TELEMETRY_GAP_EXCEEDED flag,
--        - fuel added in flight (ILLEGAL_REFUEL_IN_FLIGHT),
--        - tracked GPS distance under 50% of the route,
--        - a repeat: the same pilot already has >= pirep_soft_flag_limit open low-burn flags in pirep_soft_flag_window_days.
--      Burn evidence also counts the tank delta (fuel at departure check − last observed fuel), so a resume that resets the
--      client counter no longer looks like zero burn. Mean-speed TIME_ACCELERATION_DETECTED at PIREP stays a hard cancel.
--   2. Every PIREP response states status, cancellation_reason, review_flags (codes only, no thresholds) and message.
--   3. pirep_reviews: a small queue (one row per flagged / ACARS-cancelled flight) filled by a deferred status trigger,
--      backfilled for the last 60 days. Admin reads it through admin_pirep_review_list (keyset, 30 rows, light projection).
--   4. admin_pirep_review_action (admin only, SECURITY DEFINER, idempotent):
--        DISMISS  — COMPLETED + flagged: flags move to review_dismissed_flags, no money moves.
--        CLAWBACK — COMPLETED + flagged: revenue of the flight is taken back (FLIGHT_CLAWBACK), the pilot's commission /
--                   personal payout is returned from the pilot wallet as far as the wallet allows. Company cash may go
--                   negative (existing debt/recovery rules); the uncovered pilot part is recorded as shortfall.
--        OVERRIDE — CANCELLED by ACARS: settles from the FROZEN quote (no re-quote), posts ledger entries with own keys,
--                   sets COMPLETED so the usual completion triggers (pilot split, airframe hours, wear, career) run once.
--        CONFIRM  — CANCELLED by ACARS: the admin keeps the cancellation (closes the queue item).
--      Frozen quotes and earlier ledger entries are never rewritten; corrections are new ledger entries.
-- Not changed: reputation (one event per flight, CR-55), Discord feed rules (flagged / ACARS-cancelled flights are not
-- published; a dismissal inside the 30-minute feed delay lets the entry go out, later it stays dropped), airlift credit.
-- Rollback: re-run the acars_pirep definition from the CR-60 report (PRE-0146) — the queue and admin functions can stay.
-- =====================================================================================================================

BEGIN;

-- 0) Guard: replace acars_pirep only over the known pre-0146 definition (or our own) -----------------------------------
DO $$
-- Line endings do not count: on PROD the body is stored with CRLF (md5 3e48966e… raw = 1d299a60… after CRLF → LF).
DECLARE d text := replace(pg_get_functiondef('public.acars_pirep(text,jsonb)'::regprocedure), E'\r\n', E'\n');
BEGIN
  IF position('CR-60' IN d) = 0 AND md5(d) <> '1d299a6035e939e0db16655ad3e41b9a' THEN
    RAISE EXCEPTION 'CR-60: live acars_pirep differs from the repository version (md5 %). Send the PROD definition before running 0146.', md5(d);
  END IF;
END $$;

-- 1) Settings ---------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config(key, value, description) VALUES
 ('pirep_soft_flag_limit', '3'::jsonb, 'CR-60: open low fuel burn flags per pilot within the window before the next one is cancelled instead of settled.'),
 ('pirep_soft_flag_window_days', '7'::jsonb, 'CR-60: window (days) for counting open low fuel burn flags.')
ON CONFLICT (key) DO NOTHING;

-- 2) Ledger entry type ------------------------------------------------------------------------------------------------
DO $$
DECLARE d text; types text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'company_ledger_entry_type_check' AND conrelid = 'public.company_ledger'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'CR-60: company_ledger_entry_type_check missing'; END IF;
  IF position('FLIGHT_CLAWBACK' IN d) > 0 THEN RETURN; END IF;
  SELECT array_agg(DISTINCT t) INTO types FROM (
    SELECT m[1] AS t FROM regexp_matches(d, '''([A-Z0-9_]+)''', 'g') m
    UNION
    SELECT trim(x) AS t FROM regexp_matches(d, '\{([A-Z0-9_,]+)\}', 'g') b, regexp_split_to_table(b[1], ',') x
  ) s WHERE t <> '';
  IF coalesce(array_length(types, 1), 0) < 10 THEN RAISE EXCEPTION 'CR-60: could not parse the live ledger constraint: %', d; END IF;
  types := types || ARRAY['FLIGHT_CLAWBACK'];
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))', types);
END $$;

-- 3) Review queue (server-only: RLS on, no policies; read via admin_pirep_review_list) --------------------------------
CREATE TABLE IF NOT EXISTS public.pirep_reviews (
  flight_id    uuid PRIMARY KEY REFERENCES public.flights(id) ON DELETE CASCADE,
  company_id   uuid NOT NULL,
  operator_id  uuid,
  kind         text NOT NULL CHECK (kind IN ('FLAGGED','CANCELLED')),
  codes        text[] NOT NULL DEFAULT '{}',
  state        text NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN','DISMISSED','CLAWED_BACK','OVERRIDDEN','CONFIRMED')),
  flagged_at   timestamptz NOT NULL DEFAULT now(),
  reviewed_at  timestamptz,
  reviewed_by  uuid,
  note         text,
  amount       numeric(14,2),
  details      jsonb
);
ALTER TABLE public.pirep_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pirep_reviews FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS pirep_reviews_recent ON public.pirep_reviews (flagged_at DESC, flight_id DESC);
CREATE INDEX IF NOT EXISTS pirep_reviews_open ON public.pirep_reviews (flagged_at DESC, flight_id DESC) WHERE state = 'OPEN';
CREATE INDEX IF NOT EXISTS pirep_reviews_operator_open ON public.pirep_reviews (operator_id, flagged_at DESC) WHERE state = 'OPEN' AND kind = 'FLAGGED';

-- 4) Helpers ----------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pirep_flag_codes(t jsonb)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT coalesce(array_agg(DISTINCT x->>'code' ORDER BY x->>'code') FILTER (WHERE x->>'code' IS NOT NULL), '{}')
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t->'review_flags') = 'array' THEN t->'review_flags' ELSE '[]'::jsonb END) x
$$;

CREATE OR REPLACE FUNCTION public.pirep_reason_text(p_reason text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE p_reason
    WHEN 'IMPLAUSIBLE_LOW_FUEL_BURN' THEN 'implausibly low fuel burn together with GPS / refuel anomalies'
    WHEN 'TIME_ACCELERATION_DETECTED' THEN 'average ground speed above the aircraft limit (time acceleration)'
    ELSE coalesce(p_reason, 'unknown reason') END
$$;

-- Queue filler: deferred, so it sees the final telemetry of the transaction (acars_invalidate writes status first).
CREATE OR REPLACE FUNCTION public.pirep_review_enqueue(p_flight uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f flights%ROWTYPE; codes text[];
BEGIN
  SELECT * INTO f FROM flights WHERE id = p_flight;
  IF NOT FOUND OR f.execution_source <> 'ACARS_AGENT' THEN RETURN; END IF;
  codes := pirep_flag_codes(f.telemetry);
  IF f.status = 'CANCELLED' AND f.telemetry ? 'cancellation_reason' THEN
    INSERT INTO pirep_reviews(flight_id, company_id, operator_id, kind, codes, flagged_at)
    VALUES (f.id, f.company_id, f.operator_id, 'CANCELLED', codes, coalesce((f.telemetry->>'cancelled_at')::timestamptz, now()))
    ON CONFLICT (flight_id) DO NOTHING;
  ELSIF f.status = 'COMPLETED' AND cardinality(codes) > 0 THEN
    INSERT INTO pirep_reviews(flight_id, company_id, operator_id, kind, codes, flagged_at)
    VALUES (f.id, f.company_id, f.operator_id, 'FLAGGED', codes, coalesce(f.completed_at, now()))
    ON CONFLICT (flight_id) DO NOTHING;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.pirep_review_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  BEGIN
    PERFORM public.pirep_review_enqueue(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pirep_review_enqueue(%) failed: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS z_pirep_review ON public.flights;
CREATE CONSTRAINT TRIGGER z_pirep_review AFTER UPDATE OF status ON public.flights
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.status IN ('COMPLETED','CANCELLED') AND OLD.status IS DISTINCT FROM NEW.status AND NEW.execution_source = 'ACARS_AGENT')
  EXECUTE FUNCTION public.pirep_review_trigger();

-- PIREP response: explicit outcome for the client (codes only: thresholds are not sent to the client).
CREATE OR REPLACE FUNCTION public.acars_pirep_outcome(p_flight uuid, p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f flights%ROWTYPE; codes text[]; reason text; msg text;
BEGIN
  SELECT * INTO f FROM flights WHERE id = p_flight;
  codes := pirep_flag_codes(f.telemetry);
  reason := CASE WHEN f.status = 'CANCELLED' THEN f.telemetry->>'cancellation_reason' END;
  msg := CASE
    WHEN f.status = 'CANCELLED' THEN 'Flight cancelled: ' || pirep_reason_text(reason)
    WHEN f.status = 'DIVERTED' THEN 'Landing recorded as a diversion to ' || coalesce(p_result->>'airport', '?') || ' — continue or abandon on the website'
    WHEN cardinality(codes) > 0 THEN 'Flight settled (flagged for routine review)'
    ELSE 'Flight settled' END;
  RETURN coalesce(p_result, '{}'::jsonb) || jsonb_build_object(
    'ok', f.status IN ('COMPLETED','DIVERTED'),
    'status', f.status,
    'cancellation_reason', reason,
    'review_flags', to_jsonb(codes),
    'flagged', cardinality(codes) > 0,
    'message', msg,
    'flight_id', f.id,
    'flight_number', f.flight_number);
END $$;

REVOKE ALL ON FUNCTION public.pirep_flag_codes(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pirep_review_enqueue(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pirep_review_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.acars_pirep_outcome(uuid, jsonb) FROM PUBLIC, anon, authenticated;

-- 5) acars_pirep (CR-60) ----------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acars_pirep(p_key text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
-- CR-60 (0146): optimistic settlement; soft LOW_FUEL_BURN flags, hard cancel only with evident abuse.
DECLARE uid uuid:=acars_pilot(p_key); f flights; burn numeric; cap numeric; wall numeric; live jsonb; b airports; landed text; gps_lat double precision; gps_lon double precision; hours numeric; used numeric; raw_burn numeric; cruise numeric; base_distance numeric; real_hours numeric; mean_limit numeric; o airports;
  tracked numeric; tank_burn numeric; dep_fuel numeric; end_fuel numeric; prior text[]; evidence jsonb; hard text; open_flags int; flag_limit int; flag_days numeric; resumed boolean; result jsonb;
BEGIN
 PERFORM 1 FROM companies c WHERE c.id IN (SELECT company_id FROM flights WHERE pilot_id=uid AND status='EN_ROUTE' UNION SELECT id FROM companies WHERE user_id=uid) ORDER BY c.id FOR UPDATE;
 SELECT x.* INTO f FROM flights x JOIN companies c ON c.id=x.company_id WHERE (c.user_id=uid OR x.pilot_id=uid) AND x.status='EN_ROUTE' AND x.execution_source='ACARS_AGENT' FOR UPDATE OF x;
 IF NOT FOUND THEN RAISE EXCEPTION 'No ACARS flight en route or PIREP already received' USING ERRCODE='P0409'; END IF;
 SELECT t.fuel_burn_gph,t.fuel_capacity_gal,t.cruise_kts INTO burn,cap,cruise FROM fleet_aircraft a JOIN aircraft_types t ON t.id=a.aircraft_type_id WHERE a.id=f.aircraft_id;
 hours:=(p->>'flight_time_hours')::numeric; used:=(p->>'fuel_used_gal')::numeric;
 IF hours IS NULL OR used IS NULL OR hours<0 OR used<0 OR hours::text IN ('NaN','Infinity','-Infinity') OR used::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid PIREP values'; END IF;
 wall:=extract(epoch FROM now()-f.departed_at)/3600;
 IF hours>wall+0.25 THEN RAISE EXCEPTION 'Implausible flight time: longer than time since departure' USING ERRCODE='P0422'; END IF;
 IF used>cap*1.05 OR used>burn*greatest(hours,0.1)*2.5+20 THEN RAISE EXCEPTION 'Implausible fuel used for this flight time' USING ERRCODE='P0422'; END IF;
 live:=f.telemetry->'live';
 IF live IS NULL OR coalesce(live->>'phase','') NOT IN ('LANDING','TAXI_IN','PARKED') OR coalesce((live->>'ground_speed_kt')::numeric,999)>60 OR (live->>'received_at')::timestamptz IS NULL OR now()-(live->>'received_at')::timestamptz>interval '2 minutes' THEN RAISE EXCEPTION 'Fresh landing position required before PIREP' USING ERRCODE='P0422'; END IF;
 gps_lat:=(live->>'lat')::double precision; gps_lon:=(live->>'lon')::double precision;
 IF gps_lat IS NULL OR gps_lon IS NULL OR abs(gps_lat)>90 OR abs(gps_lon)>180 THEN RAISE EXCEPTION 'Invalid landing position'; END IF;
 SELECT * INTO b FROM airports WHERE icao=f.destination_icao AND airport_distance_nm(gps_lat,gps_lon,airports.lat,airports.lon)<=3;
 IF NOT FOUND THEN SELECT * INTO b FROM airports WHERE airports.lat BETWEEN gps_lat-0.06 AND gps_lat+0.06 AND airport_distance_nm(gps_lat,gps_lon,airports.lat,airports.lon)<=3 ORDER BY airport_distance_nm(gps_lat,gps_lon,airports.lat,airports.lon),icao LIMIT 1; END IF;
 IF b.icao IS NULL THEN RAISE EXCEPTION 'Landing position is not near a known airport' USING ERRCODE='P0422'; END IF;
 landed:=b.icao;
 SELECT * INTO o FROM airports WHERE icao=f.origin_icao;
 base_distance:=airport_distance_nm(o.lat,o.lon,b.lat,b.lon);
 IF base_distance IS NULL THEN RAISE EXCEPTION 'Invalid route reference'; END IF;
 real_hours:=extract(epoch FROM now()-coalesce((f.telemetry->>'gps_airborne_at')::timestamptz,f.departed_at))/3600;
 mean_limit:=least(720,greatest(200,cruise*1.50));
 IF real_hours IS NULL OR real_hours<=0 OR base_distance/real_hours>mean_limit THEN
  RETURN acars_pirep_outcome(f.id, acars_invalidate(f,'TIME_ACCELERATION_DETECTED',jsonb_build_object('distance_nm',base_distance,'real_hours',real_hours,'limit_kt',mean_limit)));
 END IF;
 tracked:=coalesce((f.telemetry->>'tracked_distance_nm')::numeric,0);
 IF f.acars_tracking_required AND base_distance>30 AND tracked+0.000001<base_distance*0.80 THEN
  RAISE EXCEPTION 'Flight rejected: insufficient continuous ACARS tracking coverage' USING ERRCODE='P0422';
 END IF;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',(SELECT user_id FROM companies WHERE id=f.company_id),'role','authenticated')::text,true);
 -- Raw burn before the billing floor; reconnect cannot erase server burn. CR-60: the tank delta since the departure
 -- fuel check is evidence too (a resumed client counter restarts at 0; the tanks do not).
 dep_fuel:=(f.telemetry->>'departure_observed_fuel_gal')::numeric;
 end_fuel:=coalesce(f.last_observed_fuel_gal,(live->>'fuel_gal')::numeric);
 tank_burn:=CASE WHEN dep_fuel IS NOT NULL AND end_fuel IS NOT NULL THEN greatest(0,dep_fuel-end_fuel) ELSE 0 END;
 raw_burn:=greatest(used,coalesce(f.cumulative_fuel_used_gal,0),tank_burn);
 IF hours>=0.6 AND raw_burn<burn*hours*0.35 THEN
  prior:=pirep_flag_codes(f.telemetry);
  resumed:=f.telemetry ? 'gps_reconnect_at';
  flag_limit:=coalesce((SELECT (value #>> '{}')::int FROM economy_config WHERE key='pirep_soft_flag_limit'),3);
  flag_days:=coalesce((SELECT (value #>> '{}')::numeric FROM economy_config WHERE key='pirep_soft_flag_window_days'),7);
  SELECT count(*) INTO open_flags FROM pirep_reviews r
   WHERE r.operator_id=coalesce(f.operator_id,uid) AND r.state='OPEN' AND r.kind='FLAGGED'
     AND r.flagged_at>now()-make_interval(secs=>(flag_days*86400)::double precision)
     AND r.codes && ARRAY['LOW_FUEL_BURN','LOW_FUEL_BURN_AFTER_RESUME'];
  hard:=CASE
    WHEN coalesce((f.telemetry->>'gps_speed_violations')::int,0)>0 OR prior && ARRAY['TIME_ACCELERATION_DETECTED','TELEMETRY_GAP_EXCEEDED'] THEN 'GPS_SPEED_EVIDENCE'
    WHEN prior && ARRAY['ILLEGAL_REFUEL_IN_FLIGHT'] THEN 'REFUEL_IN_FLIGHT'
    WHEN base_distance>30 AND tracked<base_distance*0.50 THEN 'NO_TRACKED_DISTANCE'
    WHEN open_flags>=flag_limit THEN 'REPEATED_LOW_BURN'
  END;
  evidence:=jsonb_build_object('actual_burn_gal',raw_burn,'pirep_fuel_used_gal',used,'server_burn_gal',coalesce(f.cumulative_fuel_used_gal,0),
    'tank_burn_gal',tank_burn,'flight_time_hours',hours,'catalogue_burn_gph',burn,'threshold_gal',round(burn*hours*0.35,1),
    'tracked_distance_nm',round(tracked,1),'route_distance_nm',round(base_distance,1),'resumed',resumed,
    'gps_speed_violations',coalesce((f.telemetry->>'gps_speed_violations')::int,0),'prior_flags',to_jsonb(prior),'open_low_burn_flags',open_flags);
  IF hard IS NOT NULL THEN
   RETURN acars_pirep_outcome(f.id, public.acars_invalidate(f,'IMPLAUSIBLE_LOW_FUEL_BURN',evidence||jsonb_build_object('hard_reason',hard)));
  END IF;
  -- Soft flag written before settlement: settle_flight re-reads the row and keeps it; the completion triggers see it.
  UPDATE flights SET telemetry=coalesce(telemetry,'{}'::jsonb)||jsonb_build_object(
    'review_flags',CASE WHEN jsonb_typeof(telemetry->'review_flags')='array' THEN telemetry->'review_flags' ELSE '[]'::jsonb END
      ||jsonb_build_array(jsonb_build_object('code',CASE WHEN resumed THEN 'LOW_FUEL_BURN_AFTER_RESUME' ELSE 'LOW_FUEL_BURN' END,'at',now())||evidence),
    'tracking_evidence',evidence) WHERE id=f.id;
 END IF;
 PERFORM set_config('smoothsky.acars_settlement',f.id::text,true);
 result:=settle_flight(f.id,jsonb_build_object('landing_icao',landed,'pirep',p||jsonb_build_object('received_at',now()),'fuel_used_gal',p->'fuel_used_gal','landing_rate_fpm',p->'landing_rate_fpm'));
 RETURN acars_pirep_outcome(f.id, result);
END $function$;

-- 6) Admin: list (keyset, light projection; called only when the PIREPs tab is open) --------------------------------
CREATE OR REPLACE FUNCTION public.admin_pirep_review_list(p_scope text DEFAULT 'open', p_before_at timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL, p_limit int DEFAULT 30)
RETURNS TABLE (
  flight_id uuid, flight_number text, status text, kind text, state text, codes text[], flagged_at timestamptz,
  origin_icao text, destination_icao text, departed_at timestamptz, completed_at timestamptz,
  company_name text, company_icao text, pilot_callsign text, pilot_mode text,
  cancellation_reason text, tracking_evidence jsonb, tracked_distance_nm numeric, distance_nm numeric,
  settled_revenue numeric, settled_net numeric, estimate_net numeric,
  reviewed_at timestamptz, note text, amount numeric, details jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT r.flight_id, f.flight_number, f.status, r.kind, r.state, r.codes, r.flagged_at,
         f.origin_icao, f.destination_icao, f.departed_at, f.completed_at,
         c.name, c.icao_code, pr.callsign, f.pilot_mode,
         f.telemetry->>'cancellation_reason',
         coalesce(f.telemetry->'tracking_evidence', '{}'::jsonb) - 'prior_flags',
         round((f.telemetry->>'tracked_distance_nm')::numeric, 1), f.distance_nm,
         (f.settlement->>'revenue')::numeric, (f.settlement->>'net')::numeric, (f.estimate->>'net')::numeric,
         r.reviewed_at, r.note, r.amount, r.details
    FROM (SELECT * FROM pirep_reviews x
           WHERE (p_scope = 'all' OR x.state = 'OPEN')
             AND (p_before_at IS NULL OR (x.flagged_at, x.flight_id) < (p_before_at, p_before_id))
           ORDER BY x.flagged_at DESC, x.flight_id DESC
           LIMIT least(greatest(coalesce(p_limit, 30), 1), 50)) r
    JOIN flights f ON f.id = r.flight_id
    JOIN companies c ON c.id = f.company_id
    LEFT JOIN profiles pr ON pr.id = coalesce(f.operator_id, f.pilot_id, c.user_id)
   ORDER BY r.flagged_at DESC, r.flight_id DESC;
END $$;
REVOKE ALL ON FUNCTION public.admin_pirep_review_list(text, timestamptz, uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_pirep_review_list(text, timestamptz, uuid, int) TO authenticated;

-- 7) Admin: actions (one atomic, idempotent entry point) --------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_pirep_review_action(p_flight uuid, p_action text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE admin_id uuid := auth.uid(); r pirep_reviews%ROWTYPE; f flights%ROWTYPE; co companies%ROWTYPE; q jsonb; item record;
  label text; reg text; rev numeric := 0; cap numeric := 0; take numeric := 0; wallet numeric; new_state text; amt numeric; stamp jsonb;
  old_claims text; bal numeric; v_note text := nullif(left(trim(coalesce(p_note, '')), 500), '');
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  IF p_action NOT IN ('DISMISS','CLAWBACK','OVERRIDE','CONFIRM') THEN RAISE EXCEPTION 'Unknown action %', p_action; END IF;
  -- Lock order like settlement: company row, flight row, queue row.
  SELECT c.* INTO co FROM companies c JOIN flights x ON x.company_id = c.id WHERE x.id = p_flight FOR UPDATE OF c;
  IF NOT FOUND THEN RAISE EXCEPTION 'Flight not found'; END IF;
  SELECT * INTO f FROM flights WHERE id = p_flight FOR UPDATE;
  SELECT * INTO r FROM pirep_reviews WHERE flight_id = p_flight FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This flight is not in the PIREP review queue'; END IF;
  IF r.state <> 'OPEN' THEN
    RETURN jsonb_build_object('ok', true, 'already', true, 'state', r.state, 'amount', r.amount);   -- idempotent repeat
  END IF;
  -- Ledger helpers (company_balance) read as the owner: post as the owner, restore the admin identity at the end.
  old_claims := act_as(co.user_id);
  label := f.flight_number || ' · ' || coalesce((SELECT registration FROM fleet_aircraft WHERE id = f.aircraft_id), '—') || ' · ' || f.origin_icao || ' → ' || f.destination_icao;
  stamp := jsonb_build_object('by', admin_id, 'at', now(), 'note', v_note);

  IF p_action IN ('DISMISS','CLAWBACK') AND NOT (r.kind = 'FLAGGED' AND f.status = 'COMPLETED') THEN
    RAISE EXCEPTION '% needs a settled (COMPLETED) flagged flight', p_action;
  END IF;
  IF p_action IN ('OVERRIDE','CONFIRM') AND NOT (r.kind = 'CANCELLED' AND f.status = 'CANCELLED') THEN
    RAISE EXCEPTION '% needs a flight cancelled by ACARS validation', p_action;
  END IF;

  IF p_action = 'DISMISS' THEN
    new_state := 'DISMISSED';
    UPDATE flights SET telemetry = telemetry || jsonb_build_object(
        'review_flags', '[]'::jsonb,
        'review_dismissed_flags', coalesce(telemetry->'review_dismissed_flags', '[]'::jsonb) || coalesce(telemetry->'review_flags', '[]'::jsonb),
        'review', stamp || jsonb_build_object('state', new_state))
     WHERE id = f.id;

  ELSIF p_action = 'CONFIRM' THEN
    new_state := 'CONFIRMED';
    UPDATE flights SET telemetry = telemetry || jsonb_build_object('review', stamp || jsonb_build_object('state', new_state)) WHERE id = f.id;

  ELSIF p_action = 'CLAWBACK' THEN
    new_state := 'CLAWED_BACK';
    -- Revenue of this flight (settlement entries only; costs stay where they are).
    SELECT coalesce(sum(l.company_delta), 0) INTO rev FROM company_ledger l
     WHERE l.company_id = f.company_id AND l.reference = f.id::text AND l.company_delta > 0
       AND l.entry_type IN ('TICKET_REVENUE','PASSENGER_TIP');
    IF rev > 0 THEN
      PERFORM company_post(f.company_id, 'FLIGHT_CLAWBACK', 'PASSENGER_REVENUE', 'COMPANY_CASH', -rev,
        'Clawback (PIREP review) – ' || label, f.id::text, 'flight:' || f.id || ':CLAWBACK');
    END IF;
    -- Pilot money from this flight goes back through the company, as far as the wallet allows (wallet cannot go < 0).
    IF f.pilot_id IS NOT NULL THEN
      SELECT coalesce(-sum(l.company_delta), 0) INTO cap FROM company_ledger l
       WHERE l.company_id = f.company_id AND l.reference = f.id::text
         AND l.entry_type = CASE WHEN f.pilot_mode = 'PERSONAL' THEN 'PERSONAL_PAYOUT' ELSE 'PILOT_COMMISSION' END;
      IF f.pilot_mode = 'PERSONAL' THEN cap := least(cap, rev); END IF;
      wallet := greatest(pilot_balance(f.pilot_id), 0);
      take := greatest(least(cap, wallet), 0);
      IF take > 0 THEN
        PERFORM pilot_post(f.pilot_id, 'FLIGHT_CLAWBACK', -take, 'Clawback (PIREP review) – ' || label);
        PERFORM company_post(f.company_id, 'FLIGHT_CLAWBACK', 'COMPANY_CASH', 'CREW_EXPENSE', take,
          'Clawback – pilot share returned – ' || label, f.id::text, 'flight:' || f.id || ':CLAWBACK_PILOT');
      END IF;
    END IF;
    amt := rev - take;
    UPDATE flights SET telemetry = telemetry || jsonb_build_object('review', stamp || jsonb_build_object(
        'state', new_state, 'revenue_clawed', rev, 'pilot_returned', take, 'pilot_shortfall', greatest(cap - take, 0)))
     WHERE id = f.id;
    UPDATE pirep_reviews SET details = jsonb_build_object('revenue_clawed', rev, 'pilot_returned', take, 'pilot_shortfall', greatest(cap - take, 0),
        'balance_after', company_balance(f.company_id)) WHERE flight_id = f.id;

  ELSE -- OVERRIDE
    new_state := 'OVERRIDDEN';
    IF f.divert_state IS NOT NULL OR f.estimate ? 'coop_leg_id' OR EXISTS (SELECT 1 FROM special_missions WHERE flight_id = f.id) THEN
      RAISE EXCEPTION 'Override is not available for diverted, co-op relay or mission flights — settle those by hand';
    END IF;
    -- Same billing as settle_flight, from the FROZEN quote and the server fuel evidence (no re-quote).
    q := flight_fuel_billing(f.estimate, 'ACARS_AGENT', jsonb_build_object(
      'fuel_used_gal', coalesce((f.telemetry->'tracking_evidence'->>'actual_burn_gal')::numeric, f.cumulative_fuel_used_gal, 0),
      'cumulative_fuel_used_gal', f.cumulative_fuel_used_gal,
      'final_fuel_gal', coalesce(f.last_observed_fuel_gal, (f.telemetry->'live'->>'fuel_gal')::numeric),
      'departure_target_fuel_gal', coalesce((f.estimate->>'target_fuel_gal')::numeric, (f.estimate->'weight_budget'->>'planned_fuel_gal')::numeric)));
    reg := coalesce((SELECT registration FROM fleet_aircraft WHERE id = f.aircraft_id), '—');
    -- Fuel is always posted as cash here: the cancel already refunded any tank uplift (FUEL_REFUND) and tanks stay as they are.
    FOR item IN SELECT * FROM (VALUES
        ('TICKET_REVENUE','COMPANY_CASH','PASSENGER_REVENUE', (q->>'revenue')::numeric),
        ('FUEL_EXPENSE','FUEL_EXPENSE','COMPANY_CASH', -coalesce((q->>'fuel_cost')::numeric, 0)),
        ('AIRPORT_FEES','AIRPORT_EXPENSE','COMPANY_CASH', -coalesce((q->>'landing_fee')::numeric, 0)),
        ('HANDLING_FEES','HANDLING_EXPENSE','COMPANY_CASH', -coalesce((q->>'handling_fee')::numeric, 0)),
        ('MAINTENANCE_RESERVE','MAINTENANCE_EXPENSE','COMPANY_CASH', -coalesce((q->>'maintenance')::numeric, 0)),
        ('LEASE_INSURANCE','INSURANCE_EXPENSE','COMPANY_CASH', -coalesce((q->>'lease_insurance')::numeric, 0))) AS v(kind, debit, credit, change)
    LOOP
      IF coalesce(item.change, 0) = 0 THEN CONTINUE; END IF;
      PERFORM company_post(f.company_id, item.kind, item.debit, item.credit, round(item.change, 2),
        'Override settlement – ' || item.kind || ' – ' || f.flight_number || ' · ' || reg || ' · ' || f.origin_icao || ' → ' || f.destination_icao,
        f.id::text, 'flight:' || f.id || ':OVERRIDE:' || item.kind);
    END LOOP;
    amt := round((q->>'revenue')::numeric - coalesce((q->>'fuel_cost')::numeric, 0) - coalesce((q->>'landing_fee')::numeric, 0)
                 - coalesce((q->>'handling_fee')::numeric, 0) - coalesce((q->>'maintenance')::numeric, 0) - coalesce((q->>'lease_insurance')::numeric, 0), 2);
    q := q || jsonb_build_object('net', amt, 'balance_after', company_balance(f.company_id),
                                 'override', stamp || jsonb_build_object('cancellation_reason', f.telemetry->>'cancellation_reason'));
    -- Completion triggers (pilot split, airframe hours, wear, career fact) run once with the owner as caller, like settlement.
    UPDATE flights SET status = 'COMPLETED', completed_at = now(), settlement = q,
           telemetry = telemetry || jsonb_build_object('review', stamp || jsonb_build_object('state', new_state))
     WHERE id = f.id;
  END IF;

  UPDATE pirep_reviews SET state = new_state, reviewed_at = now(), reviewed_by = admin_id, note = v_note,
         amount = CASE WHEN p_action = 'CLAWBACK' THEN amt WHEN p_action = 'OVERRIDE' THEN amt END
   WHERE flight_id = f.id;
  bal := company_balance(f.company_id);
  PERFORM set_config('request.jwt.claims', old_claims, true);
  RETURN jsonb_build_object('ok', true, 'state', new_state, 'amount', amt, 'balance_after', bal);
END $$;
REVOKE ALL ON FUNCTION public.admin_pirep_review_action(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_pirep_review_action(uuid, text, text) TO authenticated;

-- 8) Backfill (last 60 days; one-time pass, replay-safe) --------------------------------------------------------------
INSERT INTO public.pirep_reviews(flight_id, company_id, operator_id, kind, codes, flagged_at)
SELECT f.id, f.company_id, f.operator_id,
       CASE WHEN f.status = 'CANCELLED' THEN 'CANCELLED' ELSE 'FLAGGED' END,
       public.pirep_flag_codes(f.telemetry),
       CASE WHEN f.status = 'CANCELLED' THEN coalesce((f.telemetry->>'cancelled_at')::timestamptz, f.created_at) ELSE coalesce(f.completed_at, f.created_at) END
  FROM public.flights f
 WHERE f.created_at > now() - interval '60 days' AND f.execution_source = 'ACARS_AGENT'
   AND ((f.status = 'CANCELLED' AND f.telemetry ? 'cancellation_reason')
     OR (f.status = 'COMPLETED' AND cardinality(public.pirep_flag_codes(f.telemetry)) > 0))
ON CONFLICT (flight_id) DO NOTHING;

COMMIT;
