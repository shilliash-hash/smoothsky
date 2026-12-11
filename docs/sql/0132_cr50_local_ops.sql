-- 0132 — CR-50: Local Ops (missions spawned near active pilots) + G3 mission-board egress fix.
-- Manual, replayable migration (Supabase SQL Editor: DEV first, then PROD). A second run changes nothing.
-- REQUIRES on the target database: 0126 (CR-47: special_missions.world_event_id + '/*CR47:count*/' anchor in
-- refresh_special_missions), 0128 (flight_career_facts), pg_cron (enabled by 0126). The pre-check aborts cleanly otherwise.
-- Every UPDATE/DELETE carries a WHERE clause (pg_safeupdate on PROD). Settled flights, frozen quotes and the ledger are
-- never touched; local missions are ordinary special_missions rows (MEDEVAC / AOG / CHARTER), so acceptance, dispatch,
-- settlement, late penalty and the CR-41b Contract Hunter league work unchanged.
--
-- Local Ops flow (no browser call, no polling):
--   cron 'smoothsky-local-ops' (40 */3 * * *) → local_ops_spawn():
--     hotspot  = the airport of each airline owner's LATEST ACARS landing in the last local_ops_hotspot_hours (one per
--                player, personal companies excluded, ACARS only: parking an aircraft does not attract missions)
--     origin   = a random airport local_ops_ring_min_nm–local_ops_ring_max_nm from the hotspot (never the hotspot itself,
--                never the hotspot company's HQ or an active FBO of it, no other OPEN mission there, same template not used
--                at that airport within local_ops_cooldown_days)
--     template = weighted random from local_ops_templates; templates already used near the hotspot within
--                local_ops_region_days go last (variety: "not the same 4 missions")
--     payout   = the standard special_mission_payout / charter_mission_payout (no crisis multiplier) × 0.9–1.1
--                × local_ops_payout_multiplier; the mission is open to every airline (no exclusivity)
--   caps: local_ops_max_open in total, local_ops_open_per_area around one hotspot, local_ops_per_run hotspots per run.
--   Local missions are excluded from the open-target counter of refresh_special_missions (anchor patch /*CR50:count*/),
--   so they never push the global random missions off the board.
--
-- G3 board (get_mission_board, authenticated): one slim jsonb instead of select('*') + a refresh RPC on every page view:
--   * refresh_special_missions runs at most once per mission_board_refresh_seconds (singleton row lock, first caller wins)
--   * OPEN and not expired (expired rows are no longer shown between refreshes), crisis first, then nearest to the caller's
--     airline aircraft, at most mission_board_open_limit rows + the caller's ACCEPTED + last 10 COMPLETED
--   * near_nm / near_registration: distance from the caller's nearest active airline aircraft to the mission origin,
--     computed here (fleet_aircraft.location_icao has no coordinates and the client never loads the airport catalogue)
--
-- Rollback (manual):
--   SELECT cron.unschedule('smoothsky-local-ops');
--   UPDATE public.economy_config SET value = 'false' WHERE key = 'local_ops_enabled';
--   (Open local missions expire on their own; the frontend falls back to nothing new. Do not drop the columns while any
--    local mission is OPEN or ACCEPTED.)

BEGIN;

-- 0) Pre-check ------------------------------------------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'special_missions' AND column_name = 'world_event_id')
    THEN RAISE EXCEPTION '0132 needs 0126 (CR-47) first'; END IF;
  IF to_regclass('public.flight_career_facts') IS NULL THEN RAISE EXCEPTION '0132 needs 0128 (Pre-1.0 step 1) first'; END IF;
  IF to_regprocedure('public.charter_mission_payout(integer,numeric)') IS NULL
     OR to_regprocedure('public.special_mission_payout(text,numeric,numeric)') IS NULL
    THEN RAISE EXCEPTION '0132 needs the special-mission payout functions (0088/0089)'; END IF;
END $$;

-- 1) Configuration (editable in admin; changes apply to new missions only) -------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
  ('local_ops_enabled',           'true',  'CR-50: spawn Local Ops missions near active pilots'),
  ('local_ops_max_open',          '30',    'CR-50: maximum OPEN Local Ops missions worldwide'),
  ('local_ops_open_per_area',     '2',     'CR-50: maximum OPEN Local Ops missions within the ring around one hotspot'),
  ('local_ops_per_run',           '10',    'CR-50: hotspots (players) served per cron run'),
  ('local_ops_hotspot_hours',     '48',    'CR-50: a player counts as active if their airline settled an ACARS landing in this window'),
  ('local_ops_ring_min_nm',       '25',    'CR-50: minimum distance of a mission origin from the hotspot (never the hotspot itself)'),
  ('local_ops_ring_max_nm',       '120',   'CR-50: maximum distance of a mission origin from the hotspot'),
  ('local_ops_expiry_hours',      '24',    'CR-50: board lifetime of an unaccepted Local Ops mission'),
  ('local_ops_cooldown_days',     '14',    'CR-50: the same template is not offered again from the same airport within this window'),
  ('local_ops_region_days',       '3',     'CR-50: templates used near a hotspot within this window are picked last'),
  ('local_ops_payout_multiplier', '1.0',   'CR-50: multiplier on the standard special-mission payout (frozen at creation)'),
  ('mission_board_refresh_seconds','120',  'G3: refresh_special_missions runs at most once per this many seconds from the board'),
  ('mission_board_open_limit',    '80',    'G3: maximum OPEN missions returned by get_mission_board')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.local_ops_cfg(p_key text, p_default numeric) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT CASE WHEN jsonb_typeof(value) = 'number' THEN (value #>> '{}')::numeric
                               WHEN jsonb_typeof(value) = 'boolean' THEN CASE WHEN (value #>> '{}')::boolean THEN 1 ELSE 0 END
                               WHEN jsonb_typeof(value) = 'string' AND (value #>> '{}') ~ '^-?[0-9.]+$' THEN (value #>> '{}')::numeric END
                   FROM economy_config WHERE key = p_key), p_default) $$;

-- Great-circle distance in NM (same formula as refresh_special_missions); immutable helper.
CREATE OR REPLACE FUNCTION public.local_ops_nm(p_lat1 double precision, p_lon1 double precision, p_lat2 double precision, p_lon2 double precision)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT (3440.065 * 2 * asin(sqrt(least(1, power(sin(radians(p_lat2 - p_lat1) / 2), 2)
         + cos(radians(p_lat1)) * cos(radians(p_lat2)) * power(sin(radians(p_lon2 - p_lon1) / 2), 2)))))::numeric $$;

-- 2) Templates (server-only; texts frozen into the mission row at creation) -----------------------------------------------
CREATE TABLE IF NOT EXISTS public.local_ops_templates (
  id              text PRIMARY KEY,
  category        text NOT NULL CHECK (category IN ('MEDEVAC', 'AOG', 'CHARTER')),
  title           text NOT NULL CHECK (length(title) <= 80),
  story           text NOT NULL CHECK (length(story) <= 200),
  kg_min          integer NOT NULL DEFAULT 0 CHECK (kg_min >= 0),
  kg_max          integer NOT NULL DEFAULT 0 CHECK (kg_max >= kg_min),
  pax_min         integer NOT NULL DEFAULT 0 CHECK (pax_min >= 0),
  pax_max         integer NOT NULL DEFAULT 0 CHECK (pax_max >= pax_min),
  deadline_h      numeric NOT NULL CHECK (deadline_h > 0),
  min_nm          numeric NOT NULL CHECK (min_nm >= 20),
  max_nm          numeric NOT NULL CHECK (max_nm > min_nm),
  min_rwy_ft      integer NOT NULL DEFAULT 1500,
  origin_size_max smallint NOT NULL DEFAULT 7 CHECK (origin_size_max BETWEEN 1 AND 7),
  dest_size_min   smallint NOT NULL DEFAULT 1 CHECK (dest_size_min BETWEEN 1 AND 7),
  weight          numeric NOT NULL DEFAULT 1 CHECK (weight > 0),
  enabled         boolean NOT NULL DEFAULT true,
  CHECK ((category = 'CHARTER' AND pax_min >= 1) OR (category <> 'CHARTER' AND kg_min >= 50 AND pax_max = 0))
);
ALTER TABLE public.local_ops_templates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.local_ops_templates FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.local_ops_templates TO service_role;

-- {o} = origin city (or airport name), {d} = destination city. New rows only: admin tuning of existing rows is kept.
INSERT INTO public.local_ops_templates
  (id, category, title, story, kg_min, kg_max, pax_min, pax_max, deadline_h, min_nm, max_nm, min_rwy_ft, origin_size_max, dest_size_min, weight) VALUES
  ('vaccines',        'MEDEVAC', 'Vaccines for the {d} clinic',     'The clinic in {d} ran out of flu vaccine before the weekend. Cold boxes are waiting on the {o} apron.',                     120, 220,  0,  0, 3,   40, 180, 1500, 7, 2, 1.2),
  ('organ_transfer',  'MEDEVAC', 'Donor organ to {d}',              'A transplant team in {d} is scrubbing in. The cold box leaves {o} the moment you are on the ramp.',                         80, 140,  0,  0, 2,   60, 220, 2500, 7, 4, 0.8),
  ('antivenom',       'MEDEVAC', 'Antivenom run to {d}',            'A farmhand near {d} was bitten in the fields. The only antivenom stock in the region sits in {o}.',                          60, 120,  0,  0, 2.5, 40, 160, 1500, 7, 1, 0.8),
  ('blood_bank',      'MEDEVAC', 'Blood bank resupply',             'The hospital in {d} needs O-negative after a highway pile-up. Insulated crates are ready in {o}.',                         150, 250,  0,  0, 2.5, 40, 200, 2000, 7, 3, 1.0),
  ('harvester',       'AOG',     'Harvester gearbox for {d}',       'Harvest stops near {d} until a new gearbox arrives. The dealer in {o} has one crated and ready.',                          250, 500,  0,  0, 6,   40, 200, 1500, 7, 1, 1.2),
  ('wind_turbine',    'AOG',     'Wind turbine controller',         'A wind farm outside {d} is idle with a failed controller board. The spare ships from {o}.',                                 150, 350,  0,  0, 6,   50, 220, 2000, 7, 1, 1.0),
  ('ferry_engine',    'AOG',     'Ferry engine parts',              'The island ferry at {d} is stuck in port with a cracked injector pump. Parts and a tool chest wait in {o}.',                400, 900,  0,  0, 8,   50, 250, 2500, 7, 1, 0.8),
  ('prop_governor',   'AOG',     'Prop governor for a stranded Otter', 'A bush operator at {d} has an aircraft on the ground waiting for a prop governor from the shop in {o}.',                120, 250,  0,  0, 5,   40, 200, 1500, 7, 1, 1.0),
  ('telecom_battery', 'AOG',     'Telecom mast battery pack',       'The valley around {d} has lost mobile coverage. A battery bank for the mast is palletised in {o}.',                         300, 700,  0,  0, 6,   40, 200, 2000, 7, 1, 0.8),
  ('school_trip',     'CHARTER', 'School trip to {d}',              'A class from {o} has a museum day booked in {d}. Light bags, a nervous teacher, very excited passengers.',                    0,   0, 10, 18, 24,  60, 250, 2500, 3, 4, 1.2),
  ('junior_team',     'CHARTER', 'Juniors to the cup final',        'The {o} under-17 team must reach {d} before the evening kick-off. The coach asked for a smooth landing.',                     0,   0, 12, 18, 18,  60, 250, 2500, 7, 3, 1.0),
  ('wedding_party',   'CHARTER', 'Wedding party to {d}',            'The bride''s family from {o} is late for a wedding in {d}. Dresses in garment bags, cake in the cabin.',                    0,   0,  6, 14, 12,  50, 250, 2000, 7, 2, 0.8),
  ('choir_tour',      'CHARTER', 'Village choir on tour',           'The {o} choir sings tonight in {d}. Twelve voices, one accordion, no idea what a crosswind is.',                              0,   0,  8, 16, 24,  60, 250, 2000, 4, 3, 0.8),
  ('anglers',         'CHARTER', 'Anglers'' weekend at {d}',        'Three friends from {o} booked a fishing weekend near {d}. Rods, cool boxes and big stories.',                                 0,   0,  2,  3, 24,  40, 200, 1500, 7, 1, 1.0),
  ('survey_crew',     'CHARTER', 'Survey crew to {d}',              'A geology team in {o} needs to reach a field site near {d} before the weather window closes.',                               0,   0,  3,  5, 12,  40, 220, 1500, 7, 1, 1.0),
  ('shift_change',    'CHARTER', 'Factory shift change',            'The plant in {d} needs its relief shift from {o} by morning. Hard hats on the overhead racks.',                              0,   0, 22, 44, 12,  60, 250, 4000, 7, 3, 0.6)
ON CONFLICT (id) DO NOTHING;

-- 3) special_missions: local fields (frozen texts) + indexes --------------------------------------------------------------
ALTER TABLE public.special_missions
  ADD COLUMN IF NOT EXISTS local_template_id text REFERENCES public.local_ops_templates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS local_title text,
  ADD COLUMN IF NOT EXISTS local_story text;
CREATE INDEX IF NOT EXISTS special_missions_cr50_local_idx
  ON public.special_missions (local_template_id, origin_icao, created_at DESC) WHERE local_template_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS special_missions_cr50_mine_idx
  ON public.special_missions (accepted_by, status, completed_at DESC) WHERE accepted_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS flight_career_facts_cr50_recent
  ON public.flight_career_facts (completed_at DESC) INCLUDE (company_id, dest_icao) WHERE is_acars;

-- 4) Board refresh throttle (singleton) -----------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.mission_board_state (
  singleton    boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  refreshed_at timestamptz NOT NULL DEFAULT '-infinity'
);
INSERT INTO public.mission_board_state (singleton) VALUES (true) ON CONFLICT (singleton) DO NOTHING;
ALTER TABLE public.mission_board_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mission_board_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.mission_board_state TO service_role;

-- 5) Spawner ----------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.local_ops_spawn() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
DECLARE
  max_open int := local_ops_cfg('local_ops_max_open', 30)::int;
  per_area int := local_ops_cfg('local_ops_open_per_area', 2)::int;
  per_run  int := local_ops_cfg('local_ops_per_run', 10)::int;
  ring_min numeric := local_ops_cfg('local_ops_ring_min_nm', 25);
  ring_max numeric := local_ops_cfg('local_ops_ring_max_nm', 120);
  hrs      numeric := local_ops_cfg('local_ops_hotspot_hours', 48);
  expiry   numeric := local_ops_cfg('local_ops_expiry_hours', 24);
  cooldown numeric := local_ops_cfg('local_ops_cooldown_days', 14);
  region_d numeric := local_ops_cfg('local_ops_region_days', 3);
  mult     numeric := local_ops_cfg('local_ops_payout_multiplier', 1.0);
  h record; t local_ops_templates%ROWTYPE; o airports%ROWTYPE; d airports%ROWTYPE;
  open_local int; area_open int; recent text[]; tries int; made int := 0; seen int := 0;
  nm numeric; kg int; pax int; pay numeric; o_name text; d_name text;
BEGIN
  IF local_ops_cfg('local_ops_enabled', 1) = 0 THEN RETURN jsonb_build_object('skipped', 'disabled'); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('smoothsky.special_missions'));
  UPDATE special_missions SET status = 'EXPIRED'
   WHERE status = 'OPEN' AND expires_at < now() AND local_template_id IS NOT NULL;
  SELECT count(*) INTO open_local FROM special_missions WHERE status = 'OPEN' AND local_template_id IS NOT NULL;

  FOR h IN
    WITH last AS (
      SELECT DISTINCT ON (c.user_id) c.user_id, c.id AS company_id, c.home_base_icao, f.dest_icao, a.lat, a.lon
        FROM flight_career_facts f
        JOIN companies c ON c.id = f.company_id AND NOT c.is_personal
        JOIN airports a ON a.icao = f.dest_icao
       WHERE f.is_acars AND f.completed_at > now() - make_interval(secs => (hrs * 3600)::double precision)
       ORDER BY c.user_id, f.completed_at DESC)
    SELECT * FROM last ORDER BY random() LIMIT greatest(per_run, 0)
  LOOP
    EXIT WHEN open_local >= max_open;
    seen := seen + 1;
    SELECT count(*) INTO area_open
      FROM special_missions m JOIN airports a ON a.icao = m.origin_icao
     WHERE m.status = 'OPEN' AND m.local_template_id IS NOT NULL
       AND a.lat BETWEEN h.lat - ring_max / 60 AND h.lat + ring_max / 60
       AND local_ops_nm(a.lat, a.lon, h.lat, h.lon) <= ring_max;
    CONTINUE WHEN area_open >= per_area;

    SELECT coalesce(array_agg(DISTINCT m.local_template_id), '{}') INTO recent
      FROM special_missions m JOIN airports a ON a.icao = m.origin_icao
     WHERE m.local_template_id IS NOT NULL
       AND m.created_at > now() - make_interval(secs => (region_d * 86400)::double precision)
       AND a.lat BETWEEN h.lat - 2 * ring_max / 60 AND h.lat + 2 * ring_max / 60
       AND local_ops_nm(a.lat, a.lon, h.lat, h.lon) <= 2 * ring_max;

    tries := 0;
    FOR t IN SELECT x.* FROM local_ops_templates x WHERE x.enabled
              ORDER BY (x.id = ANY (recent)), -ln(greatest(random(), 1e-9)) / x.weight
    LOOP
      tries := tries + 1;
      EXIT WHEN tries > 5;
      SELECT a.* INTO o FROM airports a
       WHERE a.lat BETWEEN h.lat - ring_max / 60 AND h.lat + ring_max / 60
         AND a.icao <> h.dest_icao AND a.icao <> coalesce(h.home_base_icao, '')
         AND a.airport_type IN ('small_airport', 'medium_airport', 'large_airport')
         AND a.size <= t.origin_size_max AND coalesce(a.longest_runway_ft, 0) >= t.min_rwy_ft
         AND local_ops_nm(a.lat, a.lon, h.lat, h.lon) BETWEEN ring_min AND ring_max
         AND NOT EXISTS (SELECT 1 FROM company_fobs b WHERE b.company_id = h.company_id AND b.airport_icao = a.icao AND b.closed_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM special_missions m WHERE m.origin_icao = a.icao AND m.status = 'OPEN')
         AND NOT EXISTS (SELECT 1 FROM special_missions m WHERE m.local_template_id = t.id AND m.origin_icao = a.icao
                          AND m.created_at > now() - make_interval(secs => (cooldown * 86400)::double precision))
       ORDER BY random() LIMIT 1;
      CONTINUE WHEN NOT FOUND;
      SELECT b.* INTO d FROM airports b
       WHERE b.lat BETWEEN o.lat - t.max_nm / 60 AND o.lat + t.max_nm / 60
         AND b.icao <> o.icao
         AND b.airport_type IN ('small_airport', 'medium_airport', 'large_airport')
         AND b.size >= t.dest_size_min AND coalesce(b.longest_runway_ft, 0) >= t.min_rwy_ft
         AND local_ops_nm(o.lat, o.lon, b.lat, b.lon) BETWEEN t.min_nm AND t.max_nm
       ORDER BY random() LIMIT 1;
      CONTINUE WHEN NOT FOUND;

      nm := round(local_ops_nm(o.lat, o.lon, d.lat, d.lon), 1);
      IF t.category = 'CHARTER' THEN
        pax := t.pax_min + floor(random() * (t.pax_max - t.pax_min + 1))::int;
        kg  := greatest(pax * 15, 1);
        pay := charter_mission_payout(pax, nm);
      ELSE
        pax := 0;
        kg  := t.kg_min + floor(random() * (t.kg_max - t.kg_min + 1))::int;
        pay := special_mission_payout(t.category, nm, kg);
      END IF;
      o_name := coalesce(nullif(btrim(o.city), ''), o.name, o.icao);
      d_name := coalesce(nullif(btrim(d.city), ''), d.name, d.icao);
      INSERT INTO special_missions (category, origin_icao, destination_icao, distance_nm, cargo_kg, passengers, payout,
                                    deadline_hours, expires_at, local_template_id, local_title, local_story)
      VALUES (t.category, o.icao, d.icao, nm, kg, pax, greatest(round(pay * (0.9 + random() * 0.2) * mult), 1),
              t.deadline_h, now() + make_interval(secs => (expiry * 3600)::double precision), t.id,
              left(replace(replace(t.title, '{o}', o_name), '{d}', d_name), 120),
              left(replace(replace(t.story, '{o}', o_name), '{d}', d_name), 260));
      made := made + 1;
      open_local := open_local + 1;
      EXIT;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('hotspots', seen, 'created', made, 'open_local', open_local);
END $function$;

-- 6) G3: slim, owner-aware mission board -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_mission_board() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
DECLARE uid uuid := auth.uid(); lim int := least(200, greatest(10, local_ops_cfg('mission_board_open_limit', 80)::int)); rows jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  -- Throttled refresh: the first caller after the interval takes the row lock and refreshes; others skip it.
  UPDATE mission_board_state SET refreshed_at = now()
   WHERE singleton AND refreshed_at < now() - make_interval(secs => local_ops_cfg('mission_board_refresh_seconds', 120)::double precision);
  IF FOUND THEN PERFORM refresh_special_missions(); END IF;

  WITH fleet AS (
    SELECT fa.registration, ap.lat, ap.lon
      FROM fleet_aircraft fa
      JOIN companies c ON c.id = fa.company_id AND c.user_id = uid AND NOT c.is_personal
      JOIN airports ap ON ap.icao = fa.location_icao
     WHERE fa.returned_at IS NULL),
  open_rows AS (
    SELECT m.*, n.near_nm, n.near_registration
      FROM special_missions m
      JOIN airports o ON o.icao = m.origin_icao
      LEFT JOIN LATERAL (
        SELECT round(local_ops_nm(f.lat, f.lon, o.lat, o.lon)) AS near_nm, f.registration AS near_registration
          FROM fleet f ORDER BY local_ops_nm(f.lat, f.lon, o.lat, o.lon) LIMIT 1) n ON true
     WHERE m.status = 'OPEN' AND m.expires_at > now()
     ORDER BY m.is_crisis DESC, n.near_nm ASC NULLS LAST, m.created_at DESC
     LIMIT lim),
  mine AS (
    (SELECT m.*, NULL::numeric AS near_nm, NULL::text AS near_registration
       FROM special_missions m WHERE m.accepted_by = uid AND m.status = 'ACCEPTED')
    UNION ALL
    (SELECT m.*, NULL::numeric, NULL::text
       FROM special_missions m WHERE m.accepted_by = uid AND m.status = 'COMPLETED'
      ORDER BY m.completed_at DESC NULLS LAST LIMIT 10)),
  board AS (SELECT * FROM open_rows UNION ALL SELECT * FROM mine)
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id, 'category', b.category, 'status', b.status,
           'origin_icao', b.origin_icao, 'destination_icao', b.destination_icao, 'distance_nm', b.distance_nm,
           'cargo_kg', b.cargo_kg, 'passengers', b.passengers, 'payout', b.payout, 'deadline_hours', b.deadline_hours,
           'expires_at', b.expires_at, 'deadline_at', b.deadline_at, 'accepted_by', b.accepted_by, 'flight_id', b.flight_id,
           'final_payout', b.final_payout, 'delivered_late', b.delivered_late,
           'is_crisis', b.is_crisis, 'crisis_tag', b.crisis_tag,
           'is_local', b.local_template_id IS NOT NULL, 'local_title', b.local_title, 'local_story', b.local_story,
           'near_nm', b.near_nm, 'near_registration', b.near_registration)), '[]'::jsonb)
    INTO rows FROM board b;
  RETURN jsonb_build_object('missions', rows, 'server_time', floor(extract(epoch FROM clock_timestamp()) * 1000));
END $function$;

-- 7) Anchor patch: local missions do not count toward the global random-mission target ----------------------------------
DO $patch$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.refresh_special_missions()'::regprocedure);
  IF position('/*CR50:count*/' IN d) > 0 THEN RETURN; END IF;
  IF position('world_event_id IS NULL /*CR47:count*/' IN d) = 0 THEN
    RAISE EXCEPTION '0132 anchor CR50:count not found in refresh_special_missions (needs 0126)';
  END IF;
  d := replace(d, 'world_event_id IS NULL /*CR47:count*/',
                  'world_event_id IS NULL /*CR47:count*/ AND local_template_id IS NULL /*CR50:count*/');
  EXECUTE d;
END $patch$;

-- 8) Grants ------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.local_ops_spawn(), public.local_ops_cfg(text, numeric),
  public.local_ops_nm(double precision, double precision, double precision, double precision) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.local_ops_spawn(), public.local_ops_cfg(text, numeric),
  public.local_ops_nm(double precision, double precision, double precision, double precision) TO service_role;
REVOKE ALL ON FUNCTION public.get_mission_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_mission_board() TO authenticated, service_role;

-- 9) Schedule (cron.schedule with an existing name updates the job, so a re-run does not duplicate it) ----------------------
DO $$ BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.schedule('smoothsky-local-ops', '40 */3 * * *', 'SELECT public.local_ops_spawn()');
  END IF;
END $$;

COMMIT;

-- First run without waiting for the cron (SQL Editor):
--   SELECT public.local_ops_spawn();   -- {"hotspots":…, "created":…, "open_local":…}
-- Post-check (read-only):
--   SELECT category, origin_icao, destination_icao, distance_nm, passengers, cargo_kg, payout, local_title, expires_at
--     FROM public.special_missions WHERE local_template_id IS NOT NULL ORDER BY created_at DESC LIMIT 20;
--   SELECT jobname, schedule FROM cron.job WHERE jobname = 'smoothsky-local-ops';
--   SELECT position('/*CR50:count*/' IN pg_get_functiondef('public.refresh_special_missions()'::regprocedure)) > 0;
