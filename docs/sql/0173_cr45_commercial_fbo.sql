-- 0173 · CR-45 · Commercial FBO tiers: the host earns a concession on rival traffic at its airport
-- Manual, replayable migration (Supabase SQL Editor, whole file, one transaction). A second run changes nothing.
-- Requires on the target database: 0172 (CR-80 SC flow guard), 0051 (fob_weekly_cost with size multiplier), 0129 (CR-46
-- decommission columns), 0138 (CR-54 maintenance_level), 0155 (CR-65 airport_dev_on, airports.development_level), pg_cron.
-- Function changes on existing objects are anchor patches on the LIVE definitions (whitespace-tolerant, exactly one match):
-- a missing anchor aborts the whole transaction and nothing changes. Every UPDATE/DELETE carries a WHERE clause (pg_safeupdate).
--
-- Model (report audits/cr45-commercial-fbo-2026-12-17/RAPORT_CR45_CR80.md, decisions D1–D8 to confirm by Maciek):
--   * D1 An FBO may open commercial services in three tiers (T1 Open Ramp: any open FBO; T2 Full Service: fuel contract,
--     airport level >= 2; T3 Hub Terminal: + public Maintenance Bay L2, airport level >= 3). Airport levels are checked only while
--     CR-65 is switched on. Upgrading pays a one-off setup per step (× FBO size multiplier, a pure sink, no refund) and a higher
--     weekly upkeep (added to fob_weekly_cost, so FOB_UPKEEP, financial health and CR-46 pro rata include it automatically).
--   * D2 The GUEST PAYS NOTHING EXTRA. Quotes, settlement and frozen estimates are untouched: the host's concession is carved
--     out of the landing / handling / fuel money that already disappears into the sink. Rates are fixed by tier (no player-set
--     prices: a free price is the classic laundering door).
--   * D3 Base per endpoint, frozen at dispatch: departure = handling_fee / 2 (+ fuel_uplift_cost for the fuel rate), arrival =
--     landing_fee + handling_fee / 2. Several commercial FBOs at one airport share the endpoint by tier weight (1/2/3), max 4.
--     An endpoint where the guest (any company of the guest user) has its own active FBO pays no one.
--   * D4 Only settled ACARS flights, not ferry, >= fbo_commercial_min_nm, with payload, without a divert, and only hosts of
--     another user. Every concession passes sc_flow_guard('FBO_GUEST', guest user -> host user) and a per-FBO weekly cap by tier.
--   * D5 Concessions accrue per flight (fbo_concession_accruals) and are paid once a day (pg_cron 'smoothsky-fbo-concessions',
--     03:40 UTC) as ONE ledger row per FBO (FBO_CONCESSION) after a hold of fbo_commercial_hold_hours (48 h). A CR-60 clawback
--     inside the hold voids the accrual; after payout it is not reversed (amounts are capped and small).
--   * D6 Tier changes: up or down, cooldown fbo_commercial_tier_cooldown_days (7) between changes, downgrade has no refund.
--     Not available for a base that is being decommissioned; a base of an owner on vacation hosts no one (as CR-54 public bay).
--   * D7 fbo_commercial_enabled (default false): while false nobody is stamped and nobody can upgrade; accruals already stamped
--     are still settled and paid. Switching it on is the start.
--   * D8 The owner sees one lazy summary per base (/bases, staleTime 5 min, no polling). Guests see nothing new.
--
-- Runs: BEFORE INSERT trigger r45_stamp_concession on flights (writes estimate.fbo_concession, never blocks a dispatch);
-- deferred constraint trigger flights_fbo_concession (one accrual per flight × FBO × endpoint, WARNING on error, never blocks
-- settlement); AFTER INSERT trigger fbo_concession_clawback on company_ledger (FLIGHT_CLAWBACK); pg_cron payout.
--
-- Not touched: flight_quote*, settle_flight, frozen estimates of existing flights, settled flights, existing ledger rows,
-- CR-54 guest MRO, CR-65 development bar.
--
-- Rollback (manual):
--   UPDATE public.economy_config SET value = 'false'::jsonb WHERE key = 'fbo_commercial_enabled';      -- usually enough
--   SELECT cron.unschedule('smoothsky-fbo-concessions');
--   DROP TRIGGER IF EXISTS r45_stamp_concession ON public.flights; DROP TRIGGER IF EXISTS flights_fbo_concession ON public.flights;
--   DROP TRIGGER IF EXISTS fbo_concession_clawback ON public.company_ledger;
--   fob_weekly_cost: remove the /*CR45:upkeep*/ insert (or UPDATE company_fobs SET commercial_tier = 0 WHERE commercial_tier > 0).

BEGIN;

DO $pre$ BEGIN
  IF to_regprocedure('public.sc_flow_guard(text,uuid,uuid,numeric,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION '0173 needs 0172 (CR-80) first'; END IF;
  IF to_regprocedure('public.fob_weekly_cost(uuid)') IS NULL OR to_regprocedure('public.fob_size_multiplier(text)') IS NULL THEN
    RAISE EXCEPTION '0173 needs fob_weekly_cost / fob_size_multiplier (0051)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'company_fobs' AND column_name = 'maintenance_level') THEN
    RAISE EXCEPTION '0173 needs 0138 (CR-54 maintenance_level) first'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'company_fobs' AND column_name = 'decommission_requested_at') THEN
    RAISE EXCEPTION '0173 needs 0129 (CR-46) first'; END IF;
  IF to_regprocedure('public.airport_dev_on(text)') IS NULL THEN RAISE EXCEPTION '0173 needs 0155 (CR-65) first'; END IF;
  IF to_regnamespace('cron') IS NULL THEN RAISE EXCEPTION '0173 needs pg_cron'; END IF;
END $pre$;

-- 1) Settings (arrays = tier 1, 2, 3) -----------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('fbo_commercial_enabled',            'false',                  'CR-45: commercial FBO services are open (stamping guest flights and tier upgrades). Switching it on is the start.'),
 ('fbo_commercial_setup',              '[60000, 90000, 150000]', 'CR-45: one-off cost of each tier step T0→T1, T1→T2, T2→T3 (× FBO size multiplier; sink, no refund).'),
 ('fbo_commercial_upkeep',             '[1500, 3500, 7000]',     'CR-45: extra weekly upkeep at T1 / T2 / T3 (× FBO size multiplier), billed with FOB_UPKEEP. Launch values (Maciek 2026-12-17): low so a tier pays back with few players; raise in /admin as traffic grows.'),
 ('fbo_commercial_rate',               '[0.10, 0.15, 0.20]',     'CR-45: host share of the guest landing + handling fee at T1 / T2 / T3 (taken from the sink, the guest pays nothing extra).'),
 ('fbo_commercial_fuel_rate',          '[0, 0.02, 0.03]',        'CR-45: host share of the guest fuel uplift bought at the airport at T1 / T2 / T3.'),
 ('fbo_commercial_weight',             '[1, 2, 3]',              'CR-45: weight of a T1 / T2 / T3 FBO when several commercial FBOs share one airport.'),
 ('fbo_commercial_weekly_cap',         '[25000, 60000, 120000]', 'CR-45: max concession of one FBO over a rolling 7 days at T1 / T2 / T3 (SC).'),
 ('fbo_commercial_min_airport_level',  '[1, 2, 3]',              'CR-45: airport development level needed for T1 / T2 / T3 (checked only while CR-65 airport development is on).'),
 ('fbo_commercial_min_nm',             '20',                     'CR-45: guest flights shorter than this (NM) pay no concession.'),
 ('fbo_commercial_hold_hours',         '48',                     'CR-45: an accrued concession is paid after this many hours (a CR-60 clawback inside the hold voids it).'),
 ('fbo_commercial_tier_cooldown_days', '7',                      'CR-45: days between two tier changes of one FBO.'),
 ('fbo_commercial_max_hosts',          '4',                      'CR-45: at most this many commercial FBOs share one airport endpoint (highest tier first, then oldest).')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.cr45_cfg(k text, d numeric) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v numeric;
BEGIN
  BEGIN SELECT (e.value #>> '{}')::numeric INTO v FROM economy_config e WHERE e.key = k; EXCEPTION WHEN others THEN v := NULL; END;
  RETURN greatest(coalesce(v, d), 0);
END $$;

-- Tier value from a 3-element array; tier 0 (or a broken value) = 0.
CREATE OR REPLACE FUNCTION public.cr45_at(k text, p_tier int) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v numeric;
BEGIN
  IF p_tier IS NULL OR p_tier < 1 OR p_tier > 3 THEN RETURN 0; END IF;
  BEGIN SELECT (e.value ->> (p_tier - 1))::numeric INTO v FROM economy_config e WHERE e.key = k AND jsonb_typeof(e.value) = 'array';
  EXCEPTION WHEN others THEN v := NULL; END;
  v := greatest(coalesce(v, 0), 0);
  RETURN CASE WHEN k IN ('fbo_commercial_rate', 'fbo_commercial_fuel_rate') THEN least(v, 0.5) ELSE v END;   -- a share never above 50 %
END $$;

CREATE OR REPLACE FUNCTION public.cr45_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT (e.value #>> '{}') = 'true' FROM economy_config e WHERE e.key = 'fbo_commercial_enabled'), false) $$;

REVOKE ALL ON FUNCTION public.cr45_cfg(text, numeric), public.cr45_at(text, int), public.cr45_on() FROM PUBLIC, anon, authenticated;

-- 2) Ledger types, columns, tables --------------------------------------------------------------------------------------------
DO $$
DECLARE d text; vals text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conname = 'company_ledger_entry_type_check';
  IF d IS NULL THEN RAISE EXCEPTION 'CR45: company_ledger_entry_type_check not found'; END IF;
  SELECT array_agg(DISTINCT m[1]) INTO vals
    FROM regexp_matches(substr(d, position('ANY' IN d) + 3), '([A-Z][A-Z0-9_]+)', 'g') m WHERE m[1] <> 'ARRAY';
  IF vals @> ARRAY['FBO_CONCESSION','FOB_COMMERCIAL'] THEN RETURN; END IF;
  vals := ARRAY(SELECT DISTINCT x FROM unnest(vals || ARRAY['FBO_CONCESSION','FOB_COMMERCIAL']) x ORDER BY 1);
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))',
                 '{' || array_to_string(vals, ',') || '}');
END $$;

ALTER TABLE public.company_fobs ADD COLUMN IF NOT EXISTS commercial_tier smallint NOT NULL DEFAULT 0;
ALTER TABLE public.company_fobs ADD COLUMN IF NOT EXISTS commercial_changed_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'company_fobs_commercial_tier_check') THEN
    ALTER TABLE public.company_fobs ADD CONSTRAINT company_fobs_commercial_tier_check CHECK (commercial_tier BETWEEN 0 AND 3);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_company_fobs_cr45_commercial ON public.company_fobs (airport_icao)
  WHERE closed_at IS NULL AND commercial_tier > 0;

-- One row per flight × host FBO × endpoint. No FKs (see 0172: KEY SHARE locks against settlement's FOR UPDATE).
CREATE TABLE IF NOT EXISTS public.fbo_concession_accruals (
  id               bigserial PRIMARY KEY,
  created_at       timestamptz NOT NULL DEFAULT now(),
  flight_id        uuid NOT NULL,
  fob_id           uuid NOT NULL,
  role             text NOT NULL CHECK (role IN ('DEP','ARR')),
  icao             text NOT NULL,
  completed_at     timestamptz NOT NULL,
  owner_company_id uuid NOT NULL,
  owner_user_id    uuid NOT NULL,
  guest_company_id uuid NOT NULL,
  guest_user_id    uuid NOT NULL,
  tier             smallint NOT NULL,
  base_amount      numeric NOT NULL,
  fuel_base        numeric NOT NULL DEFAULT 0,
  share            numeric NOT NULL,
  gross            numeric NOT NULL,
  allowed          numeric NOT NULL CHECK (allowed >= 0 AND allowed <= gross),
  cut_reason       text,
  status           text NOT NULL DEFAULT 'ACCRUED' CHECK (status IN ('ACCRUED','PAID','VOID','CUT')),
  paid_at          timestamptz,
  payout_key       text,
  CONSTRAINT fbo_concession_accruals_once UNIQUE (flight_id, fob_id, role)
);
CREATE INDEX IF NOT EXISTS idx_fbo_conc_fob_time ON public.fbo_concession_accruals (fob_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fbo_conc_due ON public.fbo_concession_accruals (completed_at) WHERE status = 'ACCRUED';
CREATE INDEX IF NOT EXISTS idx_fbo_conc_flight ON public.fbo_concession_accruals (flight_id);
ALTER TABLE public.fbo_concession_accruals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.fbo_concession_accruals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.fbo_concession_accruals_id_seq FROM PUBLIC, anon, authenticated;

-- 3) Tier rules ----------------------------------------------------------------------------------------------------------------
-- NULL = tier p_tier is allowed for this base right now; otherwise the reason (English, shown in the UI).
CREATE OR REPLACE FUNCTION public.cr45_tier_block(b company_fobs, p_tier int) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE lvl int; need int;
BEGIN
  IF p_tier < 1 THEN RETURN NULL; END IF;
  IF p_tier >= 2 AND NOT b.has_fuel_contract THEN RETURN 'Tier 2 needs the Fuel Contract'; END IF;
  IF p_tier >= 3 AND NOT (b.has_maintenance_bay AND coalesce(b.maintenance_level, 1) >= 2) THEN RETURN 'Tier 3 needs a public Maintenance Bay (L2)'; END IF;
  IF airport_dev_on('airport_dev_enabled') THEN
    SELECT coalesce(a.development_level, 1) INTO lvl FROM airports a WHERE a.icao = b.airport_icao;
    need := cr45_at('fbo_commercial_min_airport_level', p_tier)::int;
    IF coalesce(lvl, 1) < need THEN RETURN format('Tier %s needs airport level L%s (now L%s)', p_tier, need, coalesce(lvl, 1)); END IF;
  END IF;
  RETURN NULL;
END $$;

-- Highest tier <= commercial_tier the base still qualifies for (a module or level lost later lowers it, never raises it).
CREATE OR REPLACE FUNCTION public.cr45_effective_tier(b company_fobs) RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t int := coalesce(b.commercial_tier, 0);
BEGIN
  WHILE t > 0 AND cr45_tier_block(b, t) IS NOT NULL LOOP t := t - 1; END LOOP;
  RETURN t;
END $$;

CREATE OR REPLACE FUNCTION public.cr45_upkeep(p_tier int, p_icao text) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN coalesce(p_tier, 0) < 1 THEN 0 ELSE round(cr45_at('fbo_commercial_upkeep', p_tier) * fob_size_multiplier(p_icao), 2) END $$;

-- Commercial hosts at an airport for a guest user, frozen into the estimate at dispatch.
CREATE OR REPLACE FUNCTION public.cr45_hosts(p_icao text, p_guest_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN p_guest_user IS NULL OR EXISTS (
           SELECT 1 FROM company_fobs g JOIN companies gc ON gc.id = g.company_id
            WHERE g.airport_icao = p_icao AND g.closed_at IS NULL AND gc.user_id = p_guest_user) THEN '[]'::jsonb
         ELSE coalesce((
           SELECT jsonb_agg(jsonb_build_object('fob', h.id, 'tier', h.t, 'w', cr45_at('fbo_commercial_weight', h.t),
                                               'rate', cr45_at('fbo_commercial_rate', h.t), 'fuel_rate', cr45_at('fbo_commercial_fuel_rate', h.t))
                            ORDER BY h.t DESC, h.created_at, h.id)
             FROM (SELECT x.id, x.created_at, x.t FROM (
                     SELECT b.id, b.created_at, cr45_effective_tier(b) AS t
                       FROM company_fobs b JOIN companies c ON c.id = b.company_id
                      WHERE b.airport_icao = p_icao AND b.closed_at IS NULL AND b.commercial_tier > 0
                        AND b.decommission_requested_at IS NULL AND b.decommission_effective_at IS NULL
                        AND NOT c.is_personal AND c.user_id <> p_guest_user
                        AND NOT (c.vacation_starts_at IS NOT NULL AND coalesce(c.vacation_ends_at, 'infinity'::timestamptz) > now())) x
                    WHERE x.t >= 1 AND cr45_at('fbo_commercial_weight', x.t) > 0
                    ORDER BY x.t DESC, x.created_at, x.id
                    LIMIT greatest(cr45_cfg('fbo_commercial_max_hosts', 4), 1)::int) h), '[]'::jsonb) END $$;

REVOKE ALL ON FUNCTION public.cr45_tier_block(company_fobs, int), public.cr45_effective_tier(company_fobs), public.cr45_upkeep(int, text),
  public.cr45_hosts(text, uuid) FROM PUBLIC, anon, authenticated;

-- 4) Stamp at dispatch (BEFORE INSERT on flights; never blocks a dispatch) ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.cr45_stamp_concession() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE guest uuid; hand numeric; land numeric; fuel numeric; dep jsonb; arr jsonb; st jsonb := '{}'::jsonb;
BEGIN
  BEGIN
    IF NOT cr45_on() OR NEW.estimate IS NULL OR NEW.estimate ? 'fbo_concession' THEN RETURN NEW; END IF;
    IF coalesce(NEW.estimate ->> 'ferry', 'false') = 'true' OR NEW.origin_icao = NEW.destination_icao THEN RETURN NEW; END IF;
    SELECT c.user_id INTO guest FROM companies c WHERE c.id = NEW.company_id;
    IF guest IS NULL THEN RETURN NEW; END IF;
    hand := greatest(coalesce((NEW.estimate ->> 'handling_fee')::numeric, 0), 0);
    land := greatest(coalesce((NEW.estimate ->> 'landing_fee')::numeric, 0), 0);
    fuel := greatest(coalesce((NEW.estimate ->> 'fuel_uplift_cost')::numeric, 0), 0);
    IF hand / 2 + fuel > 0 THEN
      dep := cr45_hosts(NEW.origin_icao, guest);
      IF jsonb_array_length(dep) > 0 THEN
        st := st || jsonb_build_object('dep', jsonb_build_object('icao', NEW.origin_icao, 'base', round(hand / 2, 2), 'fuel_base', round(fuel, 2), 'hosts', dep));
      END IF;
    END IF;
    IF land + hand / 2 > 0 THEN
      arr := cr45_hosts(NEW.destination_icao, guest);
      IF jsonb_array_length(arr) > 0 THEN
        st := st || jsonb_build_object('arr', jsonb_build_object('icao', NEW.destination_icao, 'base', round(land + hand / 2, 2), 'fuel_base', 0, 'hosts', arr));
      END IF;
    END IF;
    IF st <> '{}'::jsonb THEN
      NEW.estimate := NEW.estimate || jsonb_build_object('fbo_concession', st || jsonb_build_object('v', 1));
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'cr45_stamp_concession: %', SQLERRM;
  END;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cr45_stamp_concession() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS r45_stamp_concession ON public.flights;
CREATE TRIGGER r45_stamp_concession BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.cr45_stamp_concession();

-- 5) Accrual at settlement (deferred, one row per flight × FBO × endpoint) ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.cr45_accrue(p_flight uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f flights%ROWTYPE; st jsonb; guest uuid; nm numeric; pay numeric; role_ text; e jsonb; h jsonb; sumw numeric;
        hb company_fobs%ROWTYPE; host_user uuid; gross numeric; capped numeric; ok numeric; used numeric; why text;
        keys bigint[]; k bigint; made int := 0; v_ref text;
BEGIN
  SELECT * INTO f FROM flights WHERE id = p_flight;
  IF NOT FOUND OR f.status <> 'COMPLETED' OR f.execution_source <> 'ACARS_AGENT' THEN RETURN 0; END IF;
  st := f.estimate -> 'fbo_concession';
  IF st IS NULL OR jsonb_typeof(st) <> 'object' THEN RETURN 0; END IF;
  IF f.divert_state IS NOT NULL AND jsonb_array_length(coalesce(f.divert_state -> 'legs', '[]'::jsonb)) > 0 THEN RETURN 0; END IF;
  nm := coalesce((f.settlement ->> 'distance_nm')::numeric, f.distance_nm, 0);
  IF nm < cr45_cfg('fbo_commercial_min_nm', 20) THEN RETURN 0; END IF;
  pay := greatest(coalesce(f.passengers, 0), 0)
       + greatest(coalesce((f.settlement ->> 'cargo_kg')::numeric, (f.estimate ->> 'cargo_kg')::numeric, 0), 0);
  IF pay <= 0 THEN RETURN 0; END IF;
  SELECT c.user_id INTO guest FROM companies c WHERE c.id = f.company_id;
  IF guest IS NULL THEN RETURN 0; END IF;

  -- every advisory lock this accrual needs, taken once in ascending order (the guard's pair lock is then re-entrant)
  SELECT array_agg(DISTINCT x ORDER BY x) INTO keys FROM (
    SELECT hashtextextended('cr45:fob:' || (hh ->> 'fob'), 0) AS x
      FROM jsonb_each(st - 'v') ee, jsonb_array_elements(ee.value -> 'hosts') hh
    UNION
    SELECT sc_flow_pair_lock_key(guest, c.user_id)
      FROM jsonb_each(st - 'v') ee, jsonb_array_elements(ee.value -> 'hosts') hh
      JOIN company_fobs b ON b.id = (hh ->> 'fob')::uuid JOIN companies c ON c.id = b.company_id) s;
  FOREACH k IN ARRAY coalesce(keys, '{}'::bigint[]) LOOP PERFORM pg_advisory_xact_lock(k); END LOOP;

  FOREACH role_ IN ARRAY ARRAY['dep', 'arr'] LOOP
    e := st -> role_;
    CONTINUE WHEN e IS NULL OR jsonb_typeof(e -> 'hosts') <> 'array';
    SELECT coalesce(sum((x ->> 'w')::numeric), 0) INTO sumw FROM jsonb_array_elements(e -> 'hosts') x;
    CONTINUE WHEN sumw <= 0;
    FOR h IN SELECT * FROM jsonb_array_elements(e -> 'hosts') LOOP
      CONTINUE WHEN EXISTS (SELECT 1 FROM fbo_concession_accruals a
                             WHERE a.flight_id = f.id AND a.fob_id = (h ->> 'fob')::uuid AND a.role = upper(role_));
      SELECT * INTO hb FROM company_fobs WHERE id = (h ->> 'fob')::uuid;
      CONTINUE WHEN NOT FOUND;
      SELECT c.user_id INTO host_user FROM companies c WHERE c.id = hb.company_id;
      CONTINUE WHEN host_user IS NULL;
      gross := round(((e ->> 'base')::numeric * (h ->> 'rate')::numeric
                      + coalesce((e ->> 'fuel_base')::numeric, 0) * coalesce((h ->> 'fuel_rate')::numeric, 0))
                     * (h ->> 'w')::numeric / sumw, 2);
      CONTINUE WHEN gross <= 0;
      SELECT coalesce(sum(a.allowed), 0) INTO used FROM fbo_concession_accruals a
       WHERE a.fob_id = hb.id AND a.status IN ('ACCRUED', 'PAID') AND a.created_at > now() - interval '7 days';
      capped := least(gross, greatest(0, cr45_at('fbo_commercial_weekly_cap', (h ->> 'tier')::int) - used));
      v_ref := 'fbo:' || f.id || ':' || hb.id || ':' || upper(role_);
      ok := sc_flow_guard('FBO_GUEST', guest, host_user, capped, v_ref, f.company_id, hb.company_id);
      why := CASE WHEN capped < gross AND ok = capped THEN 'FBO_CAP'
                  WHEN ok < capped THEN coalesce((SELECT p.reason FROM sc_pair_flows p WHERE p.channel = 'FBO_GUEST' AND p.ref = v_ref), 'GUARD')
                  END;
      INSERT INTO fbo_concession_accruals (flight_id, fob_id, role, icao, completed_at, owner_company_id, owner_user_id,
                                           guest_company_id, guest_user_id, tier, base_amount, fuel_base, share, gross, allowed, cut_reason, status)
      VALUES (f.id, hb.id, upper(role_), e ->> 'icao', coalesce(f.completed_at, now()), hb.company_id, host_user,
              f.company_id, guest, (h ->> 'tier')::int, (e ->> 'base')::numeric, coalesce((e ->> 'fuel_base')::numeric, 0),
              round((h ->> 'w')::numeric / sumw, 6), gross, ok, why, CASE WHEN ok > 0 THEN 'ACCRUED' ELSE 'CUT' END)
      ON CONFLICT (flight_id, fob_id, role) DO NOTHING;
      IF FOUND THEN made := made + 1; END IF;
    END LOOP;
  END LOOP;
  RETURN made;
END $$;
REVOKE ALL ON FUNCTION public.cr45_accrue(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.cr45_accrue_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.estimate ? 'fbo_concession' THEN
    BEGIN
      PERFORM public.cr45_accrue(NEW.id);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'cr45_accrue(%) failed: %', NEW.id, SQLERRM;          -- never blocks settlement
    END;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.cr45_accrue_trigger() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS flights_fbo_concession ON public.flights;
CREATE CONSTRAINT TRIGGER flights_fbo_concession
  AFTER UPDATE OF status ON public.flights
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status = 'COMPLETED' AND OLD.status IS DISTINCT FROM 'COMPLETED')
  EXECUTE FUNCTION public.cr45_accrue_trigger();

-- CR-60 clawback inside the hold: the accrual is voided (a paid one stays paid).
CREATE OR REPLACE FUNCTION public.cr45_clawback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE fid uuid;
BEGIN
  BEGIN
    fid := substring(NEW.idempotency_key FROM 'flight:([0-9a-fA-F-]{36}):CLAWBACK')::uuid;
    IF fid IS NOT NULL THEN
      UPDATE fbo_concession_accruals SET status = 'VOID', cut_reason = 'CLAWBACK' WHERE flight_id = fid AND status = 'ACCRUED';
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'cr45_clawback: %', SQLERRM;                            -- never block a ledger insert
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.cr45_clawback() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS fbo_concession_clawback ON public.company_ledger;
CREATE TRIGGER fbo_concession_clawback AFTER INSERT ON public.company_ledger
  FOR EACH ROW WHEN (NEW.entry_type = 'FLIGHT_CLAWBACK') EXECUTE FUNCTION public.cr45_clawback();

-- 6) Daily payout: one FBO_CONCESSION row per FBO, posted as its owner (coop_post / CR-54 pattern) -------------------------------
CREATE OR REPLACE FUNCTION public.fbo_concession_payout() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; old_claims text; k text; paid int := 0; rows_ int := 0; skipped int := 0; n int;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT is_admin() THEN RAISE EXCEPTION 'Server job only' USING ERRCODE = '42501'; END IF;
  FOR r IN
    SELECT a.fob_id, a.owner_company_id, a.owner_user_id, min(a.icao) AS icao, sum(a.allowed) AS amt, count(*) AS n, max(a.id) AS last_id,
           array_agg(a.id) AS ids
      FROM fbo_concession_accruals a
     WHERE a.status = 'ACCRUED' AND a.completed_at < now() - make_interval(hours => cr45_cfg('fbo_commercial_hold_hours', 48)::int)
     GROUP BY a.fob_id, a.owner_company_id, a.owner_user_id
     ORDER BY a.owner_company_id, a.fob_id
  LOOP
    BEGIN
      PERFORM 1 FROM companies WHERE id = r.owner_company_id FOR UPDATE SKIP LOCKED;
      IF NOT FOUND THEN skipped := skipped + 1; CONTINUE; END IF;              -- busy owner: next run
      k := 'fbo_conc:' || r.fob_id || ':' || r.last_id;
      IF r.amt > 0 AND NOT EXISTS (SELECT 1 FROM company_ledger WHERE idempotency_key = k) THEN
        old_claims := act_as(r.owner_user_id);
        PERFORM company_post(r.owner_company_id, 'FBO_CONCESSION', 'COMPANY_CASH', 'FBO_REVENUE', r.amt,
                             'FBO concessions · ' || r.icao || ' · ' || r.n || ' guest movement' || CASE WHEN r.n = 1 THEN '' ELSE 's' END,
                             r.fob_id::text, k);
        PERFORM set_config('request.jwt.claims', old_claims, true);
        paid := paid + 1;
      END IF;
      UPDATE fbo_concession_accruals SET status = 'PAID', paid_at = now(), payout_key = k WHERE id = ANY (r.ids) AND status = 'ACCRUED';
      GET DIAGNOSTICS n = ROW_COUNT; rows_ := rows_ + n;
    EXCEPTION WHEN others THEN
      RAISE WARNING 'fbo_concession_payout(%): %', r.fob_id, SQLERRM;
      skipped := skipped + 1;
    END;
  END LOOP;
  RETURN jsonb_build_object('ledger_rows', paid, 'accruals', rows_, 'skipped', skipped);
END $$;
REVOKE ALL ON FUNCTION public.fbo_concession_payout() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fbo_concession_payout() TO service_role;

DO $$ BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'smoothsky-fbo-concessions';
  PERFORM cron.schedule('smoothsky-fbo-concessions', '40 3 * * *', 'SELECT public.fbo_concession_payout()');
END $$;

-- 7) Owner RPCs ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_fbo_commercial_tier(p_base uuid, p_tier int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; b company_fobs%ROWTYPE; cost numeric := 0; t int; why text; bal numeric; cool interval;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF p_tier IS NULL OR p_tier < 0 OR p_tier > 3 THEN RAISE EXCEPTION 'Choose a tier between 0 and 3'; END IF;
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  PERFORM process_due_obligations();
  SELECT * INTO b FROM company_fobs WHERE id = p_base AND company_id = c.id AND closed_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Base not found'; END IF;
  IF p_tier = b.commercial_tier THEN RAISE EXCEPTION 'This FBO is already at commercial tier %', p_tier; END IF;
  cool := make_interval(days => cr45_cfg('fbo_commercial_tier_cooldown_days', 7)::int);
  IF b.commercial_changed_at IS NOT NULL AND b.commercial_changed_at > now() - cool THEN
    RAISE EXCEPTION 'Commercial tier can change again on %', to_char(b.commercial_changed_at + cool, 'YYYY-MM-DD HH24:MI "UTC"');
  END IF;
  IF p_tier > b.commercial_tier THEN
    IF NOT cr45_on() THEN RAISE EXCEPTION 'Commercial FBO services are not open yet'; END IF;
    IF b.decommission_requested_at IS NOT NULL THEN RAISE EXCEPTION 'This base is being decommissioned'; END IF;
    PERFORM assert_company_investment();
    why := cr45_tier_block(b, p_tier);
    IF why IS NOT NULL THEN RAISE EXCEPTION '%', why; END IF;
    FOR t IN b.commercial_tier + 1 .. p_tier LOOP cost := cost + cr45_at('fbo_commercial_setup', t); END LOOP;
    cost := round(cost * fob_size_multiplier(b.airport_icao), 2);
    IF company_balance(c.id) < cost THEN RAISE EXCEPTION 'Insufficient Smooth Coins'; END IF;
    IF cost > 0 THEN
      bal := company_post(c.id, 'FOB_COMMERCIAL', 'FOB_EXPENSE', 'COMPANY_CASH', -cost,
                          'Commercial FBO T' || p_tier || ' · ' || b.airport_icao, b.id::text,
                          'fob_commercial:' || b.id || ':' || p_tier || ':' || txid_current());
    END IF;
  END IF;
  UPDATE company_fobs SET commercial_tier = p_tier, commercial_changed_at = now() WHERE id = b.id;
  RETURN jsonb_build_object('fob_id', b.id, 'tier', p_tier, 'cost', cost, 'balance_after', coalesce(bal, company_balance(c.id)),
                            'weekly_upkeep', fob_weekly_cost(b.id));
END $$;
REVOKE ALL ON FUNCTION public.set_fbo_commercial_tier(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_fbo_commercial_tier(uuid, int) TO authenticated, service_role;

-- One lazy read per base (opened by the owner on /bases): tiers, requirements, prices, 7/30-day results and the potential of the
-- last 30 days of rival traffic (so the tier is a decision on data, not a guess). ~1.7 KB.
CREATE OR REPLACE FUNCTION public.fbo_commercial_summary(p_base uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE b company_fobs%ROWTYPE; mult numeric; tiers jsonb := '[]'::jsonb; t int; eff int; cool interval; lvl int; d7 jsonb; d30 jsonb;
        pm int; pg int; pfee numeric; pfuel numeric; pot jsonb := '[]'::jsonb;
BEGIN
  SELECT f.* INTO b FROM company_fobs f JOIN companies c ON c.id = f.company_id
   WHERE f.id = p_base AND c.user_id = auth.uid() AND f.closed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Base not found' USING ERRCODE = '42501'; END IF;
  mult := fob_size_multiplier(b.airport_icao);
  eff := cr45_effective_tier(b);
  FOR t IN 1 .. 3 LOOP
    tiers := tiers || jsonb_build_array(jsonb_build_object(
      'tier', t, 'setup_step', round(cr45_at('fbo_commercial_setup', t) * mult, 2), 'weekly_upkeep', cr45_upkeep(t, b.airport_icao),
      'rate', cr45_at('fbo_commercial_rate', t), 'fuel_rate', cr45_at('fbo_commercial_fuel_rate', t),
      'weekly_cap', cr45_at('fbo_commercial_weekly_cap', t), 'weight', cr45_at('fbo_commercial_weight', t),
      'blocked', cr45_tier_block(b, t)));
  END LOOP;
  cool := make_interval(days => cr45_cfg('fbo_commercial_tier_cooldown_days', 7)::int);
  SELECT coalesce(a.development_level, 1) INTO lvl FROM airports a WHERE a.icao = b.airport_icao;
  SELECT jsonb_build_object('movements', count(*), 'guests', count(DISTINCT x.guest_user_id),
           'earned', coalesce(sum(x.allowed) FILTER (WHERE x.status IN ('ACCRUED','PAID')), 0),
           'paid', coalesce(sum(x.allowed) FILTER (WHERE x.status = 'PAID'), 0),
           'pending', coalesce(sum(x.allowed) FILTER (WHERE x.status = 'ACCRUED'), 0),
           'cut', coalesce(sum(x.gross - x.allowed) FILTER (WHERE x.status <> 'VOID'), 0))
    INTO d7 FROM fbo_concession_accruals x WHERE x.fob_id = b.id AND x.created_at > now() - interval '7 days';
  SELECT jsonb_build_object('movements', count(*), 'guests', count(DISTINCT x.guest_user_id),
           'earned', coalesce(sum(x.allowed) FILTER (WHERE x.status IN ('ACCRUED','PAID')), 0),
           'paid', coalesce(sum(x.allowed) FILTER (WHERE x.status = 'PAID'), 0),
           'pending', coalesce(sum(x.allowed) FILTER (WHERE x.status = 'ACCRUED'), 0),
           'cut', coalesce(sum(x.gross - x.allowed) FILTER (WHERE x.status <> 'VOID'), 0))
    INTO d30 FROM fbo_concession_accruals x WHERE x.fob_id = b.id AND x.created_at > now() - interval '30 days';
  -- Potential: what rival traffic of the last 30 days would have paid here (settled ACARS, not ferry, before competitor split and caps).
  -- Two index-friendly reads (CR-44 partial indexes on destination / origin of COMPLETED flights), only while the panel is open.
  SELECT count(*), count(DISTINCT x.uid), coalesce(sum(x.fee), 0), coalesce(sum(x.fuel), 0) INTO pm, pg, pfee, pfuel FROM (
    SELECT c.user_id AS uid, coalesce((f.estimate->>'landing_fee')::numeric, 0) + coalesce((f.estimate->>'handling_fee')::numeric, 0) / 2 AS fee, 0::numeric AS fuel
      FROM flights f JOIN companies c ON c.id = f.company_id
     WHERE f.destination_icao = b.airport_icao AND f.status = 'COMPLETED' AND f.execution_source = 'ACARS_AGENT'
       AND f.completed_at > now() - interval '30 days' AND c.user_id <> auth.uid() AND f.origin_icao <> f.destination_icao
       AND coalesce(f.estimate->>'ferry', 'false') <> 'true'
    UNION ALL
    SELECT c.user_id, coalesce((f.estimate->>'handling_fee')::numeric, 0) / 2, coalesce((f.estimate->>'fuel_uplift_cost')::numeric, 0)
      FROM flights f JOIN companies c ON c.id = f.company_id
     WHERE f.origin_icao = b.airport_icao AND f.status = 'COMPLETED' AND f.execution_source = 'ACARS_AGENT'
       AND f.completed_at > now() - interval '30 days' AND c.user_id <> auth.uid() AND f.origin_icao <> f.destination_icao
       AND coalesce(f.estimate->>'ferry', 'false') <> 'true') x;
  FOR t IN 1 .. 3 LOOP
    pot := pot || to_jsonb(least(round((pfee * cr45_at('fbo_commercial_rate', t) + pfuel * cr45_at('fbo_commercial_fuel_rate', t)) * 7 / 30, 2),
                                 cr45_at('fbo_commercial_weekly_cap', t)));
  END LOOP;
  RETURN jsonb_build_object(
    'potential', jsonb_build_object('days', 30, 'movements', pm, 'guests', pg, 'fee_base', round(pfee, 2), 'fuel_base', round(pfuel, 2), 'per_week', pot),
    'fob_id', b.id, 'airport', b.airport_icao, 'enabled', cr45_on(), 'tier', b.commercial_tier, 'effective_tier', eff,
    'hosting', eff > 0 AND b.decommission_requested_at IS NULL AND NOT EXISTS (
       SELECT 1 FROM companies c WHERE c.id = b.company_id AND c.vacation_starts_at IS NOT NULL AND coalesce(c.vacation_ends_at, 'infinity'::timestamptz) > now()),
    'airport_level', coalesce(lvl, 1), 'levels_checked', airport_dev_on('airport_dev_enabled'),
    'competitors', (SELECT count(*) FROM company_fobs o JOIN companies oc ON oc.id = o.company_id
                     WHERE o.airport_icao = b.airport_icao AND o.closed_at IS NULL AND o.commercial_tier > 0 AND oc.user_id <> auth.uid()),
    'next_change_at', CASE WHEN b.commercial_changed_at IS NOT NULL AND b.commercial_changed_at + cool > now() THEN b.commercial_changed_at + cool END,
    'hold_hours', cr45_cfg('fbo_commercial_hold_hours', 48), 'min_nm', cr45_cfg('fbo_commercial_min_nm', 20),
    'tiers', tiers, 'd7', d7, 'd30', d30);
END $$;
REVOKE ALL ON FUNCTION public.fbo_commercial_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fbo_commercial_summary(uuid) TO authenticated, service_role;

-- 8) Anchor patch: commercial upkeep joins the weekly FBO upkeep ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr45_patch(p_fn text, p_marker text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text; pat text; n int;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*CR45:' || p_marker || '*/' IN d) > 0 THEN RETURN; END IF;
  pat := regexp_replace(regexp_replace(trim(p_old), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g'), '\s+', '\\s+', 'g');
  SELECT count(*) INTO n FROM regexp_matches(d, pat, 'g');
  IF n = 0 THEN RAISE EXCEPTION 'CR45: anchor % not found in %', p_marker, p_fn; END IF;
  IF n > 1 THEN RAISE EXCEPTION 'CR45: anchor % is not unique in % (% matches)', p_marker, p_fn, n; END IF;
  EXECUTE regexp_replace(d, pat, replace(replace(p_new, '\', '\\'), '&', '\&') || '/*CR45:' || p_marker || '*/');
END $$;

SELECT pg_temp.cr45_patch('public.fob_weekly_cost(uuid)', 'upkeep',
  $a$ELSE 0 END FROM company_fobs b$a$,
  $n$ELSE 0 END + public.cr45_upkeep(b.commercial_tier, b.airport_icao) FROM company_fobs b$n$);

COMMIT;

-- Post-check (read-only, run after the migration):
-- SELECT position('/*CR45:upkeep*/' IN prosrc) > 0 FROM pg_proc WHERE oid = 'public.fob_weekly_cost(uuid)'::regprocedure;   -- true
-- SELECT tgname FROM pg_trigger WHERE tgname IN ('r45_stamp_concession','flights_fbo_concession','fbo_concession_clawback');  -- 3 rows
-- SELECT jobname, schedule FROM cron.job WHERE jobname = 'smoothsky-fbo-concessions';                                          -- 40 3 * * *
-- SELECT count(*) FROM public.company_fobs WHERE commercial_tier > 0;                                                          -- 0
-- SELECT value FROM public.economy_config WHERE key = 'fbo_commercial_enabled';                                               -- false (switch on in /admin)
-- SELECT has_function_privilege('authenticated','public.cr45_accrue(uuid)','EXECUTE');                                       -- false
