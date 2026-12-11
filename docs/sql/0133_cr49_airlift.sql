-- 0133 — CR-49: Disaster Relief Airlift (community goal on top of CR-47 world events).
-- Manual, replayable migration (Supabase SQL Editor: DEV first, then PROD). A second run changes nothing.
-- REQUIRES on the target database: 0105 (CR-30 vacation dispatch gate: assert_aircraft_company_open), 0118 (CR-41b
-- Contract Hunter), 0126 (CR-47 world_events + '/*CR47:*/' anchors), 0128 (flight_career_facts + league_badges in the
-- dossier), 0132 (CR-50). pg_cron (enabled by 0126). The pre-check aborts cleanly otherwise.
-- Every UPDATE/DELETE carries a WHERE clause (pg_safeupdate on PROD). Frozen quotes (flights.estimate) and settled flights
-- (flights.settlement) are never written: the Airlift keeps its own rows keyed by flight_id.
--
-- What it is (decisions D1–D6 + "supply web", roadmap CR-49):
--   * One ACTIVE Airlift at a time, opened by the cron for a big CR-47 event (earthquake / storm tier 3, wildfire
--     >= crisis_fire_big_acres) created in the last airlift_event_max_age_hours. Admin can open one by hand.
--     Direction: SUPPLY_KG (quake, storm: tonnes INTO the zone) or EVAC_PAX (wildfire, volcano: passengers OUT of it).
--   * Zone = up to 3 forward strips (<= crisis_strip_max_nm, credit x airlift_strip_credit) + up to 3 gateways
--     (<= crisis_gateway_max_nm, size >= 4, runway >= 7000 ft, credit x1). Window airlift_window_hours (96 h).
--   * Goal scales with the community: active ACARS pilots of the last airlift_active_pilot_days x goal per pilot, clamped.
--   * No opt-in: every ACARS dispatch that matches the zone is enlisted automatically by an AFTER INSERT trigger on
--     flights ("you taxi, we do the rest"). The trigger never blocks or alters a dispatch (own exception handler).
--     A flight qualifies when: airline company, not ferry / mission / relay, ACARS tracking required, the other end is
--     outside airlift_zone_radius_nm of the epicentre, great circle >= airlift_min_nm, load >= min(airlift_min_load_kg|pax,
--     airlift_min_load_pct x type capacity).
--   * Reservation (E1/E2/D3): at dispatch the flight reserves least(load x credit factor, airlift_flight_reservation_pct x
--     goal, goal - delivered - reserved), atomically under the Airlift row lock. One open Airlift flight per pilot
--     (operator_id). Cancel / recall / abandon releases the reservation exactly once (trigger, status guard).
--   * Supply web (decided 2026-12-11): the n-th enlisted flight of the same pilot from the same REGION (any earlier
--     source airport of that pilot within airlift_origin_cluster_nm) counts 100 / 75 / 50 / 25 % (floor
--     airlift_origin_decay_floor_pct). Source = origin for SUPPLY, destination for EVAC. Frozen at dispatch.
--   * Credit at settlement (deferred trigger, same transaction as settle_flight, never blocks it): ACARS, landed by the
--     deadline, no ACARS review flags, tracked distance >= airlift_tracked_min_ratio x great circle, no severe landing
--     (cargo destroyed). Credit = least(reserved, load x factor). The flight's own frozen payout is untouched.
--   * RELIEF missions (SUPPLY) / MEDEVAC missions (EVAC, 1 patient = 1 PAX) and HUMANITARIAN relay tranches delivered to
--     their final airport for the SAME world event feed the bar without a reservation (decision 4): they keep their
--     frozen CR-47 payout and take no share of the Airlift bonus, but they count for badges and Pioneer.
--   * Final bonus (D2/D4/D1): pool = airlift_bonus_pool_pct x creditable payout of qualifying Airlift flights. At the end
--     progress >= 100 / 75 / 50 % pays 100 / 50 / 25 % of the pool. Owner share s (by companies.user_id, D5) of the whole
--     bar: full bonus up to airlift_solo_free_share (40 %), then linear down to airlift_solo_min_factor (50 %) at 100 %.
--     One AIRLIFT_BONUS ledger row per company, idempotency key airlift:<id>:bonus:<company>. The rest of the pool is
--     not paid (system sink). No SC ever moves between players.
--   * Deadline (D4): if progress >= airlift_extension_min_pct at the deadline, ONE extension of airlift_extension_hours.
--   * Success: delivered >= goal closes enlisting; the Airlift is finalised when the last open reservation lands (or at
--     the deadline). Badges only on success: PARTICIPANT per company with >= 1 qualifying flight, PIONEER top 3 pilots by
--     qualifying flights (tie-break: distinct source regions, credit, earliest), D6.
--   * Contract Hunter (CR-41b): qualifying Airlift flights become their own tile AIRLIFT (anchor patches /*CR49:*/).
--   * Dossier: 'airlift_badges' next to 'league_badges' (anchor patch, same request, no new endpoint).
--
-- Egress: players read one slim jsonb, get_airlift_board() (zone, progress, top 12 source regions, own rows), cached on
-- the client (staleTime 5 min, no polling, invalidated after own arrivals). Top 10 contributors only on click
-- (get_airlift_contributors). Tables are server-only (RLS, no player policies).
--
-- Rollback (manual):
--   SELECT cron.unschedule('smoothsky-airlift-tick');
--   UPDATE public.economy_config SET value = 'false' WHERE key = 'airlift_enabled';   -- no new Airlift, no enlisting
--   (Settled flights and paid bonuses stay; do not drop the tables while an Airlift is ACTIVE.)

BEGIN;

-- 0) Pre-check ------------------------------------------------------------------------------------------------------------
DO $$ BEGIN
  IF to_regprocedure('public.assert_aircraft_company_open(uuid)') IS NULL
     AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'assert_aircraft_company_open' AND pronamespace = 'public'::regnamespace)
    THEN RAISE EXCEPTION '0133 needs 0105 (CR-30 vacation dispatch gate) first'; END IF;
  IF to_regclass('public.world_events') IS NULL THEN RAISE EXCEPTION '0133 needs 0126 (CR-47) first'; END IF;
  IF to_regprocedure('public.act_as(uuid)') IS NULL THEN RAISE EXCEPTION '0133 needs 0117 (CR-32 act_as) first'; END IF;
  IF to_regclass('public.flight_career_facts') IS NULL THEN RAISE EXCEPTION '0133 needs 0128 first'; END IF;
  IF to_regprocedure('public.get_mission_board()') IS NULL THEN RAISE EXCEPTION '0133 needs 0132 (CR-50) first'; END IF;
END $$;

-- 1) Configuration (editable in admin; applies to new Airlifts / new dispatches, never to settled rows) -----------------
INSERT INTO public.economy_config(key, value, description) VALUES
  ('airlift_enabled',                 'true',   'CR-49: master switch (no new Airlift and no enlisting when false)'),
  ('airlift_window_hours',            '96',     'CR-49: Airlift duration'),
  ('airlift_extension_hours',         '24',     'CR-49: one-time extension at the deadline'),
  ('airlift_extension_min_pct',       '0.75',   'CR-49: progress needed at the deadline for the extension'),
  ('airlift_event_max_age_hours',     '24',     'CR-49: only events created within this window open an Airlift'),
  ('airlift_cooldown_hours',          '12',     'CR-49: pause after an Airlift ends before the next one opens'),
  ('airlift_active_pilot_days',       '7',      'CR-49: window for counting active ACARS pilots (goal scaling)'),
  ('airlift_goal_kg_per_pilot',       '1500',   'CR-49: SUPPLY goal per active pilot (kg)'),
  ('airlift_goal_kg_min',             '6000',   'CR-49: SUPPLY goal minimum (kg)'),
  ('airlift_goal_kg_max',             '300000', 'CR-49: SUPPLY goal maximum (kg)'),
  ('airlift_goal_pax_per_pilot',      '15',     'CR-49: EVAC goal per active pilot (PAX)'),
  ('airlift_goal_pax_min',            '60',     'CR-49: EVAC goal minimum (PAX)'),
  ('airlift_goal_pax_max',            '3000',   'CR-49: EVAC goal maximum (PAX)'),
  ('airlift_zone_radius_nm',          '150',    'CR-49: the other end of a flight must be farther than this from the epicentre'),
  ('airlift_min_nm',                  '100',    'CR-49: minimum great-circle distance of an Airlift flight'),
  ('airlift_strip_credit',            '1.5',    'CR-49: credit factor of forward strips (last mile); gateways count 1.0'),
  ('airlift_flight_reservation_pct',  '0.25',   'CR-49: max share of the goal one flight can reserve (D3)'),
  ('airlift_min_load_kg',             '300',    'CR-49: minimum Airlift cargo (or airlift_min_load_pct of the type capacity)'),
  ('airlift_min_load_pax',            '4',      'CR-49: minimum Airlift passengers (or airlift_min_load_pct of the seats)'),
  ('airlift_min_load_pct',            '0.5',    'CR-49: minimum load as a share of the aircraft type capacity'),
  ('airlift_origin_cluster_nm',       '30',     'CR-49: supply web: source airports of one pilot within this radius are one region'),
  ('airlift_origin_decay_step_pct',   '25',     'CR-49: supply web: each further flight from the same region counts this much less'),
  ('airlift_origin_decay_floor_pct',  '25',     'CR-49: supply web: lowest weight of a flight from an already used region'),
  ('airlift_tracked_min_ratio',       '0.9',    'CR-49: ACARS tracked distance needed, share of the great circle'),
  ('airlift_bonus_pool_pct',          '0.25',   'CR-49: bonus pool = share of the creditable payout of qualifying flights (D2)'),
  ('airlift_solo_free_share',         '0.4',    'CR-49: full bonus up to this share of the bar per player (D1)'),
  ('airlift_solo_min_factor',         '0.5',    'CR-49: bonus factor at a 100 % share (D1)')
ON CONFLICT (key) DO NOTHING;

-- 2) Ledger type AIRLIFT_BONUS: rebuilt from the LIVE constraint (PROD has types the repo does not) ----------------------
DO $$
DECLARE d text; types text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'company_ledger_entry_type_check' AND conrelid = 'public.company_ledger'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'CR-49: company_ledger_entry_type_check missing'; END IF;
  IF position('AIRLIFT_BONUS' IN d) > 0 THEN RETURN; END IF;
  SELECT array_agg(DISTINCT t) INTO types FROM (
    SELECT m[1] AS t FROM regexp_matches(d, '''([A-Z0-9_]+)''', 'g') m
    UNION
    SELECT trim(x) AS t FROM regexp_matches(d, '\{([A-Z0-9_,]+)\}', 'g') b, regexp_split_to_table(b[1], ',') x
  ) s WHERE t <> '';
  IF coalesce(array_length(types, 1), 0) < 10 THEN RAISE EXCEPTION 'CR-49: could not parse the live ledger constraint: %', d; END IF;
  types := types || ARRAY['AIRLIFT_BONUS'];
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))', types);
END $$;

-- 3) Tables (server-only: RLS on, no player policies, read through SECURITY DEFINER functions) ------------------------
CREATE TABLE IF NOT EXISTS public.crisis_airlifts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  world_event_id  uuid NOT NULL UNIQUE REFERENCES public.world_events(id) ON DELETE CASCADE,
  kind            text NOT NULL,
  direction       text NOT NULL CHECK (direction IN ('SUPPLY_KG','EVAC_PAX')),
  title           text NOT NULL,
  headline        text,
  epi_lat         double precision NOT NULL,
  epi_lon         double precision NOT NULL,
  zone_radius_nm  numeric NOT NULL,
  min_nm          numeric NOT NULL,
  goal            numeric NOT NULL CHECK (goal > 0),
  delivered       numeric NOT NULL DEFAULT 0,
  active_pilots   integer NOT NULL DEFAULT 0,
  rules           jsonb NOT NULL DEFAULT '{}',          -- frozen per Airlift: reservation %, decay, strip credit, bonus
  opens_at        timestamptz NOT NULL DEFAULT now(),
  deadline_at     timestamptz NOT NULL,
  extended        boolean NOT NULL DEFAULT false,
  goal_reached_at timestamptz,
  status          text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUCCEEDED','PARTIAL','FAILED','HIDDEN')),
  finalized_at    timestamptz,
  payout_pct      numeric,
  bonus_pool      numeric,
  bonus_paid      numeric,
  created_by      text NOT NULL DEFAULT 'CRON',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS crisis_airlifts_one_active ON public.crisis_airlifts ((true)) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS crisis_airlifts_recent ON public.crisis_airlifts (created_at DESC);

CREATE TABLE IF NOT EXISTS public.crisis_airlift_zone_airports (
  airlift_id    uuid NOT NULL REFERENCES public.crisis_airlifts(id) ON DELETE CASCADE,
  icao          text NOT NULL REFERENCES public.airports(icao),
  role          text NOT NULL CHECK (role IN ('STRIP','GATEWAY')),
  credit_factor numeric NOT NULL,
  nm            numeric NOT NULL,
  PRIMARY KEY (airlift_id, icao)
);
CREATE INDEX IF NOT EXISTS crisis_airlift_zone_icao ON public.crisis_airlift_zone_airports (icao);

-- One row per flight that touched an ACTIVE zone (enlisted or not) + one per RELIEF / MEDEVAC / relay delivery.
CREATE TABLE IF NOT EXISTS public.crisis_airlift_flights (
  flight_id     uuid PRIMARY KEY REFERENCES public.flights(id) ON DELETE CASCADE,
  airlift_id    uuid NOT NULL REFERENCES public.crisis_airlifts(id) ON DELETE CASCADE,
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  owner_user_id uuid NOT NULL,                 -- companies.user_id at dispatch (D5: grouping per player)
  operator_id   uuid,                          -- the pilot actually flying (D3, Pioneer)
  source        text NOT NULL CHECK (source IN ('AIRLIFT','RELIEF','MEDEVAC','RELAY')),
  flight_number text,
  origin_icao   text NOT NULL,                 -- frozen at dispatch (a divert continuation rewrites flights.origin_icao)
  dest_icao     text NOT NULL,
  source_icao   text NOT NULL,                 -- supply web region anchor: origin (SUPPLY) / destination (EVAC)
  zone_icao     text,
  gc_nm         numeric NOT NULL DEFAULT 0,
  load_units    numeric NOT NULL DEFAULT 0,    -- kg (SUPPLY) or PAX (EVAC) at dispatch
  zone_factor   numeric NOT NULL DEFAULT 1,
  decay_factor  numeric NOT NULL DEFAULT 1,
  reserved      numeric NOT NULL DEFAULT 0,
  credit        numeric NOT NULL DEFAULT 0,
  payout        numeric NOT NULL DEFAULT 0,    -- creditable part of the frozen payout (bonus pool basis)
  status        text NOT NULL CHECK (status IN ('RESERVED','CREDITED','REJECTED','RELEASED','INELIGIBLE')),
  reason        text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  settled_at    timestamptz
);
CREATE INDEX IF NOT EXISTS crisis_airlift_flights_airlift ON public.crisis_airlift_flights (airlift_id, status);
CREATE INDEX IF NOT EXISTS crisis_airlift_flights_operator ON public.crisis_airlift_flights (airlift_id, operator_id) WHERE operator_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS crisis_airlift_flights_company ON public.crisis_airlift_flights (company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.crisis_airlift_bonuses (
  airlift_id  uuid NOT NULL REFERENCES public.crisis_airlifts(id) ON DELETE CASCADE,
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  owner_user_id uuid NOT NULL,
  credit      numeric NOT NULL,
  owner_share numeric NOT NULL,
  solo_factor numeric NOT NULL,
  amount      numeric NOT NULL,
  paid_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (airlift_id, company_id)
);

CREATE TABLE IF NOT EXISTS public.airlift_badges (
  id          bigserial PRIMARY KEY,
  airlift_id  uuid NOT NULL REFERENCES public.crisis_airlifts(id) ON DELETE CASCADE,
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  operator_id uuid,
  kind        text NOT NULL CHECK (kind IN ('PARTICIPANT','PIONEER')),
  rank        smallint,
  title       text NOT NULL,
  awarded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS airlift_badges_unique ON public.airlift_badges (airlift_id, kind, company_id, coalesce(operator_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS airlift_badges_company ON public.airlift_badges (company_id, awarded_at DESC);

ALTER TABLE public.crisis_airlifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crisis_airlift_zone_airports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crisis_airlift_flights ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crisis_airlift_bonuses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.airlift_badges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crisis_airlifts, public.crisis_airlift_zone_airports, public.crisis_airlift_flights,
  public.crisis_airlift_bonuses, public.airlift_badges FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crisis_airlifts, public.crisis_airlift_zone_airports, public.crisis_airlift_flights,
  public.crisis_airlift_bonuses, public.airlift_badges TO service_role;
REVOKE ALL ON SEQUENCE public.airlift_badges_id_seq FROM PUBLIC, anon, authenticated;

-- 4) Helpers -----------------------------------------------------------------------------------------------------------------
-- Frozen rule of one Airlift (rules jsonb), falling back to the live config.
CREATE OR REPLACE FUNCTION public.airlift_rule(p_rules jsonb, p_key text, p_default numeric) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(coop_jnum(p_rules -> p_key), coop_cfg(p_key, p_default)) $$;

-- Supply web: weight of the next flight of p_operator from p_source in this Airlift (100 / 75 / 50 / 25 %).
CREATE OR REPLACE FUNCTION public.airlift_decay(p_airlift public.crisis_airlifts, p_operator uuid, p_source text) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT round(greatest(airlift_rule(p_airlift.rules, 'airlift_origin_decay_floor_pct', 25),
                  100 - airlift_rule(p_airlift.rules, 'airlift_origin_decay_step_pct', 25) * count(*)) / 100.0, 4)
    FROM crisis_airlift_flights x
    JOIN airports a ON a.icao = x.source_icao
    JOIN airports s ON s.icao = p_source
   WHERE x.airlift_id = p_airlift.id AND x.operator_id = p_operator AND x.source = 'AIRLIFT'
     AND x.status IN ('RESERVED','CREDITED')
     AND airport_distance_nm(a.lat, a.lon, s.lat, s.lon) <= airlift_rule(p_airlift.rules, 'airlift_origin_cluster_nm', 30) $$;

-- D1: bonus factor for a player's share of the whole bar.
CREATE OR REPLACE FUNCTION public.airlift_solo_factor(p_share numeric, p_rules jsonb) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN p_share <= f THEN 1
              ELSE 1 - (1 - m) * least(1, (p_share - f) / greatest(1 - f, 0.0001)) END
    FROM (SELECT airlift_rule(p_rules, 'airlift_solo_free_share', 0.4) AS f,
                 airlift_rule(p_rules, 'airlift_solo_min_factor', 0.5) AS m) x $$;

-- D4: share of the pool paid for a given progress.
CREATE OR REPLACE FUNCTION public.airlift_payout_pct(p_progress numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_progress >= 1 THEN 1 WHEN p_progress >= 0.75 THEN 0.5 WHEN p_progress >= 0.5 THEN 0.25 ELSE 0 END $$;

-- 5) Opening an Airlift -------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.airlift_open(p_event uuid, p_direction text DEFAULT NULL, p_by text DEFAULT 'CRON') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ev world_events%ROWTYPE; dir text; pilots int; goal numeric; aid uuid; n int;
  strip_nm numeric := coop_cfg('crisis_strip_max_nm', 60); gw_nm numeric := coop_cfg('crisis_gateway_max_nm', 150);
  box numeric := greatest(strip_nm, gw_nm);
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('smoothsky.airlift_open')) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM crisis_airlifts WHERE status = 'ACTIVE') THEN RETURN NULL; END IF;
  SELECT * INTO ev FROM world_events WHERE id = p_event AND status = 'ACTIVE';
  IF NOT FOUND OR EXISTS (SELECT 1 FROM crisis_airlifts WHERE world_event_id = p_event) THEN RETURN NULL; END IF;
  dir := coalesce(p_direction, CASE WHEN ev.kind IN ('WILDFIRE','VOLCANO') THEN 'EVAC_PAX' ELSE 'SUPPLY_KG' END);
  IF dir NOT IN ('SUPPLY_KG','EVAC_PAX') THEN RAISE EXCEPTION 'Unknown Airlift direction %', dir; END IF;

  SELECT count(DISTINCT operator_id)::int INTO pilots FROM flight_career_facts
   WHERE is_acars AND operator_id IS NOT NULL
     AND completed_at > now() - make_interval(days => coop_cfg('airlift_active_pilot_days', 7)::int);
  IF dir = 'SUPPLY_KG' THEN
    goal := round(least(coop_cfg('airlift_goal_kg_max', 300000),
                        greatest(coop_cfg('airlift_goal_kg_min', 6000), pilots * coop_cfg('airlift_goal_kg_per_pilot', 1500))) / 100) * 100;
  ELSE
    goal := round(least(coop_cfg('airlift_goal_pax_max', 3000),
                        greatest(coop_cfg('airlift_goal_pax_min', 60), pilots * coop_cfg('airlift_goal_pax_per_pilot', 15))) / 5) * 5;
  END IF;

  INSERT INTO crisis_airlifts(world_event_id, kind, direction, title, headline, epi_lat, epi_lon, zone_radius_nm, min_nm,
                              goal, active_pilots, rules, deadline_at, created_by)
  VALUES (ev.id, ev.kind, dir, ev.title, ev.headline, ev.lat, ev.lon, coop_cfg('airlift_zone_radius_nm', 150),
          coop_cfg('airlift_min_nm', 100), goal, pilots,
          (SELECT jsonb_object_agg(key, value) FROM economy_config WHERE key IN (
             'airlift_flight_reservation_pct','airlift_min_load_kg','airlift_min_load_pax','airlift_min_load_pct',
             'airlift_origin_cluster_nm','airlift_origin_decay_step_pct','airlift_origin_decay_floor_pct',
             'airlift_tracked_min_ratio','airlift_bonus_pool_pct','airlift_solo_free_share','airlift_solo_min_factor',
             'airlift_extension_hours','airlift_extension_min_pct','airlift_strip_credit')),
          now() + make_interval(hours => coop_cfg('airlift_window_hours', 96)::int), p_by)
  RETURNING id INTO aid;

  -- Zone: up to 3 nearest gateways (size >= 4, runway >= 7000 ft) + up to 3 nearest forward strips (runway >= 2500 ft,
  -- not gateway-class): the CR-47 strip / gateway are among them.
  INSERT INTO crisis_airlift_zone_airports(airlift_id, icao, role, credit_factor, nm)
  SELECT aid, c.icao, c.role, CASE c.role WHEN 'STRIP' THEN coop_cfg('airlift_strip_credit', 1.5) ELSE 1 END, c.nm
    FROM (
      (SELECT a.icao, 'GATEWAY'::text AS role, round(airport_distance_nm(ev.lat, ev.lon, a.lat, a.lon)::numeric, 1) AS nm
         FROM airports a
        WHERE a.lat BETWEEN ev.lat - box / 60.0 AND ev.lat + box / 60.0
          AND (abs(ev.lat) > 75 OR crisis_dlon(a.lon, ev.lon) <= box / (60.0 * greatest(cos(radians(ev.lat)), 0.2)))
          AND coalesce(a.size, 0) >= 4 AND coalesce(a.longest_runway_ft, 0) >= 7000
          AND coalesce(a.airport_type, '') NOT IN ('closed','heliport')
          AND airport_distance_nm(ev.lat, ev.lon, a.lat, a.lon) <= gw_nm
        ORDER BY 3, 1 LIMIT 3)
      UNION ALL
      (SELECT a.icao, 'STRIP'::text, round(airport_distance_nm(ev.lat, ev.lon, a.lat, a.lon)::numeric, 1)
         FROM airports a
        WHERE a.lat BETWEEN ev.lat - box / 60.0 AND ev.lat + box / 60.0
          AND (abs(ev.lat) > 75 OR crisis_dlon(a.lon, ev.lon) <= box / (60.0 * greatest(cos(radians(ev.lat)), 0.2)))
          AND coalesce(a.longest_runway_ft, 0) >= 2500
          AND NOT (coalesce(a.size, 0) >= 4 AND coalesce(a.longest_runway_ft, 0) >= 7000)
          AND coalesce(a.airport_type, '') NOT IN ('closed','heliport')
          AND airport_distance_nm(ev.lat, ev.lon, a.lat, a.lon) <= strip_nm
        ORDER BY 3, 1 LIMIT 3)
    ) c
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    DELETE FROM crisis_airlifts WHERE id = aid;
    RETURN NULL;
  END IF;

  -- EVAC: evacuees gather at the zone airports (one-time surge to the transit cap, decays by the normal pool rules).
  IF dir = 'EVAC_PAX' THEN
    INSERT INTO airport_passenger_pools(airport_icao, stock, updated_at, last_departure_at)
    SELECT z.icao, round(passenger_capacity(z.icao) * economy_number('transit_cap')), now(), now()
      FROM crisis_airlift_zone_airports z WHERE z.airlift_id = aid AND passenger_capacity(z.icao) IS NOT NULL
    ON CONFLICT (airport_icao) DO UPDATE SET stock = greatest(airport_passenger_pools.stock, excluded.stock), updated_at = now()
      WHERE airport_passenger_pools.airport_icao = excluded.airport_icao;
  END IF;
  RETURN aid;
END $$;

-- Admin: open an Airlift on any ACTIVE event (also volcano / flood), optional direction.
CREATE OR REPLACE FUNCTION public.airlift_admin_open(p_event uuid, p_direction text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid uuid;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  aid := airlift_open(p_event, p_direction, 'ADMIN');
  IF aid IS NULL THEN RAISE EXCEPTION 'Airlift not opened: another Airlift is active, the event is not ACTIVE, already had one, or has no zone airport'; END IF;
  RETURN aid;
END $$;

-- 6) Enlisting at dispatch (AFTER INSERT ON flights) ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.airlift_enlist(p_flight uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f flights%ROWTYPE; a crisis_airlifts%ROWTYPE; z crisis_airlift_zone_airports%ROWTYPE; co companies%ROWTYPE;
  o airports%ROWTYPE; d airports%ROWTYPE; t aircraft_types%ROWTYPE;
  far_nm numeric; gc numeric; units numeric; cap numeric; min_units numeric; op uuid; src text; decay numeric;
  remaining numeric; reserve numeric; v_reason text;
BEGIN
  IF coop_cfg('airlift_enabled', 1) = 0 THEN RETURN 'DISABLED'; END IF;
  SELECT * INTO f FROM flights WHERE id = p_flight;
  IF NOT FOUND OR f.status <> 'DISPATCHED' THEN RETURN 'NO_FLIGHT'; END IF;
  -- cheap pre-filter on the zone index: almost every dispatch leaves here
  SELECT za.* INTO z FROM crisis_airlift_zone_airports za JOIN crisis_airlifts x ON x.id = za.airlift_id
   WHERE x.status = 'ACTIVE' AND za.icao IN (f.origin_icao, f.destination_icao)
   ORDER BY (za.icao = f.destination_icao AND x.direction = 'SUPPLY_KG') OR (za.icao = f.origin_icao AND x.direction = 'EVAC_PAX') DESC
   LIMIT 1;
  IF NOT FOUND THEN RETURN 'NO_ZONE'; END IF;
  SELECT * INTO a FROM crisis_airlifts WHERE id = z.airlift_id FOR UPDATE;           -- serialises reservations
  IF a.status <> 'ACTIVE' THEN RETURN 'NO_ZONE'; END IF;
  IF (a.direction = 'SUPPLY_KG' AND z.icao <> f.destination_icao) OR (a.direction = 'EVAC_PAX' AND z.icao <> f.origin_icao) THEN
    RETURN 'WRONG_DIRECTION';
  END IF;
  IF EXISTS (SELECT 1 FROM crisis_airlift_flights WHERE flight_id = f.id) THEN RETURN 'ALREADY'; END IF;

  SELECT * INTO co FROM companies WHERE id = f.company_id;
  SELECT * INTO o FROM airports WHERE icao = f.origin_icao;
  SELECT * INTO d FROM airports WHERE icao = f.destination_icao;
  SELECT t2.* INTO t FROM fleet_aircraft fa JOIN aircraft_types t2 ON t2.id = fa.aircraft_type_id WHERE fa.id = f.aircraft_id;
  op := coalesce(f.operator_id, f.pilot_id, co.user_id);
  gc := round(airport_distance_nm(o.lat, o.lon, d.lat, d.lon)::numeric, 1);
  IF a.direction = 'SUPPLY_KG' THEN
    src := f.origin_icao; far_nm := airport_distance_nm(a.epi_lat, a.epi_lon, o.lat, o.lon);
    units := greatest(coalesce(coop_jnum(f.estimate -> 'cargo_kg'), 0), 0); cap := coalesce(t.cargo_kg, 0);
    min_units := least(airlift_rule(a.rules, 'airlift_min_load_kg', 300), airlift_rule(a.rules, 'airlift_min_load_pct', 0.5) * cap);
  ELSE
    src := f.destination_icao; far_nm := airport_distance_nm(a.epi_lat, a.epi_lon, d.lat, d.lon);
    units := greatest(coalesce(f.passengers, 0), 0); cap := coalesce(t.pax, 0);
    min_units := least(airlift_rule(a.rules, 'airlift_min_load_pax', 4), ceil(airlift_rule(a.rules, 'airlift_min_load_pct', 0.5) * cap));
  END IF;

  v_reason := CASE
    WHEN now() >= a.deadline_at THEN 'DEADLINE'
    WHEN a.goal_reached_at IS NOT NULL THEN 'GOAL_REACHED'
    WHEN coalesce(f.estimate ->> 'ferry', 'false') = 'true' THEN 'FERRY'
    WHEN f.estimate ? 'mission_id' OR f.estimate ? 'coop_leg_id' OR EXISTS (SELECT 1 FROM special_missions m WHERE m.flight_id = f.id)
      THEN 'MISSION_OR_RELAY'
    WHEN NOT f.acars_tracking_required THEN 'NOT_ACARS'
    WHEN far_nm <= a.zone_radius_nm THEN 'INSIDE_ZONE'
    WHEN gc < a.min_nm THEN 'TOO_SHORT'
    WHEN units <= 0 OR units < min_units THEN 'LOAD_TOO_SMALL'
    WHEN EXISTS (SELECT 1 FROM crisis_airlift_flights x WHERE x.airlift_id = a.id AND x.operator_id = op AND x.status = 'RESERVED')
      THEN 'PILOT_BUSY'
  END;
  IF v_reason IS NULL THEN
    remaining := a.goal - a.delivered
      - coalesce((SELECT sum(x.reserved) FROM crisis_airlift_flights x WHERE x.airlift_id = a.id AND x.status = 'RESERVED'), 0);
    IF remaining <= 0 THEN v_reason := 'GOAL_RESERVED'; END IF;
  END IF;

  -- CR-47 missions / relay legs are credited at settlement (decision 4), never through a reservation: no row now.
  IF v_reason = 'MISSION_OR_RELAY' THEN RETURN v_reason; END IF;
  IF v_reason IS NOT NULL THEN
    INSERT INTO crisis_airlift_flights(flight_id, airlift_id, company_id, owner_user_id, operator_id, source, flight_number,
       origin_icao, dest_icao, source_icao, zone_icao, gc_nm, load_units, status, reason, settled_at)
    VALUES (f.id, a.id, f.company_id, co.user_id, op, 'AIRLIFT', f.flight_number, f.origin_icao, f.destination_icao, src, z.icao,
            gc, units, 'INELIGIBLE', v_reason, now())
    ON CONFLICT (flight_id) DO NOTHING;
    RETURN v_reason;
  END IF;

  decay := airlift_decay(a, op, src);
  reserve := round(least(units * z.credit_factor * decay,
                         airlift_rule(a.rules, 'airlift_flight_reservation_pct', 0.25) * a.goal,
                         remaining), 2);
  INSERT INTO crisis_airlift_flights(flight_id, airlift_id, company_id, owner_user_id, operator_id, source, flight_number,
     origin_icao, dest_icao, source_icao, zone_icao, gc_nm, load_units, zone_factor, decay_factor, reserved, status)
  VALUES (f.id, a.id, f.company_id, co.user_id, op, 'AIRLIFT', f.flight_number, f.origin_icao, f.destination_icao, src, z.icao,
          gc, units, z.credit_factor, decay, reserve, 'RESERVED')
  ON CONFLICT (flight_id) DO NOTHING;
  RETURN 'RESERVED';
END $$;

CREATE OR REPLACE FUNCTION public.airlift_enlist_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM crisis_airlifts WHERE status = 'ACTIVE') THEN RETURN NULL; END IF;
  BEGIN
    PERFORM airlift_enlist(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'airlift_enlist(%) failed: %', NEW.id, SQLERRM;   -- never blocks a dispatch
  END;
  RETURN NULL;
END $$;

-- Cancel / recall / abandon: release exactly once (status guard RESERVED → RELEASED).
CREATE OR REPLACE FUNCTION public.airlift_release_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE crisis_airlift_flights SET status = 'RELEASED', reason = 'FLIGHT_' || NEW.status, settled_at = now()
   WHERE flight_id = NEW.id AND status = 'RESERVED';
  RETURN NULL;
END $$;

-- 7) Credit at settlement (deferred, after settle_flight wrote the frozen settlement) ----------------------------------------
CREATE OR REPLACE FUNCTION public.airlift_finalize(p_airlift uuid, p_reason text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a crisis_airlifts%ROWTYPE; progress numeric; pct numeric; pool numeric; payable numeric; total_credit numeric;
  airlift_credit numeric; r record; v_amount numeric; paid numeric := 0; st text; bal numeric; old_claims text;
BEGIN
  SELECT * INTO a FROM crisis_airlifts WHERE id = p_airlift FOR UPDATE;
  IF NOT FOUND OR a.status <> 'ACTIVE' THEN RETURN coalesce(a.status, 'NONE'); END IF;
  UPDATE crisis_airlift_flights SET status = 'RELEASED', reason = coalesce(p_reason, 'AIRLIFT_CLOSED'), settled_at = now()
   WHERE airlift_id = a.id AND status = 'RESERVED';

  IF p_reason = 'HIDDEN' THEN
    UPDATE crisis_airlifts SET status = 'HIDDEN', finalized_at = now(), payout_pct = 0, bonus_pool = 0, bonus_paid = 0 WHERE id = a.id;
    RETURN 'HIDDEN';
  END IF;

  progress := CASE WHEN a.goal > 0 THEN a.delivered / a.goal ELSE 0 END;
  pct := airlift_payout_pct(progress);
  pool := round(airlift_rule(a.rules, 'airlift_bonus_pool_pct', 0.25)
                * coalesce((SELECT sum(payout) FROM crisis_airlift_flights WHERE airlift_id = a.id AND status = 'CREDITED' AND source = 'AIRLIFT'), 0), 2);
  payable := round(pool * pct, 2);
  total_credit := coalesce((SELECT sum(credit) FROM crisis_airlift_flights WHERE airlift_id = a.id AND status = 'CREDITED'), 0);
  airlift_credit := coalesce((SELECT sum(credit) FROM crisis_airlift_flights WHERE airlift_id = a.id AND status = 'CREDITED' AND source = 'AIRLIFT'), 0);

  IF payable > 0 AND airlift_credit > 0 AND total_credit > 0 THEN
    FOR r IN
      SELECT x.company_id, x.owner_user_id, x.co_credit, x.owner_airlift, x.owner_all
        FROM (SELECT f.company_id, f.owner_user_id,
                     sum(f.credit) FILTER (WHERE f.source = 'AIRLIFT') AS co_credit,
                     sum(sum(f.credit) FILTER (WHERE f.source = 'AIRLIFT')) OVER (PARTITION BY f.owner_user_id) AS owner_airlift,
                     sum(sum(f.credit)) OVER (PARTITION BY f.owner_user_id) AS owner_all
                FROM crisis_airlift_flights f
               WHERE f.airlift_id = a.id AND f.status = 'CREDITED'
               GROUP BY f.company_id, f.owner_user_id) x
       WHERE x.co_credit > 0
       ORDER BY x.company_id
    LOOP
      -- floor to the cent: the sum paid never exceeds the payable pool
      v_amount := floor(payable * (r.co_credit / airlift_credit) * airlift_solo_factor(r.owner_all / total_credit, a.rules) * 100) / 100;
      CONTINUE WHEN v_amount <= 0;
      INSERT INTO crisis_airlift_bonuses(airlift_id, company_id, owner_user_id, credit, owner_share, solo_factor, amount)
      VALUES (a.id, r.company_id, r.owner_user_id, r.co_credit, round(r.owner_all / total_credit, 4),
              round(airlift_solo_factor(r.owner_all / total_credit, a.rules), 4), v_amount)
      ON CONFLICT (airlift_id, company_id) DO NOTHING;
      IF FOUND THEN
        -- company_balance() only reads the caller's own company: post as the owner (same pattern as coop_post, 0117).
        PERFORM 1 FROM companies WHERE id = r.company_id FOR UPDATE;
        old_claims := act_as(r.owner_user_id);
        bal := company_post(r.company_id, 'AIRLIFT_BONUS', 'COMPANY_CASH', 'AIRLIFT_REVENUE', v_amount,
                 'Airlift bonus – ' || left(a.title, 80) || ' · ' || round(least(progress, 9.99) * 100) || ' % of goal',
                 a.id::text, 'airlift:' || a.id || ':bonus:' || r.company_id);
        PERFORM set_config('request.jwt.claims', coalesce(old_claims, ''), true);
        paid := paid + v_amount;
      END IF;
    END LOOP;
  END IF;

  st := CASE WHEN progress >= 1 THEN 'SUCCEEDED' WHEN pct > 0 THEN 'PARTIAL' ELSE 'FAILED' END;
  IF st = 'SUCCEEDED' THEN
    INSERT INTO airlift_badges(airlift_id, company_id, operator_id, kind, rank, title)
    SELECT a.id, f.company_id, NULL, 'PARTICIPANT', NULL, left(a.title, 120)
      FROM crisis_airlift_flights f JOIN companies c ON c.id = f.company_id
     WHERE f.airlift_id = a.id AND f.status = 'CREDITED'
     GROUP BY f.company_id
    ON CONFLICT DO NOTHING;
    INSERT INTO airlift_badges(airlift_id, company_id, operator_id, kind, rank, title)
    SELECT a.id, p.company_id, p.operator_id, 'PIONEER', p.rnk, left(a.title, 120)
      FROM (SELECT f.operator_id,
                   (array_agg(f.company_id ORDER BY f.credit DESC))[1] AS company_id,
                   row_number() OVER (ORDER BY count(*) DESC, count(DISTINCT f.source_icao) DESC, sum(f.credit) DESC, min(f.settled_at)) AS rnk
              FROM crisis_airlift_flights f
             WHERE f.airlift_id = a.id AND f.status = 'CREDITED' AND f.operator_id IS NOT NULL
             GROUP BY f.operator_id) p
     WHERE p.rnk <= 3
    ON CONFLICT DO NOTHING;
  END IF;

  UPDATE crisis_airlifts SET status = st, finalized_at = now(), payout_pct = pct, bonus_pool = pool, bonus_paid = paid WHERE id = a.id;
  RETURN st;
END $$;

CREATE OR REPLACE FUNCTION public.airlift_credit_flight(p_flight uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f flights%ROWTYPE; x crisis_airlift_flights%ROWTYPE; a crisis_airlifts%ROWTYPE; co companies%ROWTYPE;
  m special_missions%ROWTYPE; k record; v_units numeric; v_credit numeric; tracked numeric; fpm numeric; severe numeric;
  rev numeric; v_reason text; src text; op uuid;
BEGIN
  SELECT * INTO f FROM flights WHERE id = p_flight;
  IF NOT FOUND OR f.status <> 'COMPLETED' THEN RETURN 'NOT_COMPLETED'; END IF;
  SELECT * INTO x FROM crisis_airlift_flights WHERE flight_id = f.id;

  IF FOUND THEN
    IF x.status <> 'RESERVED' OR x.source <> 'AIRLIFT' THEN RETURN 'NOTHING'; END IF;
    SELECT * INTO a FROM crisis_airlifts WHERE id = x.airlift_id FOR UPDATE;
    SELECT * INTO x FROM crisis_airlift_flights WHERE flight_id = f.id FOR UPDATE;   -- re-read under the Airlift lock
    IF x.status <> 'RESERVED' THEN RETURN 'NOTHING'; END IF;

    tracked := coalesce(coop_jnum(f.telemetry -> 'tracked_distance_nm'), 0)
             + CASE WHEN f.divert_state IS NOT NULL
                    THEN coalesce((SELECT sum(coop_jnum(l -> 'distance_nm')) FROM jsonb_array_elements(coalesce(f.divert_state -> 'legs', '[]'::jsonb)) l), 0)
                    ELSE 0 END;
    fpm := abs(coalesce(coop_jnum(f.settlement -> 'landing_rate_fpm'), coop_jnum(f.telemetry -> 'landing_rate_fpm'),
                        coop_jnum(f.telemetry -> 'pirep' -> 'landing_rate_fpm')));
    SELECT severe_landing_fpm INTO severe FROM operating_rules WHERE singleton;
    v_reason := CASE
      WHEN a.status <> 'ACTIVE' THEN 'AIRLIFT_CLOSED'
      WHEN f.execution_source <> 'ACARS_AGENT' THEN 'NOT_ACARS'
      WHEN f.completed_at > a.deadline_at THEN 'LANDED_AFTER_DEADLINE'
      WHEN f.destination_icao <> x.dest_icao THEN 'WRONG_DESTINATION'
      WHEN jsonb_array_length(CASE WHEN jsonb_typeof(f.telemetry -> 'review_flags') = 'array' THEN f.telemetry -> 'review_flags' ELSE '[]'::jsonb END) > 0
        THEN 'ACARS_REVIEW_FLAG'
      WHEN f.telemetry ? 'tracked_distance_nm' AND tracked < airlift_rule(a.rules, 'airlift_tracked_min_ratio', 0.9) * x.gc_nm
        THEN 'TRACK_TOO_SHORT'
      WHEN severe IS NOT NULL AND fpm > severe THEN 'SEVERE_LANDING'
    END;
    IF v_reason IS NOT NULL THEN
      UPDATE crisis_airlift_flights SET status = 'REJECTED', reason = v_reason, settled_at = now() WHERE flight_id = f.id AND status = 'RESERVED';
      RETURN v_reason;
    END IF;

    v_units := CASE WHEN a.direction = 'SUPPLY_KG'
                  THEN least(x.load_units, coalesce(coop_jnum(f.settlement -> 'cargo_kg'), x.load_units))
                  ELSE least(x.load_units, greatest(coalesce(f.passengers, 0), 0)) END;
    v_credit := round(least(x.reserved, v_units * x.zone_factor * x.decay_factor), 2);
    rev := CASE WHEN a.direction = 'SUPPLY_KG'
                THEN coalesce(coop_jnum(f.settlement -> 'cargo_revenue'), coop_jnum(f.settlement -> 'revenue'), 0)
                ELSE coalesce(coop_jnum(f.settlement -> 'ticket_revenue'),
                              coop_jnum(f.settlement -> 'revenue') - coalesce(coop_jnum(f.settlement -> 'cargo_revenue'), 0), 0) END;
    -- only the creditable part of the payout feeds the pool (a reservation capped at 25 % of the goal caps it too)
    rev := round(greatest(rev, 0) * least(1, v_credit / nullif(v_units * x.zone_factor * x.decay_factor, 0)), 2);
    UPDATE crisis_airlift_flights SET status = 'CREDITED', credit = v_credit, payout = coalesce(rev, 0), settled_at = now()
     WHERE flight_id = f.id AND status = 'RESERVED';
    UPDATE crisis_airlifts SET delivered = delivered + v_credit,
           goal_reached_at = CASE WHEN goal_reached_at IS NULL AND delivered + v_credit >= goal THEN now() ELSE goal_reached_at END
     WHERE id = a.id RETURNING * INTO a;
    IF a.goal_reached_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM crisis_airlift_flights WHERE airlift_id = a.id AND status = 'RESERVED') THEN
      PERFORM airlift_finalize(a.id, NULL);
    END IF;
    RETURN 'CREDITED';
  END IF;

  -- Not enlisted: CR-47 mission or relay tranche of the event behind the ACTIVE Airlift (decision 4).
  SELECT * INTO a FROM crisis_airlifts WHERE status = 'ACTIVE' LIMIT 1;
  IF NOT FOUND OR f.execution_source <> 'ACARS_AGENT' OR f.completed_at > a.deadline_at THEN RETURN 'NOTHING'; END IF;
  SELECT * INTO m FROM special_missions WHERE flight_id = f.id AND world_event_id = a.world_event_id AND status = 'COMPLETED' AND NOT coalesce(delivered_late, false);
  IF FOUND THEN
    IF a.direction = 'SUPPLY_KG' AND m.category = 'RELIEF' THEN v_units := m.cargo_kg; src := m.origin_icao;
    ELSIF a.direction = 'EVAC_PAX' AND m.category = 'MEDEVAC' THEN v_units := 1; src := m.destination_icao;
    ELSE RETURN 'NOTHING'; END IF;
  ELSE
    SELECT kc.cargo_kg, kc.final_dest_icao, coalesce(coop_jnum(s.touchdown_rules -> 'cargo_factor'), 1) AS factor INTO k
      FROM coop_cargo_sectors s JOIN coop_cargo_contracts kc ON kc.id = s.contract_id
     WHERE s.flight_id = f.id AND kc.world_event_id = a.world_event_id AND kc.final_dest_icao = f.destination_icao
       AND s.status = 'SETTLED';
    IF NOT FOUND OR a.direction <> 'SUPPLY_KG' OR k.factor <= 0 THEN RETURN 'NOTHING'; END IF;
    v_units := round(k.cargo_kg * k.factor); src := f.origin_icao;
  END IF;
  IF coalesce(v_units, 0) <= 0 THEN RETURN 'NOTHING'; END IF;
  SELECT * INTO a FROM crisis_airlifts WHERE id = a.id FOR UPDATE;
  IF a.status <> 'ACTIVE' THEN RETURN 'NOTHING'; END IF;
  SELECT * INTO co FROM companies WHERE id = f.company_id;
  op := coalesce(f.operator_id, f.pilot_id, co.user_id);
  INSERT INTO crisis_airlift_flights(flight_id, airlift_id, company_id, owner_user_id, operator_id, source, flight_number,
     origin_icao, dest_icao, source_icao, gc_nm, load_units, reserved, credit, payout, status, settled_at)
  VALUES (f.id, a.id, f.company_id, co.user_id, op, CASE WHEN m.id IS NOT NULL THEN m.category ELSE 'RELAY' END, f.flight_number,
          f.origin_icao, f.destination_icao, src, coalesce(f.distance_nm, 0), v_units, 0, v_units, 0, 'CREDITED', now())
  ON CONFLICT (flight_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'NOTHING'; END IF;
  UPDATE crisis_airlifts SET delivered = delivered + v_units,
         goal_reached_at = CASE WHEN goal_reached_at IS NULL AND delivered + v_units >= goal THEN now() ELSE goal_reached_at END
   WHERE id = a.id RETURNING * INTO a;
  IF a.goal_reached_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM crisis_airlift_flights WHERE airlift_id = a.id AND status = 'RESERVED') THEN
    PERFORM airlift_finalize(a.id, NULL);
  END IF;
  RETURN 'CREDITED_' || CASE WHEN m.id IS NOT NULL THEN m.category ELSE 'RELAY' END;
END $$;

CREATE OR REPLACE FUNCTION public.airlift_credit_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM crisis_airlift_flights WHERE flight_id = NEW.id)
     AND NOT EXISTS (SELECT 1 FROM crisis_airlifts WHERE status = 'ACTIVE') THEN
    RETURN NULL;
  END IF;
  BEGIN
    PERFORM airlift_credit_flight(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'airlift_credit_flight(%) failed: %', NEW.id, SQLERRM;   -- never blocks a settlement
  END;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS z_airlift_enlist ON public.flights;
CREATE TRIGGER z_airlift_enlist AFTER INSERT ON public.flights
  FOR EACH ROW EXECUTE FUNCTION public.airlift_enlist_trigger();
DROP TRIGGER IF EXISTS z_airlift_release ON public.flights;
CREATE TRIGGER z_airlift_release AFTER UPDATE OF status ON public.flights
  FOR EACH ROW WHEN (NEW.status IN ('CANCELLED','ABANDONED') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.airlift_release_trigger();
DROP TRIGGER IF EXISTS z_airlift_credit ON public.flights;
CREATE CONSTRAINT TRIGGER z_airlift_credit AFTER UPDATE OF status ON public.flights
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status = 'COMPLETED' AND OLD.status IS DISTINCT FROM 'COMPLETED')
  EXECUTE FUNCTION public.airlift_credit_trigger();

-- 8) Scheduler: open / extend / finalise (every 15 min, a few index lookups when nothing happens) --------------------------
CREATE OR REPLACE FUNCTION public.airlift_tick() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a crisis_airlifts%ROWTYPE; ev uuid; opened uuid; fid uuid; res jsonb := '{}'::jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('smoothsky.airlift_tick')) THEN RETURN jsonb_build_object('skipped', 'locked'); END IF;
  SELECT * INTO a FROM crisis_airlifts WHERE status = 'ACTIVE' FOR UPDATE;
  IF FOUND THEN
    -- self-heal: a reservation whose flight already ended (the settlement trigger never blocks and may have failed)
    FOR fid IN SELECT x.flight_id FROM crisis_airlift_flights x JOIN flights f ON f.id = x.flight_id
                WHERE x.airlift_id = a.id AND x.status = 'RESERVED' AND f.status IN ('COMPLETED','CANCELLED','ABANDONED') LOOP
      IF (SELECT status FROM flights WHERE id = fid) = 'COMPLETED' THEN
        PERFORM airlift_credit_flight(fid);
      ELSE
        UPDATE crisis_airlift_flights SET status = 'RELEASED', reason = 'FLIGHT_ENDED', settled_at = now() WHERE flight_id = fid AND status = 'RESERVED';
      END IF;
    END LOOP;
    SELECT * INTO a FROM crisis_airlifts WHERE id = a.id;
    IF a.status <> 'ACTIVE' THEN RETURN res || jsonb_build_object('finalized', a.status); END IF;
    IF NOT EXISTS (SELECT 1 FROM world_events WHERE id = a.world_event_id AND status IN ('ACTIVE','ENDED')) THEN
      res := res || jsonb_build_object('finalized', airlift_finalize(a.id, 'HIDDEN'));
    ELSIF a.goal_reached_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM crisis_airlift_flights WHERE airlift_id = a.id AND status = 'RESERVED') THEN
      res := res || jsonb_build_object('finalized', airlift_finalize(a.id, NULL));
    ELSIF now() >= a.deadline_at THEN
      IF NOT a.extended AND a.goal_reached_at IS NULL
         AND a.delivered >= airlift_rule(a.rules, 'airlift_extension_min_pct', 0.75) * a.goal THEN
        UPDATE crisis_airlifts SET extended = true,
               deadline_at = deadline_at + make_interval(hours => airlift_rule(rules, 'airlift_extension_hours', 24)::int)
         WHERE id = a.id;
        res := res || jsonb_build_object('extended', a.id);
      ELSE
        res := res || jsonb_build_object('finalized', airlift_finalize(a.id, 'DEADLINE'));
      END IF;
    END IF;
    RETURN res;
  END IF;

  IF coop_cfg('airlift_enabled', 1) = 0 THEN RETURN jsonb_build_object('enabled', false); END IF;
  IF EXISTS (SELECT 1 FROM crisis_airlifts
              WHERE finalized_at > now() - make_interval(hours => coop_cfg('airlift_cooldown_hours', 12)::int)) THEN
    RETURN jsonb_build_object('cooldown', true);
  END IF;
  FOR ev IN
    SELECT w.id FROM world_events w
     WHERE w.status = 'ACTIVE'
       AND w.created_at > now() - make_interval(hours => coop_cfg('airlift_event_max_age_hours', 24)::int)
       AND (w.tier = 3 OR (w.kind = 'WILDFIRE' AND w.magnitude >= coop_cfg('crisis_fire_big_acres', 100000)))
       AND NOT EXISTS (SELECT 1 FROM crisis_airlifts x WHERE x.world_event_id = w.id)
     ORDER BY w.tier DESC NULLS LAST, w.created_at DESC
  LOOP
    opened := airlift_open(ev, NULL, 'CRON');
    EXIT WHEN opened IS NOT NULL;
  END LOOP;
  RETURN res || jsonb_build_object('opened', opened);
END $$;

-- 9) Player reads (slim jsonb, client cache 5 min, no polling) ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_airlift_board() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); a crisis_airlifts%ROWTYPE; reserved numeric; my_cos uuid[];
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  SELECT * INTO a FROM crisis_airlifts WHERE status = 'ACTIVE';
  IF NOT FOUND THEN
    SELECT * INTO a FROM crisis_airlifts
     WHERE status IN ('SUCCEEDED','PARTIAL','FAILED') AND finalized_at > now() - interval '72 hours'
     ORDER BY finalized_at DESC LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  my_cos := ARRAY(SELECT id FROM companies WHERE user_id = uid);
  reserved := coalesce((SELECT sum(x.reserved) FROM crisis_airlift_flights x WHERE x.airlift_id = a.id AND x.status = 'RESERVED'), 0);
  RETURN jsonb_build_object(
    'id', a.id, 'kind', a.kind, 'direction', a.direction, 'title', a.title, 'headline', a.headline, 'status', a.status,
    'goal', a.goal, 'delivered', a.delivered, 'reserved', reserved,
    'opens_at', a.opens_at, 'deadline_at', a.deadline_at, 'extended', a.extended, 'goal_reached_at', a.goal_reached_at,
    'finalized_at', a.finalized_at, 'payout_pct', a.payout_pct, 'bonus_paid', a.bonus_paid,
    'epi_lat', round(a.epi_lat::numeric, 3), 'epi_lon', round(a.epi_lon::numeric, 3),
    'zone_radius_nm', a.zone_radius_nm, 'min_nm', a.min_nm,
    'rules', jsonb_build_object(
       'reservation_pct', airlift_rule(a.rules, 'airlift_flight_reservation_pct', 0.25),
       'min_load_kg', airlift_rule(a.rules, 'airlift_min_load_kg', 300),
       'min_load_pax', airlift_rule(a.rules, 'airlift_min_load_pax', 4),
       'min_load_pct', airlift_rule(a.rules, 'airlift_min_load_pct', 0.5),
       'cluster_nm', airlift_rule(a.rules, 'airlift_origin_cluster_nm', 30),
       'decay_step_pct', airlift_rule(a.rules, 'airlift_origin_decay_step_pct', 25),
       'decay_floor_pct', airlift_rule(a.rules, 'airlift_origin_decay_floor_pct', 25),
       'bonus_pool_pct', airlift_rule(a.rules, 'airlift_bonus_pool_pct', 0.25),
       'solo_free_share', airlift_rule(a.rules, 'airlift_solo_free_share', 0.4),
       'solo_min_factor', airlift_rule(a.rules, 'airlift_solo_min_factor', 0.5),
       'extension_hours', airlift_rule(a.rules, 'airlift_extension_hours', 24),
       'extension_min_pct', airlift_rule(a.rules, 'airlift_extension_min_pct', 0.75)),
    'bonus_pool_estimate', round(airlift_rule(a.rules, 'airlift_bonus_pool_pct', 0.25)
       * coalesce((SELECT sum(payout) FROM crisis_airlift_flights WHERE airlift_id = a.id AND status = 'CREDITED' AND source = 'AIRLIFT'), 0)),
    'pilots', (SELECT count(DISTINCT operator_id) FROM crisis_airlift_flights WHERE airlift_id = a.id AND status IN ('RESERVED','CREDITED')),
    'flights', (SELECT count(*) FROM crisis_airlift_flights WHERE airlift_id = a.id AND status = 'CREDITED'),
    'zone', coalesce((SELECT jsonb_agg(jsonb_build_object('icao', z.icao, 'name', ap.name, 'role', z.role, 'credit_factor', z.credit_factor,
                        'nm', z.nm, 'lat', round(ap.lat::numeric, 3), 'lon', round(ap.lon::numeric, 3), 'runway_ft', ap.longest_runway_ft)
                        ORDER BY z.role DESC, z.nm)
                       FROM crisis_airlift_zone_airports z JOIN airports ap ON ap.icao = z.icao WHERE z.airlift_id = a.id), '[]'::jsonb),
    'web', coalesce((SELECT jsonb_agg(w ORDER BY (w->>'units')::numeric DESC) FROM (
                       SELECT jsonb_build_object('icao', x.source_icao, 'lat', round(ap.lat::numeric, 2), 'lon', round(ap.lon::numeric, 2),
                                                 'flights', count(*), 'units', round(sum(x.credit))) AS w
                         FROM crisis_airlift_flights x JOIN airports ap ON ap.icao = x.source_icao
                        WHERE x.airlift_id = a.id AND x.status = 'CREDITED'
                        GROUP BY x.source_icao, ap.lat, ap.lon
                        ORDER BY sum(x.credit) DESC LIMIT 12) s), '[]'::jsonb),
    'me', jsonb_build_object(
       'flights', (SELECT count(*) FROM crisis_airlift_flights x WHERE x.airlift_id = a.id AND x.status = 'CREDITED' AND (x.company_id = ANY(my_cos) OR x.operator_id = uid)),
       'credit', coalesce((SELECT sum(credit) FROM crisis_airlift_flights x WHERE x.airlift_id = a.id AND x.status = 'CREDITED' AND x.company_id = ANY(my_cos)), 0),
       'bonus', (SELECT sum(amount) FROM crisis_airlift_bonuses b WHERE b.airlift_id = a.id AND b.company_id = ANY(my_cos)),
       'badges', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', b.kind, 'rank', b.rank) ORDER BY b.kind DESC, b.rank)
                             FROM airlift_badges b WHERE b.airlift_id = a.id AND (b.company_id = ANY(my_cos) OR b.operator_id = uid)), '[]'::jsonb),
       'rows', coalesce((SELECT jsonb_agg(r ORDER BY r->>'created_at' DESC) FROM (
                  SELECT jsonb_build_object('flight_number', x.flight_number, 'source', x.source, 'origin', x.origin_icao, 'dest', x.dest_icao,
                           'status', x.status, 'reason', x.reason, 'reserved', x.reserved, 'credit', x.credit,
                           'decay', x.decay_factor, 'zone_factor', x.zone_factor, 'created_at', x.created_at) AS r
                    FROM crisis_airlift_flights x
                   WHERE x.airlift_id = a.id AND (x.company_id = ANY(my_cos) OR x.operator_id = uid)
                   ORDER BY x.created_at DESC LIMIT 8) q), '[]'::jsonb))
  );
END $$;

-- Top 10 companies by credit + the caller's own rank (only on click).
CREATE OR REPLACE FUNCTION public.get_airlift_contributors(p_airlift uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid();
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  RETURN (
    WITH t AS (
      SELECT f.company_id, count(*) AS flights, round(sum(f.credit)) AS credit, count(DISTINCT f.source_icao) AS regions,
             row_number() OVER (ORDER BY sum(f.credit) DESC, count(*) DESC, f.company_id) AS rnk
        FROM crisis_airlift_flights f
       WHERE f.airlift_id = p_airlift AND f.status = 'CREDITED'
       GROUP BY f.company_id)
    SELECT jsonb_build_object(
      'top', coalesce((SELECT jsonb_agg(jsonb_build_object('rank', t.rnk, 'name', c.name, 'icao_code', c.icao_code,
                         'flights', t.flights, 'credit', t.credit, 'regions', t.regions, 'is_me', c.user_id = uid) ORDER BY t.rnk)
                       FROM t JOIN companies c ON c.id = t.company_id WHERE t.rnk <= 10), '[]'::jsonb),
      'me', (SELECT jsonb_build_object('rank', t.rnk, 'flights', t.flights, 'credit', t.credit, 'regions', t.regions)
               FROM t JOIN companies c ON c.id = t.company_id WHERE c.user_id = uid ORDER BY t.rnk LIMIT 1))
  );
END $$;

-- 10) Anchor patches on live functions (a missing anchor aborts the whole transaction) -----------------------------------
DO $cr49$
DECLARE
  p record; d text; pos int;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    -- 10a) Contract Hunter (CR-41b): qualifying Airlift flights are their own kind AIRLIFT (6th tile).
    (1, 'public.refresh_specialization_leagues(boolean)', '/*CR49:kind*/',
        'ELSE ''GROUP'' END END,',
        'ELSE ''GROUP'' END ELSE (SELECT ''AIRLIFT''::text FROM public.crisis_airlift_flights af WHERE af.flight_id = f.id AND af.source = ''AIRLIFT'' AND af.status = ''CREDITED'') /*CR49:kind*/ END,'),
    (2, 'public.refresh_specialization_leagues(boolean)', '/*CR49:payout*/',
        '/*CR47:payout*/',
        '/*CR47:payout*/ OR EXISTS (SELECT 1 FROM public.crisis_airlift_flights af WHERE af.flight_id = f.id AND af.source = ''AIRLIFT'' AND af.status = ''CREDITED'') /*CR49:payout*/'),
    (3, 'public.refresh_specialization_leagues(boolean)', '/*CR49:sort*/',
        'WHEN ''GROUP'' THEN 4 ELSE 5 END /*CR47:sort*/',
        'WHEN ''GROUP'' THEN 4 WHEN ''RELIEF'' THEN 5 ELSE 6 END /*CR47:sort*/ /*CR49:sort*/'),
    -- 10b) Dossier: Airlift badges from the same request as league_badges (0128).
    (4, 'public.get_public_company_profile(text)', '/*CR49:badges*/',
        '''leagues_as_of'', (SELECT',
        '''airlift_badges'', coalesce((SELECT jsonb_agg(jsonb_build_object(''kind'', ab.kind, ''rank'', ab.rank, ''title'', ab.title, ''date'', ab.awarded_at) ORDER BY ab.awarded_at DESC, ab.kind DESC) FROM (SELECT * FROM public.airlift_badges ab0 WHERE ab0.company_id = c.id ORDER BY ab0.awarded_at DESC LIMIT 12) ab), ''[]'') /*CR49:badges*/,
    ''leagues_as_of'', (SELECT')
  ) AS v(n, fn, marker, old_text, new_text) ORDER BY n
  LOOP
    d := pg_get_functiondef(p.fn::regprocedure);
    CONTINUE WHEN position(p.marker IN d) > 0;
    pos := position(p.old_text IN d);
    IF pos = 0 THEN RAISE EXCEPTION 'CR-49 patch %: anchor % missing in %', p.n, p.marker, p.fn; END IF;
    IF position(p.old_text IN substr(d, pos + 1)) > 0 THEN RAISE EXCEPTION 'CR-49 patch %: anchor % not unique in %', p.n, p.marker, p.fn; END IF;
    BEGIN
      EXECUTE replace(d, p.old_text, p.new_text);
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'CR-49 patch % (%) failed: % [%]', p.n, p.fn, SQLERRM, SQLSTATE;
    END;
  END LOOP;
END $cr49$;

-- 11) Grants --------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.airlift_rule(jsonb,text,numeric), public.airlift_decay(public.crisis_airlifts,uuid,text),
  public.airlift_solo_factor(numeric,jsonb), public.airlift_payout_pct(numeric), public.airlift_open(uuid,text,text),
  public.airlift_admin_open(uuid,text), public.airlift_enlist(uuid), public.airlift_enlist_trigger(),
  public.airlift_release_trigger(), public.airlift_finalize(uuid,text), public.airlift_credit_flight(uuid),
  public.airlift_credit_trigger(), public.airlift_tick(), public.get_airlift_board(), public.get_airlift_contributors(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_airlift_board(), public.get_airlift_contributors(uuid), public.airlift_admin_open(uuid,text)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.airlift_tick(), public.airlift_open(uuid,text,text), public.airlift_finalize(uuid,text),
  public.airlift_credit_flight(uuid), public.get_airlift_board(), public.get_airlift_contributors(uuid) TO service_role;

-- 12) Schedule (cron.schedule with an existing name updates the job, so a re-run does not duplicate it) ----------------------
DO $$ BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.schedule('smoothsky-airlift-tick', '*/15 * * * *', 'SELECT public.airlift_tick()');
  END IF;
END $$;

COMMIT;

-- First run without waiting for the cron (SQL Editor):
--   SELECT public.airlift_tick();   -- {"opened": "<uuid>"} when a qualifying event of the last 24 h exists, else {"opened": null}
--   -- or by hand for a chosen event (admin session): SELECT public.airlift_admin_open('<world_event uuid>', 'SUPPLY_KG');
-- Post-check (read-only):
--   SELECT id, kind, direction, goal, delivered, status, deadline_at FROM public.crisis_airlifts ORDER BY created_at DESC LIMIT 3;
--   SELECT jobname, schedule FROM cron.job WHERE jobname = 'smoothsky-airlift-tick';
--   SELECT p.oid::regprocedure FROM pg_proc p WHERE p.prosrc LIKE '%/*CR49:%' ORDER BY 1;   -- 2 patched functions
--   SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.flights'::regclass AND tgname LIKE 'z_airlift%';   -- 3 triggers
