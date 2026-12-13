-- 0155 · CR-65 · Airport development earned by traffic + Airport Special Ops
-- Manual, replayable migration (Supabase SQL Editor, whole file). A second run changes nothing.
-- Requires on the target database: 0117 (CR-32 relay: coop_cargo_*), 0126 (CR-47 anchors in coop_sweep / get_coop_board),
-- 0128 (flight_career_facts), 0138 (upgrade_fob_module), 0142 (radar_map_cell), 0151 (mission_runway_ok), 0154 (CR-64).
-- Function changes on existing objects are anchor patches on the LIVE definitions: a missing anchor aborts the whole
-- transaction and nothing changes. Every UPDATE/DELETE carries a WHERE clause (pg_safeupdate on PROD).
--
-- Decisions (Maciek, 2026-12-13; report audits/cr65-airport-development-2026-12-13):
--   * The level NEVER touches PAX/cargo demand: the hard-coded +10 % pool bonus per development_level is removed from
--     passenger_capacity / cargo_capacity / freighter_capacity / radar_airport_metrics / radar_snapshot_refresh /
--     reset_airports_state. Fuel capacity (airport_fuel_capacity, development_multiplier) still grows with the level (D5).
--   * Development = a shared construction goal. Progress bar = PAX moved / passenger pool + cargo kg moved / cargo pool
--     (departures and landings, each airport separately). Target for L -> L+1 = 100 % x (1 + step x (L - 1)) x target_mult,
--     pools frozen in airport_dev_state when the level is entered (admin cap changes never move a running bar).
--   * One owner (all companies of one user) may add at most airport_dev_owner_daily_pct (20 %) of the bar per airport and
--     UTC day (D2). Web/manual flights count x 0.5 (D3). Ferry, < 20 NM and origin = destination count 0.
--   * Everyone starts at L1 with an empty bar (D4): no history, the 0141 backup is ignored. Nothing is counted while
--     airport_dev_enabled is false (deployment default), so switching it on IS the start.
--   * Decay behind airport_dev_decay_enabled, default OFF (D1). No cargo-type limit on the bar (D7).
--   * Airport Special Ops: L2+ airports may publish an op once per cooldown (L2 10 d ... L5 4 d), chance 15 %/day,
--     max 3 new per day world-wide, board life 7 days (D6). An op = airport_dev_ops_shipments (2) relay contracts of the
--     existing CR-32 Relay Freight (same reservation, legs, escrow, ACARS-only, settlement). Destination at 80-95 % of
--     the range of a type that flew in the network in the last 30 days and fits both runways (CR-62 mission_runway_ok).
--     Special Ops cargo counts only for the airport where it LANDS (development spreads, no "ops -> more ops" loop).
--   * Maintenance Bay L2 upgrade (CR-54) needs airport level >= airport_dev_fbo_l2_min_level (3) while the system is on;
--     existing L2 bays are untouched (grandfathered).
--   * Quotes, settlements, frozen estimates and the ledger are never read back or recalculated.
--
-- Runs: deferred constraint trigger flights_airport_dev (one fact per airport per settled flight, WARNING on error,
-- never blocks settlement); pg_cron 'smoothsky-airport-dev' 15 3 * * * (airport_dev_tick: level-ups, decay, airports
-- sync, Special Ops expiry and spawn; idempotent per UTC day, catches up after downtime).
--
-- Rollback (manual):
--   SELECT cron.unschedule('smoothsky-airport-dev');
--   UPDATE public.economy_config SET value = 'false'::jsonb WHERE key = 'airport_dev_enabled';    -- usually enough
--   DROP TRIGGER IF EXISTS flights_airport_dev ON public.flights; DROP TRIGGER IF EXISTS airport_dev_clawback ON public.company_ledger;
--   UPDATE public.airports SET development_level = 1 WHERE development_level <> 1;
--   Pool functions: the removed '0.1 x' terms only matter while development_level > 1, so after the UPDATE above nothing differs.

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.coop_cargo_contracts') IS NULL THEN RAISE EXCEPTION '0155 needs 0117 (CR-32 relay) first'; END IF;
  IF to_regclass('public.flight_career_facts') IS NULL THEN RAISE EXCEPTION '0155 needs 0128 (flight_career_facts) first'; END IF;
  IF to_regclass('public.radar_airport_snapshot') IS NULL THEN RAISE EXCEPTION '0155 needs 0142 (CR-57 radar) first'; END IF;
  IF to_regprocedure('public.mission_runway_ok(text,text,boolean)') IS NULL THEN RAISE EXCEPTION '0155 needs 0151 (CR-62) first'; END IF;
  IF to_regclass('public.league_seasons') IS NULL THEN RAISE EXCEPTION '0155 needs 0154 (CR-64) first'; END IF;
  IF to_regprocedure('public.upgrade_fob_module(uuid,text)') IS NULL THEN RAISE EXCEPTION '0155 needs 0138 (CR-54) first'; END IF;
  IF to_regprocedure('public.is_admin()') IS NULL THEN RAISE EXCEPTION '0155 needs public.is_admin()'; END IF;
END $$;

-- 1) Settings (bounds enforced by a CHECK; admin tab "Airport development") ---------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('airport_dev_enabled',              'false', 'CR-65: airport development counts traffic, levels up and publishes Special Ops. Switching it on starts everyone at L1 with an empty bar.'),
 ('airport_dev_decay_enabled',        'false', 'CR-65: after the grace period without traffic the bar empties slowly; the level drops only when the bar is empty.'),
 ('airport_dev_max_level',            '5',     'CR-65: highest airport level.'),
 ('airport_dev_step_pct',             '0.25',  'CR-65: each level needs this much more than the previous one (L2 100 %, L3 125 %, ...).'),
 ('airport_dev_target_mult',          '1',     'CR-65: multiplier of the whole bar (pools x this). Frozen per airport when it enters a level.'),
 ('airport_dev_owner_daily_pct',      '0.2',   'CR-65: one owner (all his airlines) may fill at most this share of an airport bar per UTC day.'),
 ('airport_dev_web_weight',           '0.5',   'CR-65: web/manual (non-ACARS) flights count with this weight.'),
 ('airport_dev_min_nm',               '20',    'CR-65: flights shorter than this (NM) do not count.'),
 ('airport_dev_decay_grace_days',     '14',    'CR-65: days without traffic before the bar starts to empty (decay switch on).'),
 ('airport_dev_decay_pct_per_day',    '0.02',  'CR-65: share of the bar lost per day after the grace period (decay switch on).'),
 ('airport_dev_fbo_l2_min_level',     '3',     'CR-65: airport level needed to upgrade a Maintenance Bay to public L2 (existing L2 bays stay).'),
 ('airport_dev_ops_min_level',        '2',     'CR-65: airport level that can publish Airport Special Ops.'),
 ('airport_dev_ops_daily_chance',     '0.15',  'CR-65: daily chance of an eligible airport to publish a Special Op.'),
 ('airport_dev_ops_max_per_day',      '3',     'CR-65: new Special Ops per day, world-wide.'),
 ('airport_dev_ops_expiry_days',      '7',     'CR-65: board life of a Special Op shipment nobody has started.'),
 ('airport_dev_ops_shipments',        '2',     'CR-65: relay shipments per Special Op (each one a full rotation).'),
 ('airport_dev_ops_range_min_pct',    '0.8',   'CR-65: destination at least this share of the chosen type range.'),
 ('airport_dev_ops_range_max_pct',    '0.95',  'CR-65: destination at most this share of the chosen type range.'),
 ('airport_dev_ops_cargo_pct',        '0.6',   'CR-65: shipment mass as a share of the chosen type cargo capacity.'),
 ('airport_dev_ops_base_fee',         '1500',  'CR-65: fixed part of each shipment reward (SC), before the multiplier.'),
 ('airport_dev_ops_reward_mult',      '1.25',  'CR-65: multiplier of the relay reward (frozen when the op is published).'),
 ('airport_dev_ops_cooldown_base_days','10',   'CR-65: days between Special Ops of one airport at the lowest eligible level.'),
 ('airport_dev_ops_cooldown_step_days','2',    'CR-65: each level above that shortens the cooldown by this many days.'),
 ('airport_dev_ops_cooldown_min_days', '2',    'CR-65: shortest cooldown (days).')
ON CONFLICT (key) DO NOTHING;
UPDATE public.economy_config SET value = 'false'::jsonb WHERE key IN ('airport_dev_enabled','airport_dev_decay_enabled') AND jsonb_typeof(value) = 'string';

CREATE OR REPLACE FUNCTION public.airport_dev_config_ok(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN k NOT LIKE 'airport\_dev\_%' THEN true
    WHEN k IN ('airport_dev_enabled','airport_dev_decay_enabled') THEN jsonb_typeof(v) = 'boolean'
    WHEN v IS NULL OR jsonb_typeof(v) <> 'number' THEN false
    ELSE (v #>> '{}')::numeric BETWEEN
      CASE k WHEN 'airport_dev_max_level' THEN 2 WHEN 'airport_dev_target_mult' THEN 0.05 WHEN 'airport_dev_owner_daily_pct' THEN 0.01
             WHEN 'airport_dev_decay_grace_days' THEN 1 WHEN 'airport_dev_fbo_l2_min_level' THEN 1 WHEN 'airport_dev_ops_min_level' THEN 2
             WHEN 'airport_dev_ops_expiry_days' THEN 1 WHEN 'airport_dev_ops_shipments' THEN 1 WHEN 'airport_dev_ops_range_min_pct' THEN 0.1
             WHEN 'airport_dev_ops_range_max_pct' THEN 0.1 WHEN 'airport_dev_ops_cargo_pct' THEN 0.05 WHEN 'airport_dev_ops_cooldown_min_days' THEN 1
             ELSE 0 END
    AND
      CASE k WHEN 'airport_dev_max_level' THEN 10 WHEN 'airport_dev_step_pct' THEN 2 WHEN 'airport_dev_target_mult' THEN 10
             WHEN 'airport_dev_owner_daily_pct' THEN 1 WHEN 'airport_dev_web_weight' THEN 1 WHEN 'airport_dev_min_nm' THEN 500
             WHEN 'airport_dev_decay_grace_days' THEN 365 WHEN 'airport_dev_decay_pct_per_day' THEN 1 WHEN 'airport_dev_fbo_l2_min_level' THEN 10
             WHEN 'airport_dev_ops_min_level' THEN 10 WHEN 'airport_dev_ops_daily_chance' THEN 1 WHEN 'airport_dev_ops_max_per_day' THEN 50
             WHEN 'airport_dev_ops_expiry_days' THEN 60 WHEN 'airport_dev_ops_shipments' THEN 6 WHEN 'airport_dev_ops_range_min_pct' THEN 1
             WHEN 'airport_dev_ops_range_max_pct' THEN 1 WHEN 'airport_dev_ops_cargo_pct' THEN 1 WHEN 'airport_dev_ops_base_fee' THEN 100000
             WHEN 'airport_dev_ops_reward_mult' THEN 5 WHEN 'airport_dev_ops_cooldown_base_days' THEN 60 WHEN 'airport_dev_ops_cooldown_step_days' THEN 30
             WHEN 'airport_dev_ops_cooldown_min_days' THEN 60
             ELSE -1 END
  END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'airport_dev_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT airport_dev_config_bounds CHECK (public.airport_dev_config_ok(key, value));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.airport_dev_cfg(k text, d numeric) RETURNS numeric
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce((SELECT CASE WHEN jsonb_typeof(value) = 'number' THEN (value #>> '{}')::numeric END FROM public.economy_config WHERE key = k), d)
$$;
CREATE OR REPLACE FUNCTION public.airport_dev_on(k text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce((SELECT value = 'true'::jsonb FROM public.economy_config WHERE key = k), false)
$$;

-- 2) Tables (server-only: RLS on, no policies, no grants for players) ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.airport_dev_state (
  icao                   text PRIMARY KEY REFERENCES public.airports(icao),
  level                  smallint NOT NULL DEFAULT 1 CHECK (level >= 1),
  progress               numeric  NOT NULL DEFAULT 0 CHECK (progress >= 0),     -- 1.0 = bar full
  target_pax             numeric  NOT NULL CHECK (target_pax > 0),             -- frozen when the level was entered
  target_cargo_kg        numeric  NOT NULL CHECK (target_cargo_kg > 0),
  level_since            timestamptz NOT NULL DEFAULT now(),
  last_traffic_at        timestamptz,
  ops_cooldown_until     timestamptz,
  frozen                 boolean NOT NULL DEFAULT false,
  frozen_reason          text,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS airport_dev_state_level_idx ON public.airport_dev_state (level DESC, progress DESC, icao);

CREATE TABLE IF NOT EXISTS public.airport_dev_facts (
  flight_id    uuid NOT NULL REFERENCES public.flights(id) ON DELETE CASCADE,
  icao         text NOT NULL,
  role         text NOT NULL CHECK (role IN ('DEP','ARR')),
  completed_at timestamptz NOT NULL,
  owner_id     uuid NOT NULL,
  company_id   uuid NOT NULL,
  level        smallint NOT NULL,          -- airport level when counted: credit belongs to that bar only
  pax          integer NOT NULL DEFAULT 0,
  cargo_kg     integer NOT NULL DEFAULT 0,
  weight       numeric NOT NULL,
  raw_pct      numeric NOT NULL,           -- share of the bar before the daily owner cap
  credit       numeric NOT NULL,           -- share actually added to the bar
  voided       boolean NOT NULL DEFAULT false,
  PRIMARY KEY (flight_id, icao)
);
CREATE INDEX IF NOT EXISTS airport_dev_facts_owner_day ON public.airport_dev_facts (icao, owner_id, completed_at);
CREATE INDEX IF NOT EXISTS airport_dev_facts_recent ON public.airport_dev_facts (completed_at);

CREATE TABLE IF NOT EXISTS public.airport_dev_events (
  id          bigserial PRIMARY KEY,
  icao        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('LEVEL_UP','LEVEL_DOWN','SPECIAL_OPS','FREEZE','UNFREEZE','ADMIN_SET')),
  from_level  smallint,
  to_level    smallint,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS airport_dev_events_icao ON public.airport_dev_events (icao, created_at DESC);

CREATE TABLE IF NOT EXISTS public.airport_special_ops (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  origin_icao     text NOT NULL REFERENCES public.airports(icao),
  dest_icao       text NOT NULL REFERENCES public.airports(icao),
  origin_level    smallint NOT NULL,
  aircraft_type_id text NOT NULL,
  tier            smallint NOT NULL,
  distance_nm     numeric NOT NULL,
  cargo_kg        integer NOT NULL,
  shipments       smallint NOT NULL,
  reward_each     numeric NOT NULL,
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CLOSED')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  closed_at       timestamptz
);
CREATE INDEX IF NOT EXISTS airport_special_ops_active ON public.airport_special_ops (origin_icao) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS airport_special_ops_created ON public.airport_special_ops (created_at);

CREATE TABLE IF NOT EXISTS public.airport_dev_tick_state (
  id        boolean PRIMARY KEY DEFAULT true CHECK (id),
  last_day  date,
  last_at   timestamptz
);
INSERT INTO public.airport_dev_tick_state (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.coop_cargo_contracts ADD COLUMN IF NOT EXISTS special_ops_id uuid REFERENCES public.airport_special_ops(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS coop_contracts_special_ops_idx ON public.coop_cargo_contracts (special_ops_id) WHERE special_ops_id IS NOT NULL;

ALTER TABLE public.airport_dev_state      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.airport_dev_facts      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.airport_dev_events     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.airport_special_ops    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.airport_dev_tick_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.airport_dev_state, public.airport_dev_facts, public.airport_dev_events, public.airport_special_ops,
  public.airport_dev_tick_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.airport_dev_state, public.airport_dev_facts, public.airport_dev_events, public.airport_special_ops,
  public.airport_dev_tick_state TO service_role;
REVOKE ALL ON SEQUENCE public.airport_dev_events_id_seq FROM PUBLIC, anon, authenticated;

-- 3) The level never scales PAX / cargo / freighter pools any more (D: demand untouched) ---------------------------------------------
--    Every '0.1 x f(development_level)' pool term becomes '0'. Fuel terms (development_multiplier) are not matched and stay.
DO $cr65pool$
DECLARE p record; d text; n text; cnt int;
  re text := '0\.1\s*\*\s*(\(\s*greatest\(\s*[a-z]+\.development_level\s*,\s*1\s*\)\s*-\s*1\s*\)|greatest\(\s*0\s*,\s*(coalesce\(\s*[a-z]+\.development_level\s*,\s*1\s*\)|[a-z]+\.development_level)\s*-\s*1\s*\))';
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('public.passenger_capacity(text)', 1), ('public.cargo_capacity(text)', 1), ('public.freighter_capacity(text)', 1),
    ('public.radar_airport_metrics()', 1), ('public.radar_airport_metrics(text[])', 1), ('public.radar_snapshot_refresh(boolean)', 1)
  ) AS v(fn, expected)
  LOOP
    IF to_regprocedure(p.fn) IS NULL THEN RAISE EXCEPTION 'CR-65 pool patch: % missing', p.fn; END IF;
    d := pg_get_functiondef(p.fn::regprocedure);
    CONTINUE WHEN position('/*CR65:pool*/' IN d) > 0;
    SELECT count(*) INTO cnt FROM regexp_matches(d, re, 'gi');
    IF cnt <> p.expected THEN RAISE EXCEPTION 'CR-65 pool patch: % has % pool terms (expected %) — send its definition first', p.fn, cnt, p.expected; END IF;
    n := regexp_replace(d, re, '0.0 /*CR65:pool*/', 'gi');      -- 0.0 keeps the numeric scale of the old 0.1 term
    EXECUTE n;
  END LOOP;
END $cr65pool$;

-- 4) Targets, ingest and voids -----------------------------------------------------------------------------------------------------
-- Pools without the level (after section 3 the capacity functions no longer read it).
CREATE OR REPLACE FUNCTION public.airport_dev_targets(p_icao text, p_level int)
RETURNS TABLE(pax numeric, cargo_kg numeric) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT greatest(coalesce(public.passenger_capacity(p_icao), 0), 1)
           * (1 + airport_dev_cfg('airport_dev_step_pct', 0.25) * greatest(p_level - 1, 0)) * airport_dev_cfg('airport_dev_target_mult', 1),
         greatest(coalesce(public.cargo_capacity(p_icao), 0), 1)
           * (1 + airport_dev_cfg('airport_dev_step_pct', 0.25) * greatest(p_level - 1, 0)) * airport_dev_cfg('airport_dev_target_mult', 1)
$$;

CREATE OR REPLACE FUNCTION public.airport_dev_state_row(p_icao text) RETURNS public.airport_dev_state
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE st airport_dev_state%ROWTYPE; t record;
BEGIN
  SELECT * INTO st FROM airport_dev_state WHERE icao = p_icao FOR UPDATE;
  IF FOUND THEN RETURN st; END IF;
  SELECT * INTO t FROM airport_dev_targets(p_icao, 1);
  INSERT INTO airport_dev_state (icao, level, progress, target_pax, target_cargo_kg)
    VALUES (p_icao, 1, 0, t.pax, t.cargo_kg) ON CONFLICT (icao) DO NOTHING;
  SELECT * INTO st FROM airport_dev_state WHERE icao = p_icao FOR UPDATE;
  RETURN st;
END $$;

-- One settled flight -> at most two facts (DEP, ARR). Idempotent (PK flight_id, icao).
CREATE OR REPLACE FUNCTION public.airport_dev_ingest(p_flight uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f flights%ROWTYPE; owner uuid; pax int; kg int; nm numeric; w numeric; ops boolean := false; made int := 0;
  r record; st airport_dev_state%ROWTYPE; raw numeric; used numeric; credit numeric; day0 timestamptz;
BEGIN
  IF NOT airport_dev_on('airport_dev_enabled') THEN RETURN 0; END IF;
  SELECT * INTO f FROM flights WHERE id = p_flight;
  IF NOT FOUND OR f.status <> 'COMPLETED' OR f.completed_at IS NULL THEN RETURN 0; END IF;
  IF coalesce(f.estimate->>'ferry', 'false') = 'true' OR f.origin_icao = f.destination_icao THEN RETURN 0; END IF;
  nm := coalesce(specialization_jnum(f.settlement->'distance_nm'), f.distance_nm, 0);
  IF nm < airport_dev_cfg('airport_dev_min_nm', 20) THEN RETURN 0; END IF;
  pax := greatest(coalesce(f.passengers, 0), 0);
  kg := round(greatest(coalesce(specialization_jnum(f.settlement->'cargo_kg'), specialization_jnum(f.estimate->'cargo_kg'), 0), 0))::int;
  IF f.estimate ? 'coop_leg_id' THEN
    IF specialization_jnum(f.settlement->'coop'->'cargo_factor') = 0 THEN kg := 0; END IF;     -- destroyed relay cargo
    SELECT k.special_ops_id IS NOT NULL INTO ops FROM coop_cargo_contracts k
     WHERE k.id = nullif(f.estimate->'coop'->>'contract_id', '')::uuid;
    ops := coalesce(ops, false);
  END IF;
  IF pax + kg <= 0 THEN RETURN 0; END IF;
  SELECT c.user_id INTO owner FROM companies c WHERE c.id = f.company_id;
  IF owner IS NULL THEN RETURN 0; END IF;
  w := CASE WHEN f.execution_source = 'ACARS_AGENT' THEN 1 ELSE airport_dev_cfg('airport_dev_web_weight', 0.5) END;
  day0 := date_trunc('day', f.completed_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

  FOR r IN SELECT * FROM (VALUES (1, f.origin_icao, 'DEP'), (2, f.destination_icao, 'ARR')) v(n, icao, role)
            WHERE NOT (ops AND v.role = 'DEP') ORDER BY v.icao LOOP                -- fixed lock order between two airports
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM airports a WHERE a.icao = r.icao);
    CONTINUE WHEN EXISTS (SELECT 1 FROM airport_dev_facts x WHERE x.flight_id = f.id AND x.icao = r.icao);
    st := airport_dev_state_row(r.icao);
    raw := w * (pax / st.target_pax + kg / st.target_cargo_kg);
    SELECT coalesce(sum(x.credit), 0) INTO used FROM airport_dev_facts x
     WHERE x.icao = r.icao AND x.owner_id = owner AND x.level = st.level AND NOT x.voided
       AND x.completed_at >= day0 AND x.completed_at < day0 + interval '1 day';
    credit := CASE WHEN st.frozen OR st.level >= airport_dev_cfg('airport_dev_max_level', 5) THEN 0
                   ELSE least(raw, greatest(0, airport_dev_cfg('airport_dev_owner_daily_pct', 0.2) - used)) END;
    INSERT INTO airport_dev_facts (flight_id, icao, role, completed_at, owner_id, company_id, level, pax, cargo_kg, weight, raw_pct, credit)
      VALUES (f.id, r.icao, r.role, f.completed_at, owner, f.company_id, st.level, pax, kg, w, round(raw, 6), round(credit, 6))
      ON CONFLICT (flight_id, icao) DO NOTHING;
    IF FOUND THEN
      UPDATE airport_dev_state SET progress = progress + round(credit, 6), last_traffic_at = greatest(coalesce(last_traffic_at, f.completed_at), f.completed_at),
             updated_at = now()
       WHERE icao = r.icao;
      made := made + 1;
    END IF;
  END LOOP;
  RETURN made;
END $$;

CREATE OR REPLACE FUNCTION public.airport_dev_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  BEGIN
    PERFORM public.airport_dev_ingest(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'airport_dev_ingest(%) failed: %', NEW.id, SQLERRM;    -- never blocks settlement
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS flights_airport_dev ON public.flights;
CREATE CONSTRAINT TRIGGER flights_airport_dev
  AFTER UPDATE OF status ON public.flights
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status = 'COMPLETED' AND OLD.status IS DISTINCT FROM 'COMPLETED')
  EXECUTE FUNCTION public.airport_dev_trigger();

-- CR-60 clawback (or an admin void): the flight leaves the bar it was counted in; a level already reached is never taken back.
CREATE OR REPLACE FUNCTION public.airport_dev_void(p_flight uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN SELECT x.icao, x.level, x.credit FROM airport_dev_facts x WHERE x.flight_id = p_flight AND NOT x.voided ORDER BY x.icao LOOP
    UPDATE airport_dev_facts SET voided = true WHERE flight_id = p_flight AND icao = r.icao;
    UPDATE airport_dev_state SET progress = greatest(0, progress - r.credit), updated_at = now()
     WHERE icao = r.icao AND level = r.level;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.airport_dev_clawback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE fid uuid;
BEGIN
  BEGIN
    fid := substring(NEW.idempotency_key FROM 'flight:([0-9a-fA-F-]{36}):CLAWBACK')::uuid;
    IF fid IS NOT NULL THEN PERFORM public.airport_dev_void(fid); END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'airport_dev_clawback: %', SQLERRM;                   -- never block a ledger insert
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS airport_dev_clawback ON public.company_ledger;
CREATE TRIGGER airport_dev_clawback AFTER INSERT ON public.company_ledger
  FOR EACH ROW WHEN (NEW.entry_type = 'FLIGHT_CLAWBACK') EXECUTE FUNCTION public.airport_dev_clawback();

-- 5) Airport Special Ops (CR-32 relay contracts grouped under one op) --------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.airport_dev_ops_cooldown(p_level int) RETURNS interval
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT make_interval(days => greatest(airport_dev_cfg('airport_dev_ops_cooldown_min_days', 2),
           airport_dev_cfg('airport_dev_ops_cooldown_base_days', 10)
           - airport_dev_cfg('airport_dev_ops_cooldown_step_days', 2) * greatest(p_level - airport_dev_cfg('airport_dev_ops_min_level', 2), 0))::int)
$$;

CREATE OR REPLACE FUNCTION public.airport_dev_spawn_op(p_icao text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE st airport_dev_state%ROWTYPE; o airports%ROWTYPE; t aircraft_types%ROWTYPE; dst record; kg int; reward numeric;
  op uuid; n int := greatest(1, airport_dev_cfg('airport_dev_ops_shipments', 2)::int); i int; cat text;
  rmin numeric; rmax numeric; dlat numeric; hub_age int;
  expiry int := airport_dev_cfg('airport_dev_ops_expiry_days', 7)::int;
BEGIN
  SELECT * INTO st FROM airport_dev_state WHERE icao = p_icao FOR UPDATE;
  IF NOT FOUND OR st.frozen OR st.level < airport_dev_cfg('airport_dev_ops_min_level', 2) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM airport_special_ops s WHERE s.origin_icao = p_icao AND s.status = 'ACTIVE') THEN RETURN NULL; END IF;
  SELECT * INTO o FROM airports WHERE icao = p_icao;
  -- a type that really flies in the network (last 30 days), can carry relay cargo and can leave this runway
  SELECT x.* INTO t FROM aircraft_types x
   WHERE x.active AND x.cargo_kg >= 100 AND x.range_nm >= 200
     AND (x.id IN (SELECT DISTINCT k.aircraft_type_id FROM flight_career_facts k WHERE k.completed_at > now() - interval '30 days')
          OR NOT EXISTS (SELECT 1 FROM flight_career_facts k WHERE k.completed_at > now() - interval '30 days'))
     AND mission_runway_ok(x.id, p_icao, false)
   ORDER BY random() LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  rmin := t.range_nm * airport_dev_cfg('airport_dev_ops_range_min_pct', 0.8);
  rmax := t.range_nm * greatest(airport_dev_cfg('airport_dev_ops_range_max_pct', 0.95), airport_dev_cfg('airport_dev_ops_range_min_pct', 0.8));
  dlat := rmax / 60.0 + 0.5;
  SELECT c.icao, c.nm INTO dst FROM (
    SELECT a.icao, airport_distance_nm(o.lat, o.lon, a.lat, a.lon)::numeric AS nm FROM airports a
     WHERE a.icao <> p_icao AND a.size >= 2 AND a.airport_type NOT IN ('closed','heliport','seaplane_base','balloonport')
       AND a.lat BETWEEN o.lat - dlat AND o.lat + dlat
     ORDER BY random()) c
   WHERE c.nm BETWEEN rmin AND rmax AND mission_runway_ok(t.id, c.icao, true)
   LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  kg := greatest(50, round(t.cargo_kg * airport_dev_cfg('airport_dev_ops_cargo_pct', 0.6) / 10) * 10)::int;
  reward := round((airport_dev_cfg('airport_dev_ops_base_fee', 1500)
                   + dst.nm * kg / 1000.0 * coop_cfg('coop_reward_sc_per_t_nm', 10) * coop_cfg('coop_relay_multiplier', 1.3))
                  * airport_dev_cfg('airport_dev_ops_reward_mult', 1.25), 0);
  INSERT INTO airport_special_ops (origin_icao, dest_icao, origin_level, aircraft_type_id, tier, distance_nm, cargo_kg, shipments,
                                   reward_each, expires_at)
    VALUES (p_icao, dst.icao, st.level, t.id, t.tier, round(dst.nm, 1), kg, n, reward, now() + make_interval(days => expiry))
    RETURNING id INTO op;
  -- the relay board expires a contract coop_hub_expiry_days after hub_since: back-date it so the board shows our expiry
  hub_age := greatest(0, coop_cfg('coop_hub_expiry_days', 14)::int - expiry);
  cat := (ARRAY['MINING_OFFSHORE','ELECTRONICS','AEROSPACE_AUTO','ECOMMERCE_LUXURY'])[1 + floor(random() * 4)::int];
  FOR i IN 1..n LOOP
    INSERT INTO coop_cargo_contracts (origin_icao, final_dest_icao, current_icao, cargo_category, cargo_kg, total_distance_nm,
                                      total_reward, rate_per_nm, min_distance_to_dest_nm, special_ops_id, hub_since, board_at)
      VALUES (p_icao, dst.icao, p_icao, cat, kg, coop_gc_nm(p_icao, dst.icao), reward,
              round(reward / greatest(coop_gc_nm(p_icao, dst.icao), 1), 4), coop_gc_nm(p_icao, dst.icao), op,
              now() - make_interval(days => hub_age), now());
  END LOOP;
  UPDATE airport_dev_state SET ops_cooldown_until = now() + airport_dev_ops_cooldown(st.level), updated_at = now() WHERE icao = p_icao;
  INSERT INTO airport_dev_events (icao, kind, from_level, to_level, detail)
    VALUES (p_icao, 'SPECIAL_OPS', st.level, st.level,
            jsonb_build_object('op', op, 'dest', dst.icao, 'type', t.id, 'tier', t.tier, 'nm', round(dst.nm), 'kg', kg, 'shipments', n, 'reward_each', reward));
  RETURN op;
END $$;

-- Shipments nobody started expire with the op; shipments already under way finish under the normal relay rules.
CREATE OR REPLACE FUNCTION public.airport_dev_close_ops() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int := 0; k record;
BEGIN
  FOR k IN SELECT c.id FROM coop_cargo_contracts c JOIN airport_special_ops s ON s.id = c.special_ops_id
            WHERE s.expires_at < now() AND c.status = 'AVAILABLE' AND c.legs_count = 0
              AND NOT EXISTS (SELECT 1 FROM coop_cargo_legs l WHERE l.contract_id = c.id)
            FOR UPDATE OF c SKIP LOCKED LOOP
    UPDATE coop_cargo_contracts SET status = 'EXPIRED', closed_at = now() WHERE id = k.id AND status = 'AVAILABLE';
  END LOOP;
  UPDATE airport_special_ops s SET status = 'CLOSED', closed_at = now()
   WHERE s.status = 'ACTIVE'
     AND NOT EXISTS (SELECT 1 FROM coop_cargo_contracts c WHERE c.special_ops_id = s.id AND c.status IN ('AVAILABLE','RESERVED','IN_FLIGHT'));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- 6) Daily tick (pg_cron 03:15 UTC). Level-ups, decay, airports sync, Special Ops. One run per UTC day; p_force for admin. ------
CREATE OR REPLACE FUNCTION public.airport_dev_set_level(p_icao text, p_level int, p_progress numeric, p_kind text, p_by uuid, p_detail jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE st airport_dev_state%ROWTYPE; t record;
BEGIN
  st := airport_dev_state_row(p_icao);
  SELECT * INTO t FROM airport_dev_targets(p_icao, p_level);
  UPDATE airport_dev_state SET level = p_level, progress = greatest(0, p_progress), target_pax = t.pax, target_cargo_kg = t.cargo_kg,
         level_since = now(), updated_at = now()
   WHERE icao = p_icao;
  UPDATE airports SET development_level = p_level WHERE icao = p_icao AND development_level IS DISTINCT FROM p_level;
  INSERT INTO airport_dev_events (icao, kind, from_level, to_level, detail, created_by)
    VALUES (p_icao, p_kind, st.level, p_level, coalesce(p_detail, '{}'::jsonb), p_by);
END $$;

CREATE OR REPLACE FUNCTION public.airport_dev_tick(p_force boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ts airport_dev_tick_state%ROWTYPE; today date := (now() AT TIME ZONE 'UTC')::date; r record;
  ups int := 0; downs int := 0; decayed int := 0; ops int := 0; closed int := 0; room int; days int;
  maxl int := airport_dev_cfg('airport_dev_max_level', 5)::int;
  grace interval := make_interval(days => airport_dev_cfg('airport_dev_decay_grace_days', 14)::int);
  drain numeric := airport_dev_cfg('airport_dev_decay_pct_per_day', 0.02);
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('smoothsky.airport_dev_tick')) THEN RETURN jsonb_build_object('skipped', 'locked'); END IF;
  SELECT * INTO ts FROM airport_dev_tick_state WHERE id FOR UPDATE;
  IF NOT airport_dev_on('airport_dev_enabled') THEN RETURN jsonb_build_object('skipped', 'disabled'); END IF;
  IF NOT p_force AND ts.last_day IS NOT NULL AND ts.last_day >= today THEN RETURN jsonb_build_object('skipped', 'done_today'); END IF;
  days := least(30, greatest(1, CASE WHEN ts.last_day IS NULL THEN 1 ELSE today - ts.last_day END));

  -- a) level-ups (one level per tick; the overflow of a full bar is not carried over)
  FOR r IN SELECT icao, level FROM airport_dev_state WHERE NOT frozen AND progress >= 1 AND level < maxl ORDER BY icao LOOP
    PERFORM airport_dev_set_level(r.icao, r.level + 1, 0, 'LEVEL_UP', NULL, jsonb_build_object('reason', 'bar full'));
    ups := ups + 1;
  END LOOP;

  -- b) decay (switch, default OFF): drain the bar; the level drops only from an empty bar (restart at 50 % of the lower bar)
  IF airport_dev_on('airport_dev_decay_enabled') AND drain > 0 THEN
    FOR r IN SELECT icao, level, progress FROM airport_dev_state
              WHERE NOT frozen AND (level > 1 OR progress > 0) AND coalesce(last_traffic_at, level_since) < now() - grace
              ORDER BY icao LOOP
      IF r.progress > 0 THEN
        UPDATE airport_dev_state SET progress = greatest(0, progress - drain * days), updated_at = now() WHERE icao = r.icao;
        decayed := decayed + 1;
      ELSIF r.level > 1 THEN
        PERFORM airport_dev_set_level(r.icao, r.level - 1, 0.5, 'LEVEL_DOWN', NULL, jsonb_build_object('reason', 'no traffic'));
        downs := downs + 1;
      END IF;
    END LOOP;
  END IF;

  -- c) Special Ops: close finished / expired ones, then publish new ones (rare: daily chance, world-wide cap per 24 h)
  closed := airport_dev_close_ops();
  room := airport_dev_cfg('airport_dev_ops_max_per_day', 3)::int
          - (SELECT count(*)::int FROM airport_special_ops WHERE created_at > now() - interval '24 hours');
  IF room > 0 THEN
    FOR r IN SELECT s.icao FROM airport_dev_state s
              WHERE NOT s.frozen AND s.level >= airport_dev_cfg('airport_dev_ops_min_level', 2)
                AND (s.ops_cooldown_until IS NULL OR s.ops_cooldown_until <= now())
                AND NOT EXISTS (SELECT 1 FROM airport_special_ops o WHERE o.origin_icao = s.icao AND o.status = 'ACTIVE')
                AND random() < airport_dev_cfg('airport_dev_ops_daily_chance', 0.15)
              ORDER BY random() LOOP
      EXIT WHEN ops >= room;
      IF airport_dev_spawn_op(r.icao) IS NOT NULL THEN ops := ops + 1; END IF;
    END LOOP;
  END IF;

  UPDATE airport_dev_tick_state SET last_day = today, last_at = now() WHERE id;
  RETURN jsonb_build_object('level_ups', ups, 'level_downs', downs, 'decayed', decayed, 'ops_published', ops, 'ops_closed', closed);
END $$;

-- 7) Player reads (aggregates only; no company names, no per-owner numbers) ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.airport_dev_next_tick() RETURNS timestamptz
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN now() < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '3 hours 15 minutes'
              THEN date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '3 hours 15 minutes'
              ELSE date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '1 day 3 hours 15 minutes' END
$$;

CREATE OR REPLACE FUNCTION public.airport_development_card(p_icao text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE st airport_dev_state%ROWTYPE; code text := upper(trim(p_icao)); op airport_special_ops%ROWTYPE; tpax numeric; tkg numeric;
  maxl int := airport_dev_cfg('airport_dev_max_level', 5)::int; pax numeric := 0; kg numeric := 0; airlines int := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM airports WHERE icao = code) THEN RAISE EXCEPTION 'Unknown airport %', code; END IF;
  SELECT * INTO st FROM airport_dev_state WHERE icao = code;
  IF FOUND THEN
    SELECT coalesce(sum(x.pax * x.weight), 0), coalesce(sum(x.cargo_kg * x.weight), 0), count(DISTINCT x.owner_id)
      INTO pax, kg, airlines
      FROM airport_dev_facts x WHERE x.icao = code AND x.level = st.level AND NOT x.voided AND x.credit > 0;
    tpax := st.target_pax; tkg := st.target_cargo_kg;
  ELSE
    SELECT g.pax, g.cargo_kg INTO tpax, tkg FROM airport_dev_targets(code, 1) g;
  END IF;
  SELECT * INTO op FROM airport_special_ops WHERE origin_icao = code AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1;
  RETURN jsonb_build_object(
    'icao', code, 'enabled', airport_dev_on('airport_dev_enabled'),
    'level', coalesce(st.level, 1), 'max_level', maxl,
    'progress_pct', round(least(coalesce(st.progress, 0), 1) * 100, 1),
    'target_pax', round(tpax), 'target_cargo_kg', round(tkg),
    'moved_pax', round(pax), 'moved_cargo_kg', round(kg), 'airlines', airlines,
    'level_since', st.level_since, 'frozen', coalesce(st.frozen, false), 'next_tick_at', airport_dev_next_tick(),
    'ops_min_level', airport_dev_cfg('airport_dev_ops_min_level', 2)::int,
    'fbo_l2_min_level', airport_dev_cfg('airport_dev_fbo_l2_min_level', 3)::int,
    'special_ops', CASE WHEN op.id IS NULL THEN NULL ELSE jsonb_build_object('id', op.id, 'dest_icao', op.dest_icao, 'expires_at', op.expires_at) END);
END $$;

CREATE OR REPLACE FUNCTION public.special_ops_map()
RETURNS TABLE(id uuid, origin_icao text, dest_icao text, origin_lat double precision, origin_lon double precision,
              dest_lat double precision, dest_lon double precision, tier smallint, open_shipments integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT s.id, s.origin_icao, s.dest_icao, o.lat, o.lon, d.lat, d.lon, s.tier,
         (SELECT count(*)::int FROM coop_cargo_contracts c WHERE c.special_ops_id = s.id AND c.status IN ('AVAILABLE','RESERVED','IN_FLIGHT'))
    FROM airport_special_ops s JOIN airports o ON o.icao = s.origin_icao JOIN airports d ON d.icao = s.dest_icao
   WHERE s.status = 'ACTIVE'
     AND EXISTS (SELECT 1 FROM coop_cargo_contracts c WHERE c.special_ops_id = s.id AND c.status IN ('AVAILABLE','RESERVED','IN_FLIGHT'))
   ORDER BY s.created_at DESC
   LIMIT 60;
END $$;

CREATE OR REPLACE FUNCTION public.special_ops_detail(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE s airport_special_ops%ROWTYPE; t aircraft_types%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  SELECT * INTO s FROM airport_special_ops WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO t FROM aircraft_types WHERE id = s.aircraft_type_id;
  RETURN jsonb_build_object(
    'id', s.id, 'origin_icao', s.origin_icao, 'dest_icao', s.dest_icao, 'origin_level', s.origin_level,
    'origin_name', (SELECT name FROM airports WHERE icao = s.origin_icao), 'dest_name', (SELECT name FROM airports WHERE icao = s.dest_icao),
    'tier', s.tier, 'reference_type', t.manufacturer || ' ' || t.model, 'distance_nm', s.distance_nm, 'cargo_kg', s.cargo_kg,
    'shipments', s.shipments, 'reward_each', s.reward_each, 'status', s.status, 'created_at', s.created_at, 'expires_at', s.expires_at,
    'min_runway_ft', t.minimum_runway_ft,
    'contracts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status, 'current_icao', c.current_icao,
         'remaining_nm', c.min_distance_to_dest_nm, 'legs_count', c.legs_count, 'cargo_condition', c.cargo_condition) ORDER BY c.created_at, c.id)
       FROM coop_cargo_contracts c WHERE c.special_ops_id = s.id), '[]'::jsonb));
END $$;

-- 8) Admin -------------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_airport_dev_list(p_cursor_level int DEFAULT NULL, p_cursor_progress numeric DEFAULT NULL,
                                                         p_cursor_icao text DEFAULT NULL, p_limit int DEFAULT 20)
RETURNS TABLE(icao text, name text, size integer, level smallint, progress numeric, frozen boolean, frozen_reason text,
              last_traffic_at timestamptz, ops_cooldown_until timestamptz, owners_30d integer, top_owner_share numeric, active_op boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT s.icao, a.name, a.size::integer, s.level, round(s.progress, 4), s.frozen, s.frozen_reason, s.last_traffic_at, s.ops_cooldown_until,
         coalesce(o.owners, 0), o.top_share,
         EXISTS (SELECT 1 FROM airport_special_ops x WHERE x.origin_icao = s.icao AND x.status = 'ACTIVE')
    FROM airport_dev_state s JOIN airports a ON a.icao = s.icao
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS owners, round(max(c) / nullif(sum(c), 0), 3) AS top_share
        FROM (SELECT x.owner_id, sum(x.credit) AS c FROM airport_dev_facts x
               WHERE x.icao = s.icao AND NOT x.voided AND x.completed_at > now() - interval '30 days' GROUP BY x.owner_id) q) o ON true
   WHERE p_cursor_icao IS NULL OR (s.level, s.progress, s.icao) < (p_cursor_level::smallint, p_cursor_progress, p_cursor_icao)
   ORDER BY s.level DESC, s.progress DESC, s.icao DESC
   LIMIT least(greatest(coalesce(p_limit, 20), 1), 50);
END $$;

CREATE OR REPLACE FUNCTION public.admin_airport_dev_owners(p_icao text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((SELECT jsonb_agg(row_to_json(q) ORDER BY q.credit DESC) FROM (
    SELECT x.owner_id, (SELECT string_agg(DISTINCT c.icao_code, ', ') FROM companies c WHERE c.user_id = x.owner_id AND NOT c.is_personal) AS airlines,
           count(*) AS flights, round(sum(x.credit), 4) AS credit, round(sum(x.raw_pct), 4) AS raw, sum(x.pax) AS pax, sum(x.cargo_kg) AS cargo_kg,
           count(*) FILTER (WHERE x.voided) AS voided
      FROM airport_dev_facts x WHERE x.icao = upper(trim(p_icao)) AND x.completed_at > now() - interval '30 days'
     GROUP BY x.owner_id LIMIT 50) q), '[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.admin_airport_dev_freeze(p_icao text, p_frozen boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE code text := upper(trim(p_icao)); st airport_dev_state%ROWTYPE;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'A reason is required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM airports WHERE icao = code) THEN RAISE EXCEPTION 'Unknown airport %', code; END IF;
  st := airport_dev_state_row(code);
  UPDATE airport_dev_state SET frozen = coalesce(p_frozen, false), frozen_reason = CASE WHEN p_frozen THEN left(trim(p_reason), 300) END, updated_at = now()
   WHERE icao = code;
  INSERT INTO airport_dev_events (icao, kind, from_level, to_level, detail, created_by)
    VALUES (code, CASE WHEN p_frozen THEN 'FREEZE' ELSE 'UNFREEZE' END, st.level, st.level, jsonb_build_object('reason', left(trim(p_reason), 300)), auth.uid());
  RETURN jsonb_build_object('icao', code, 'frozen', coalesce(p_frozen, false));
END $$;

CREATE OR REPLACE FUNCTION public.admin_airport_dev_set(p_icao text, p_level int, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE code text := upper(trim(p_icao));
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'A reason is required'; END IF;
  IF p_level IS NULL OR p_level < 1 OR p_level > airport_dev_cfg('airport_dev_max_level', 5) THEN RAISE EXCEPTION 'Level out of range'; END IF;
  IF NOT EXISTS (SELECT 1 FROM airports WHERE icao = code) THEN RAISE EXCEPTION 'Unknown airport %', code; END IF;
  PERFORM airport_dev_set_level(code, p_level, 0, 'ADMIN_SET', auth.uid(), jsonb_build_object('reason', left(trim(p_reason), 300)));
  RETURN jsonb_build_object('icao', code, 'level', p_level);
END $$;

CREATE OR REPLACE FUNCTION public.admin_airport_dev_tick() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  RETURN airport_dev_tick(true);
END $$;

-- 9) Anchor patches: Maintenance Bay L2 gate, relay board / contract / sweep --------------------------------------------------------
DO $cr65$
DECLARE p record; d text; pos int;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    (1, 'public.upgrade_fob_module(uuid,text)', '/*CR65:bay*/',
        'IF b.maintenance_level >= 2 THEN RAISE EXCEPTION ''Maintenance Bay is already L2''' || chr(59) || ' END IF' || chr(59),
        'IF b.maintenance_level >= 2 THEN RAISE EXCEPTION ''Maintenance Bay is already L2''' || chr(59) || ' END IF' || chr(59)
        || ' IF airport_dev_on(''airport_dev_enabled'') AND coalesce((SELECT s.level FROM airport_dev_state s WHERE s.icao = b.airport_icao), 1)'
        || ' < airport_dev_cfg(''airport_dev_fbo_l2_min_level'', 3) THEN RAISE EXCEPTION ''Public Maintenance Bay L2 needs airport development level %'','
        || ' airport_dev_cfg(''airport_dev_fbo_l2_min_level'', 3)::int' || chr(59) || ' END IF' || chr(59) || ' /*CR65:bay*/'),
    (2, 'public.coop_sweep(integer)', '/*CR65:count*/',
        'AND world_event_id IS NULL /*CR47:count*/',
        'AND world_event_id IS NULL /*CR47:count*/ AND special_ops_id IS NULL /*CR65:count*/'),
    (3, 'public.get_coop_contract(uuid)', '/*CR65:contract*/',
        '''created_at'', k.created_at,',
        '''created_at'', k.created_at, ''special_ops_id'', k.special_ops_id /*CR65:contract*/,')
  ) AS v(n, fn, marker, old_text, new_text) ORDER BY n
  LOOP
    d := pg_get_functiondef(p.fn::regprocedure);
    CONTINUE WHEN position(p.marker IN d) > 0;
    pos := position(p.old_text IN d);
    IF pos = 0 THEN RAISE EXCEPTION 'CR-65 patch %: anchor % missing in %', p.n, p.marker, p.fn; END IF;
    IF position(p.old_text IN substr(d, pos + 1)) > 0 THEN RAISE EXCEPTION 'CR-65 patch %: anchor % not unique in %', p.n, p.marker, p.fn; END IF;
    BEGIN
      EXECUTE replace(d, p.old_text, p.new_text);
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'CR-65 patch % (%) failed: % [%]', p.n, p.fn, SQLERRM, SQLSTATE;
    END;
  END LOOP;
END $cr65$;

-- Relay board: new OUT column special_ops_level (NULL for ordinary relay) -> DROP + CREATE from the live text.
DO $$
DECLARE d text := pg_get_functiondef('public.get_coop_board(timestamptz,uuid,int)'::regprocedure); n text;
BEGIN
  IF position('special_ops_level' IN d) > 0 THEN RETURN; END IF;
  IF position('board_at timestamp with time zone, crisis_tag text)' IN d) = 0 OR position('k.crisis_tag /*CR47:board*/' IN d) = 0 THEN
    RAISE EXCEPTION 'CR-65: get_coop_board anchors missing (needs 0126)';
  END IF;
  n := replace(d, 'board_at timestamp with time zone, crisis_tag text)', 'board_at timestamp with time zone, crisis_tag text, special_ops_level smallint)');
  n := replace(n, 'k.crisis_tag /*CR47:board*/',
       'k.crisis_tag /*CR47:board*/, (SELECT so.origin_level FROM airport_special_ops so WHERE so.id = k.special_ops_id) /*CR65:board*/');
  DROP FUNCTION public.get_coop_board(timestamptz,uuid,int);
  EXECUTE n;
END $$;

-- 10) Radar map cells: + dev_level, dev_pct, ops (an active Special Op leaves this airport). New OUT columns -> DROP + CREATE. --------
DROP FUNCTION IF EXISTS public.radar_map_cell(integer, integer, integer, integer[]);
CREATE FUNCTION public.radar_map_cell(p_band integer, p_x integer, p_y integer, p_tiers integer[])
RETURNS TABLE(icao text, name text, lat double precision, lon double precision, size integer, cat smallint,
              pax_pct smallint, ops_7d integer, parked integer, fbo_n smallint, dev_level smallint, dev_pct smallint, ops boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  step numeric; lim integer; la0 numeric; lo0 numeric;
  tiers integer[] := coalesce((SELECT array_agg(DISTINCT t) FROM unnest(p_tiers) t WHERE t BETWEEN 1 AND 7), '{}');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  IF p_band = 0 THEN step := 360; lim := 400;
  ELSIF p_band = 1 THEN step := 15; lim := 250;
  ELSIF p_band = 2 THEN step := 5; lim := 600;
  ELSE RAISE EXCEPTION 'radar_map_cell: band must be 0, 1 or 2' USING ERRCODE = '22023'; END IF;
  IF p_band > 0 AND (p_x IS NULL OR p_y IS NULL OR p_x < 0 OR p_y < 0 OR p_x >= 360 / step OR p_y >= 180 / step) THEN
    RAISE EXCEPTION 'radar_map_cell: cell out of range' USING ERRCODE = '22023';
  END IF;
  PERFORM public.radar_snapshot_refresh(false);
  la0 := CASE WHEN p_band = 0 THEN -90 ELSE -90 + p_y * step END;
  lo0 := CASE WHEN p_band = 0 THEN -180 ELSE -180 + p_x * step END;
  RETURN QUERY
  SELECT a.icao, left(a.name, 40), a.lat, a.lon, a.size::integer,
         ((CASE WHEN (a.classification_source || ' ' || a.name) ~* 'military|air base|airbase|naval air|army air|raf |flughorst|air force' THEN 1 ELSE 0 END)
        + (CASE WHEN coalesce(a.runway_surface, '') ~* 'grass|turf|grs' THEN 2 ELSE 0 END))::smallint,
         s.pax_pct, coalesce(s.ops_7d, 0), coalesce(s.parked, 0), coalesce(s.fbo_n, 0::smallint),
         coalesce(d.level, 1::smallint), round(least(coalesce(d.progress, 0), 1) * 100)::smallint,
         EXISTS (SELECT 1 FROM public.airport_special_ops o WHERE o.origin_icao = a.icao AND o.status = 'ACTIVE')
    FROM public.airports a
    LEFT JOIN public.radar_airport_snapshot s ON s.icao = a.icao
    LEFT JOIN public.airport_dev_state d ON d.icao = a.icao AND (d.level > 1 OR d.progress > 0)
   WHERE a.lat >= la0 AND a.lat < la0 + CASE WHEN p_band = 0 THEN 181 ELSE step END
     AND a.lon >= lo0 AND a.lon < lo0 + CASE WHEN p_band = 0 THEN 361 ELSE step END
     AND (s.icao IS NOT NULL OR d.icao IS NOT NULL OR (a.size = ANY(tiers) AND (p_band > 0 OR a.size >= 6)))
   ORDER BY (s.icao IS NOT NULL OR d.icao IS NOT NULL) DESC,
            coalesce(s.ops_7d, 0) + 5 * coalesce(s.fbo_n, 0) + 3 * coalesce(s.parked, 0) + 10 * (coalesce(d.level, 1) - 1) DESC,
            a.size DESC, a.icao
   LIMIT lim;
END $$;

-- 11) Grants -------------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.airport_dev_cfg(text,numeric), public.airport_dev_on(text), public.airport_dev_targets(text,int),
  public.airport_dev_state_row(text), public.airport_dev_ingest(uuid), public.airport_dev_trigger(), public.airport_dev_void(uuid),
  public.airport_dev_clawback(), public.airport_dev_ops_cooldown(int), public.airport_dev_spawn_op(text), public.airport_dev_close_ops(),
  public.airport_dev_set_level(text,int,numeric,text,uuid,jsonb), public.airport_dev_tick(boolean), public.airport_dev_next_tick(),
  public.airport_development_card(text), public.special_ops_map(), public.special_ops_detail(uuid),
  public.admin_airport_dev_list(int,numeric,text,int), public.admin_airport_dev_owners(text), public.admin_airport_dev_freeze(text,boolean,text),
  public.admin_airport_dev_set(text,int,text), public.admin_airport_dev_tick(),
  public.radar_map_cell(integer,integer,integer,integer[]), public.get_coop_board(timestamptz,uuid,int)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.airport_development_card(text), public.special_ops_map(), public.special_ops_detail(uuid),
  public.admin_airport_dev_list(int,numeric,text,int), public.admin_airport_dev_owners(text), public.admin_airport_dev_freeze(text,boolean,text),
  public.admin_airport_dev_set(text,int,text), public.admin_airport_dev_tick(),
  public.radar_map_cell(integer,integer,integer,integer[]), public.get_coop_board(timestamptz,uuid,int)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.airport_dev_tick(boolean), public.airport_dev_ingest(uuid), public.airport_development_card(text),
  public.special_ops_map(), public.special_ops_detail(uuid), public.radar_map_cell(integer,integer,integer,integer[]),
  public.get_coop_board(timestamptz,uuid,int)
  TO service_role;
-- helpers read by patched player functions (upgrade_fob_module runs as SECURITY DEFINER owner, so no player grant is needed)

-- 12) Schedule (cron.schedule with an existing name updates the job) ----------------------------------------------------------------
SELECT cron.schedule('smoothsky-airport-dev', '15 3 * * *', 'SELECT public.airport_dev_tick(false)');

COMMIT;

-- Post-check (read-only):
--   SELECT key, value FROM economy_config WHERE key LIKE 'airport\_dev\_%' ORDER BY key;           -- 24 keys, enabled = false
--   SELECT p.oid::regprocedure FROM pg_proc p WHERE p.prosrc LIKE '%/*CR65:%' ORDER BY 1;           -- 6 pool + bay + sweep + contract + board
--   SELECT jobname, schedule FROM cron.job WHERE jobname = 'smoothsky-airport-dev';
--   SELECT count(*) FROM airports WHERE development_level <> 1;                                       -- 0 until levels are earned
-- Start (Admin -> Airport development, or SQL): UPDATE economy_config SET value = 'true'::jsonb WHERE key = 'airport_dev_enabled';
