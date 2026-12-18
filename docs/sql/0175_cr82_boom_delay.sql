-- CR-82: Production Boom is shared per airport, starts after a delay and needs a real delivery.
-- MANUAL, REPLAYABLE migration (not applied by the app). Requires 0084/0095 (boom, quotes), 0027 (cargo_capacity), 0146/0155 ledger CLAWBACK key.
--
-- Before: a completed Industry Match flight (even 1 kg) created a PRIVATE boom at the destination for 48 h, instantly.
-- Now:
--   * ONE boom per airport, visible to every pilot (traffic generator). Bonus applies to anyone flying matched exports FROM it.
--   * delay: starts_at = delivery + freight_boom_delay_hours (12), then lasts freight_boom_duration_hours (48).
--     A delivery while BUILDING changes nothing (no reset); while ACTIVE it extends to now()+duration; after expiry a new one starts.
--   * threshold: matched specialist kg delivered to the airport by ALL companies in the last freight_boom_window_hours (24)
--     must reach greatest(floor, least(pct x cargo_capacity, cap))  -> 100 .. 300 kg, so a hub accepts normal belly loads.
--   * bonus ceiling freight_boom_rate_bonus 0.25 -> 0.30 (only if still at the old default; admin tuning is kept).
--   * PIREP CLAWBACK of the source flight removes a boom that the remaining deliveries no longer justify.
-- Untouched: frozen quotes (flights.estimate), settled flights, company_ledger. The old private table company_industry_booms stays as history.
-- Rollback knobs (no code change): freight_boom_delay_hours = 0, freight_boom_min_kg_floor = 0, freight_boom_min_kg_pct = 0.
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.company_industry_booms') IS NULL THEN RAISE EXCEPTION '0175 needs 0084 (company_industry_booms)'; END IF;
  IF to_regprocedure('public.flight_quote_cargo(uuid,text)') IS NULL THEN RAISE EXCEPTION '0175 needs 0095 (flight_quote_cargo)'; END IF;
  IF to_regprocedure('public.cargo_capacity(text)') IS NULL THEN RAISE EXCEPTION '0175 needs cargo_capacity(text)'; END IF;
  IF to_regprocedure('public.economy_number_or(text,numeric)') IS NULL THEN RAISE EXCEPTION '0175 needs economy_number_or(text,numeric)'; END IF;
END $$;

-- 1) Settings -------------------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config(key,value,description) VALUES
 ('freight_boom_delay_hours','12','CR-82: hours between a qualifying delivery and the start of the Production Boom (0 = immediate).'),
 ('freight_boom_min_kg_pct','0.05','CR-82: boom threshold = this share of the airport cargo capacity (before the cap / floor).'),
 ('freight_boom_min_kg_cap','300','CR-82: upper limit of the boom threshold in kg, so hubs do not need huge loads.'),
 ('freight_boom_min_kg_floor','100','CR-82: lower limit of the boom threshold in kg (a few kg of GA cargo must not start a boom).'),
 ('freight_boom_window_hours','24','CR-82: matched specialist kg of ALL companies delivered within this window count towards the threshold.')
ON CONFLICT (key) DO NOTHING;
UPDATE public.economy_config SET value = '0.30'::jsonb WHERE key = 'freight_boom_rate_bonus' AND value = '0.25'::jsonb;

DO $bounds$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.economy_config'::regclass AND conname='boom_delay_config_bounds') THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT boom_delay_config_bounds CHECK (
      CASE WHEN key IN ('freight_boom_delay_hours','freight_boom_min_kg_pct','freight_boom_min_kg_cap','freight_boom_min_kg_floor','freight_boom_window_hours') THEN
        jsonb_typeof(value) = 'number' AND
        CASE key
          WHEN 'freight_boom_delay_hours'  THEN (value #>> '{}')::numeric BETWEEN 0 AND 72 AND mod((value #>> '{}')::numeric,1) = 0
          WHEN 'freight_boom_window_hours' THEN (value #>> '{}')::numeric BETWEEN 1 AND 168 AND mod((value #>> '{}')::numeric,1) = 0
          WHEN 'freight_boom_min_kg_pct'   THEN (value #>> '{}')::numeric BETWEEN 0 AND 0.5
          ELSE (value #>> '{}')::numeric BETWEEN 0 AND 5000 END
      ELSE true END
    );
  END IF;
END $bounds$;

-- 2) Tables (server-only; players read through airport_booms_public) ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.airport_industry_booms (
  airport_icao      text PRIMARY KEY REFERENCES public.airports(icao),
  starts_at         timestamptz NOT NULL,
  expires_at        timestamptz NOT NULL,
  source_flight_id  uuid,
  source_company_id uuid,
  category          text,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT airport_industry_booms_span CHECK (expires_at > starts_at)
);
CREATE INDEX IF NOT EXISTS airport_industry_booms_expires_idx ON public.airport_industry_booms (expires_at);
ALTER TABLE public.airport_industry_booms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.airport_industry_booms FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.airport_industry_booms TO service_role;

CREATE TABLE IF NOT EXISTS public.airport_boom_deliveries (
  flight_id    uuid PRIMARY KEY,
  airport_icao text NOT NULL,
  company_id   uuid NOT NULL,
  kg           numeric NOT NULL CHECK (kg > 0),
  category     text,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  voided       boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS airport_boom_deliveries_win_idx ON public.airport_boom_deliveries (airport_icao, delivered_at) WHERE NOT voided;
CREATE INDEX IF NOT EXISTS airport_boom_deliveries_at_idx  ON public.airport_boom_deliveries (delivered_at);
ALTER TABLE public.airport_boom_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.airport_boom_deliveries FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.airport_boom_deliveries TO service_role;

-- Boom that is running today keeps running (shared, active now) until its own expiry.
INSERT INTO public.airport_industry_booms (airport_icao, starts_at, expires_at, source_flight_id, source_company_id)
SELECT DISTINCT ON (b.airport_icao) b.airport_icao, now(), b.expires_at, b.source_flight_id, b.company_id
  FROM public.company_industry_booms b WHERE b.expires_at > now()
 ORDER BY b.airport_icao, b.expires_at DESC
ON CONFLICT (airport_icao) DO NOTHING;

-- 3) Helpers --------------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.airport_boom_active(p_icao text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM airport_industry_booms WHERE airport_icao = p_icao AND starts_at <= now() AND expires_at > now())
$$;

CREATE OR REPLACE FUNCTION public.airport_boom_threshold(p_icao text) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT greatest(economy_number_or('freight_boom_min_kg_floor', 100),
           least(economy_number_or('freight_boom_min_kg_pct', 0.05) * coalesce(cargo_capacity(p_icao), 0),
                 economy_number_or('freight_boom_min_kg_cap', 300)))
$$;

-- 4) Trigger: qualifying delivery (replaces the body of start_production_boom; the existing trigger on flights keeps calling it) ------
CREATE OR REPLACE FUNCTION public.start_production_boom() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE kg numeric; cat text; dest text; sum_kg numeric; thr numeric; b airport_industry_booms%ROWTYPE;
        dur interval; dly interval; win interval;
BEGIN
  IF NOT (NEW.status = 'COMPLETED' AND OLD.status IS DISTINCT FROM 'COMPLETED'
          AND coalesce((NEW.estimate->>'freight_match')::boolean, false)) THEN RETURN NEW; END IF;
  BEGIN                                                                   -- never block settlement
    kg := coalesce((NEW.estimate->'freight_load'->>'specialist_kg')::numeric, 0);
    IF kg <= 0 THEN RETURN NEW; END IF;
    dest := NEW.destination_icao;
    cat  := NEW.estimate->'freight_load'->>'category';
    PERFORM pg_advisory_xact_lock(hashtext('boom:' || dest));
    INSERT INTO airport_boom_deliveries(flight_id, airport_icao, company_id, kg, category)
    VALUES (NEW.id, dest, NEW.company_id, kg, cat) ON CONFLICT (flight_id) DO NOTHING;
    IF NOT FOUND THEN RETURN NEW; END IF;
    DELETE FROM airport_boom_deliveries WHERE delivered_at < now() - interval '14 days';
    win := make_interval(hours => economy_number_or('freight_boom_window_hours', 24)::int);
    dly := make_interval(hours => economy_number_or('freight_boom_delay_hours', 12)::int);
    dur := make_interval(hours => economy_number_or('freight_boom_duration_hours', 48)::int);
    SELECT coalesce(sum(d.kg), 0) INTO sum_kg FROM airport_boom_deliveries d
     WHERE d.airport_icao = dest AND NOT d.voided AND d.delivered_at > now() - win;
    thr := airport_boom_threshold(dest);
    IF sum_kg < thr THEN RETURN NEW; END IF;
    SELECT * INTO b FROM airport_industry_booms WHERE airport_icao = dest FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO airport_industry_booms(airport_icao, starts_at, expires_at, source_flight_id, source_company_id, category)
      VALUES (dest, now() + dly, now() + dly + dur, NEW.id, NEW.company_id, cat);
    ELSIF b.expires_at <= now() THEN
      UPDATE airport_industry_booms SET starts_at = now() + dly, expires_at = now() + dly + dur, source_flight_id = NEW.id,
             source_company_id = NEW.company_id, category = cat, updated_at = now() WHERE airport_icao = dest;
    ELSIF b.starts_at <= now() THEN                                       -- ACTIVE: refresh, never stack
      UPDATE airport_industry_booms SET expires_at = greatest(b.expires_at, now() + dur), source_flight_id = NEW.id,
             source_company_id = NEW.company_id, category = cat, updated_at = now() WHERE airport_icao = dest;
    END IF;                                                               -- BUILDING: nothing moves (no reset)
  EXCEPTION WHEN others THEN
    RAISE WARNING 'start_production_boom: %', SQLERRM;
  END;
  RETURN NEW;
END $$;

-- PIREP review CLAWBACK (0146) writes a FLIGHT_CLAWBACK ledger row with key flight:<id>:CLAWBACK -> void the delivery.
CREATE OR REPLACE FUNCTION public.airport_boom_void(p_flight uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE dest text; sum_kg numeric; b airport_industry_booms%ROWTYPE;
BEGIN
  SELECT airport_icao INTO dest FROM airport_boom_deliveries WHERE flight_id = p_flight AND NOT voided;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('boom:' || dest));
  UPDATE airport_boom_deliveries SET voided = true WHERE flight_id = p_flight;
  SELECT * INTO b FROM airport_industry_booms WHERE airport_icao = dest AND source_flight_id = p_flight FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;                                       -- a later delivery already carries the boom
  SELECT coalesce(sum(d.kg), 0) INTO sum_kg FROM airport_boom_deliveries d
   WHERE d.airport_icao = dest AND NOT d.voided
     AND d.delivered_at > now() - make_interval(hours => economy_number_or('freight_boom_window_hours', 24)::int);
  IF sum_kg < airport_boom_threshold(dest) THEN DELETE FROM airport_industry_booms WHERE airport_icao = dest; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.airport_boom_clawback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE fid uuid;
BEGIN
  BEGIN
    fid := substring(NEW.idempotency_key FROM 'flight:([0-9a-fA-F-]{36}):CLAWBACK')::uuid;
    IF fid IS NOT NULL THEN PERFORM public.airport_boom_void(fid); END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'airport_boom_clawback: %', SQLERRM;                    -- never block a ledger insert
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS airport_boom_clawback ON public.company_ledger;
CREATE TRIGGER airport_boom_clawback AFTER INSERT ON public.company_ledger
  FOR EACH ROW WHEN (NEW.entry_type = 'FLIGHT_CLAWBACK') EXECUTE FUNCTION public.airport_boom_clawback();

-- 5) Quotes read the shared, delayed boom (text patch of the live definitions; stops if the anchor is missing) ----------------------
DO $patch$
DECLARE d text; old_q constant text := 'EXISTS (SELECT 1 FROM public.company_industry_booms WHERE company_id=f.company_id AND airport_icao=f.location_icao AND expires_at>now())';
  old_l constant text := 'EXISTS (SELECT 1 FROM company_industry_booms WHERE company_id=NEW.company_id AND airport_icao=NEW.origin_icao AND expires_at>now())';
BEGIN
  d := pg_get_functiondef('public.flight_quote_cargo(uuid,text)'::regprocedure);
  IF position('airport_boom_active' IN d) = 0 THEN
    IF position(old_q IN d) = 0 THEN RAISE EXCEPTION '0175: boom anchor not found in flight_quote_cargo - send pg_get_functiondef to the architect'; END IF;
    EXECUTE replace(d, old_q, 'public.airport_boom_active(f.location_icao)');
  END IF;
  d := pg_get_functiondef('public.apply_freight_bonus()'::regprocedure);
  IF position('airport_boom_active' IN d) = 0 THEN
    IF position(old_l IN d) = 0 THEN RAISE NOTICE '0175: legacy apply_freight_bonus anchor not found - skipped (dead path after 0095)';
    ELSE EXECUTE replace(d, old_l, 'public.airport_boom_active(NEW.origin_icao)'); END IF;
  END IF;
END $patch$;

-- 6) Public read for the radar / Dispatch: <= 200 small rows, no company data ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.airport_booms_public()
RETURNS TABLE(icao text, name text, lat double precision, lon double precision, size integer,
              starts_at timestamptz, expires_at timestamptz, category text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT b.airport_icao, left(a.name, 40), a.lat::double precision, a.lon::double precision, a.size::integer,
         b.starts_at, b.expires_at, b.category
    FROM airport_industry_booms b JOIN airports a ON a.icao = b.airport_icao
   WHERE b.expires_at > now() AND auth.uid() IS NOT NULL
   ORDER BY b.starts_at, b.airport_icao LIMIT 200
$$;

REVOKE ALL ON FUNCTION public.airport_boom_active(text), public.airport_boom_threshold(text), public.start_production_boom(),
  public.airport_boom_void(uuid), public.airport_boom_clawback(), public.airport_booms_public() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.airport_boom_active(text), public.airport_boom_threshold(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.airport_booms_public() TO authenticated, service_role;
COMMIT;
