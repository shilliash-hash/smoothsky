-- 0211 · CR-116 Local Ops: 32 new templates, every template has a mission class, spawner picks jobs the pilot can fly
-- Manual, replayable (Supabase SQL Editor, one transaction). Requires 0132, 0151, 0163, 0177.
-- Why: 16 templates, most players could see only a few (T4/T6/T7: none), and the spawner did not look at load or class,
--   so it created jobs the hotspot pilot could not see that still used the 2-per-area limit.
-- Changes:
--   1) local_ops_templates.aircraft_class (same pills as CR-71); the 16 existing rows get the class they already had.
--   2) 32 new templates: T1 (7), T2-T3 (4), Bizjet T4 (8), Regional T5 (13). T4 / T5 use the world-mission distance
--      bands, class rate (CR-83) and class multiplier, so a local job pays like the world job of the same size.
--   3) local_ops_spawn: with a known aircraft type (last ACARS landing) only templates of its class and load are used;
--      PAX / kg / distance are clamped to that type. Types without a matching template (T6, T7, ...) keep the old
--      behaviour (General Aviation and Cargo T2-T3 templates). Never-used templates come first, then the oldest one.
--   4) local_ops_region_days 3 -> 7 (only while still at the default).
-- Unchanged: existing missions, frozen quotes, settled flights, ledger, caps, expiry, payout functions, world missions.
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.mission_class_tier_ok(text,integer)') IS NULL
     OR to_regprocedure('public.mission_class_cfg(text,text,numeric)') IS NULL THEN RAISE EXCEPTION '0211 needs 0163 (CR-71)'; END IF;
  IF position('/*CR62:spawn*/' IN pg_get_functiondef('public.local_ops_spawn()'::regprocedure)) = 0
     AND position('/*CR116:spawn*/' IN pg_get_functiondef('public.local_ops_spawn()'::regprocedure)) = 0
    THEN RAISE EXCEPTION '0211 needs local_ops_spawn from 0151 (CR-62)'; END IF;
END $$;

ALTER TABLE public.local_ops_templates ADD COLUMN IF NOT EXISTS aircraft_class text;
ALTER TABLE public.local_ops_templates DROP CONSTRAINT IF EXISTS local_ops_templates_class_check;
ALTER TABLE public.local_ops_templates ADD CONSTRAINT local_ops_templates_class_check CHECK (aircraft_class IS NULL OR aircraft_class IN
  ('GA_T1_T3','BIZJET_T4','REGIONAL_T5','MEDIUM_T6','LONGHAUL_T7','CARGO_T2_T3','CARGO_T4_T5','CARGO_T6_T7'));

UPDATE public.local_ops_templates
   SET aircraft_class = CASE WHEN category <> 'CHARTER' THEN 'CARGO_T2_T3' WHEN pax_min > 19 THEN 'REGIONAL_T5' ELSE 'GA_T1_T3' END
 WHERE aircraft_class IS NULL;

-- {o} = origin city, {d} = destination city
INSERT INTO public.local_ops_templates
  (id, category, title, story, kg_min, kg_max, pax_min, pax_max, deadline_h, min_nm, max_nm, min_rwy_ft, origin_size_max, dest_size_min, weight, aircraft_class) VALUES
  -- More for the classes with the fewest jobs: one-seat T1, Bizjet T4, Regional T5 (passengers and freight)
  ('notary_visit',     'CHARTER', 'Notary to {d}',                   'A signature cannot wait in {d}. The notary in {o} has the seal in a coat pocket.',                            0,    0,  1,  1, 8,   40, 160, 1500, 7, 1, 1.0, 'GA_T1_T3'),
  ('local_reporter',   'CHARTER', 'Reporter on a deadline',          'A reporter in {o} has to file from {d} before the evening edition closes.',                                   0,    0,  1,  1, 6,   40, 160, 1500, 7, 1, 1.0, 'GA_T1_T3'),
  ('flight_examiner',  'CHARTER', 'Flight examiner to {d}',          'Two students at {d} are waiting for a checkride. The examiner is in {o} and does not like delays.',           0,    0,  1,  1, 12,  40, 160, 1500, 7, 1, 0.9, 'GA_T1_T3'),
  ('ferry_pickup',     'CHARTER', 'Ferry pilot to collect a plane',  'An aircraft sits ready at {d}, but the pilot who will ferry it home is still in {o}.',                        0,    0,  1,  1, 24,  40, 180, 1500, 7, 1, 0.9, 'GA_T1_T3'),
  ('merger_talks',     'CHARTER', 'Merger talks in {d}',             'Negotiators from {o} want one more round in {d} before the markets open.',                                    0,    0,  4,  9, 8,  300, 900, 4000, 7, 3, 1.0, 'BIZJET_T4'),
  ('team_scouts',      'CHARTER', 'Scouts to the big match',         'A club''s scouting staff leaves {o} to watch a player in {d} before rivals do.',                               0,    0,  4,  8, 8,  300, 900, 4000, 7, 3, 0.9, 'BIZJET_T4'),
  ('gallery_loan',     'CHARTER', 'Curators with a loan',            'Curators from {o} escort a small masterpiece to the opening in {d}. It gets its own seat.',                   0,    0,  4,  6, 12, 300, 900, 4000, 7, 3, 0.8, 'BIZJET_T4'),
  ('crisis_engineers', 'CHARTER', 'Specialists to a stopped plant',  'A plant near {d} is down and the only engineers who know the system are in {o}.',                             0,    0,  4,  9, 6,  300, 900, 4000, 7, 3, 1.0, 'BIZJET_T4'),
  ('congress',         'CHARTER', 'Medical congress charter',        'Doctors from {o} travel together to the congress in {d}, poster tubes and all.',                              0,    0, 35, 65, 24, 150, 600, 4000, 7, 3, 0.9, 'REGIONAL_T5'),
  ('stranded_guests',  'CHARTER', 'Guests stranded by a strike',     'Rail services are out and a hotel in {o} is full of people who must be in {d} tonight.',                      0,    0, 30, 70, 8,  150, 600, 4000, 7, 3, 1.0, 'REGIONAL_T5'),
  ('factory_visit',    'CHARTER', 'Customers to the factory',        'A manufacturer flies its buyers from {o} to see the new line in {d}.',                                        0,    0, 25, 50, 12, 150, 600, 4000, 7, 3, 0.9, 'REGIONAL_T5'),
  ('dance_company',    'CHARTER', 'Dance company to {d}',            'The dancers from {o} open in {d} tomorrow. Costumes ride in the hold, nerves ride in the cabin.',             0,    0, 30, 60, 24, 150, 600, 4000, 7, 3, 0.8, 'REGIONAL_T5'),
  ('car_line_parts',   'AOG',     'Assembly line parts to {d}',      'A car plant near {d} has hours of stock left. Pallets of wiring harnesses are waiting in {o}.',            1500, 2600,  0,  0, 6,  200, 700, 5000, 7, 3, 1.0, 'CARGO_T4_T5'),
  ('tour_rig',         'AOG',     'Stage rig for the {d} show',      'The tour truck broke down. Lights and speakers in {o} must reach {d} before doors open.',                  2000, 2600,  0,  0, 8,  200, 700, 5000, 7, 3, 0.9, 'CARGO_T4_T5'),
  ('pharma_pallets',   'AOG',     'Pharmacy stock to {d}',           'Pharmacies around {d} are running short. The wholesaler in {o} has the pallets wrapped.',                  1500, 2500,  0,  0, 8,  200, 700, 5000, 7, 3, 1.0, 'CARGO_T4_T5'),
  ('pump_station',     'AOG',     'Flood pumps to {d}',              'The river is over the road near {d}. High-capacity pumps are loaded and waiting in {o}.',                  2000, 2600,  0,  0, 6,  200, 700, 5000, 7, 3, 0.9, 'CARGO_T4_T5'),
  -- General Aviation, small enough for T1
  ('photo_flight',     'CHARTER', 'Aerial photographer to {d}',      'A photographer in {o} has one day of clear light to shoot the coast and fields around {d}.',                  0,    0,  1,  2, 24,  40, 160, 1500, 7, 1, 1.0, 'GA_T1_T3'),
  ('stud_vet',         'CHARTER', 'Vet to the stud farm',            'A mare near {d} is having a hard foaling. The only equine vet free tonight is waiting in {o}.',               0,    0,  1,  1, 3,   40, 180, 1500, 7, 1, 0.9, 'GA_T1_T3'),
  ('field_mechanic',   'CHARTER', 'Mechanic with a toolbox',         'A licensed mechanic in {o} is needed at {d}, where a club aircraft will not start. Tool bag on the lap.',     0,    0,  1,  2, 8,   40, 160, 1500, 7, 1, 1.0, 'GA_T1_T3'),
  -- General Aviation / light cargo, T2-T3
  ('zoo_serum',        'MEDEVAC', 'Serum for the zoo in {d}',        'A keeper at {d} zoo was bitten by a viper from the reptile house. The matching serum is in {o}.',            80,  160,  0,  0, 2.5, 40, 180, 1500, 7, 2, 0.6, 'CARGO_T2_T3'),
  ('ski_lift',         'AOG',     'Ski lift parts to {d}',           'The main lift above {d} stopped on a Friday. A drive coupling and bearings are crated in {o}.',             300,  700,  0,  0, 6,   40, 200, 1500, 7, 1, 0.8, 'CARGO_T2_T3'),
  ('film_crew',        'CHARTER', 'Film crew on location',           'A small crew from {o} shoots at {d} tomorrow. Cameras, tripods and a director who hates waiting.',            0,    0,  4,  8, 18,  50, 250, 2000, 7, 1, 0.8, 'GA_T1_T3'),
  ('mountain_rescue',  'CHARTER', 'Mountain rescue team to {d}',     'Hikers are missing above {d}. A rescue team with dogs and ropes is ready to board in {o}.',                  0,    0,  4,  8, 4,   40, 200, 1500, 7, 1, 0.7, 'GA_T1_T3'),
  -- Bizjet T4
  ('board_signing',    'CHARTER', 'Signing day in {d}',              'Directors from {o} must be at the table in {d} before the offer lapses. Quiet cabin, strong coffee.',         0,    0,  4,  9, 8,  300, 900, 4000, 7, 3, 1.2, 'BIZJET_T4'),
  ('transplant_team',  'CHARTER', 'Transplant surgeons to {d}',      'A surgical team in {o} has a donor match waiting in {d}. Instruments travel in the cabin with them.',         0,    0,  4,  6, 4,  300, 800, 4000, 7, 3, 0.8, 'BIZJET_T4'),
  ('headliner',        'CHARTER', 'Headliner to the festival',       'The band from {o} goes on stage near {d} tonight. The manager has already asked twice about the weather.',    0,    0,  4, 10, 8,  300, 900, 4000, 7, 3, 1.0, 'BIZJET_T4'),
  ('court_team',       'CHARTER', 'Legal team before the hearing',   'Lawyers in {o} are due in court in {d} in the morning, with three boxes of files and no sleep.',              0,    0,  4,  8, 12, 300, 900, 4000, 7, 3, 1.0, 'BIZJET_T4'),
  -- Regional T5
  ('away_supporters',  'CHARTER', 'Away match: squad and fans',      'The {o} club flies to {d} with its first team and the loudest supporters it could find.',                    0,    0, 40, 70, 12, 150, 600, 4000, 7, 3, 1.0, 'REGIONAL_T5'),
  ('rig_crew',         'CHARTER', 'Rig crew rotation',               'The offshore shift changes through {d}. A full crew with survival bags is checking in at {o}.',               0,    0, 30, 60, 12, 150, 600, 4000, 7, 3, 1.0, 'REGIONAL_T5'),
  ('orchestra',        'CHARTER', 'Orchestra on tour',               'The {o} philharmonic plays in {d} tomorrow. The cellos have their own seats.',                                0,    0, 45, 68, 24, 150, 600, 4000, 7, 3, 0.8, 'REGIONAL_T5'),
  ('spare_engine',     'AOG',     'Replacement engine for {d}',      'An airliner is grounded at {d} with a damaged engine. The spare sits on its stand in the {o} hangar.',     2000, 2600,  0,  0, 12, 200, 700, 5000, 7, 3, 1.0, 'CARGO_T4_T5'),
  ('hospital_power',   'AOG',     'Generators for the {d} hospital', 'A substation failure left the hospital in {d} on its last backup. Portable generators are ready in {o}.',  1800, 2600,  0,  0, 8,  200, 700, 5000, 7, 3, 1.0, 'CARGO_T4_T5')
ON CONFLICT (id) DO NOTHING;

UPDATE public.economy_config SET value = '7'::jsonb WHERE key = 'local_ops_region_days' AND value = '3'::jsonb;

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
  region_d numeric := local_ops_cfg('local_ops_region_days', 7);
  mult     numeric := local_ops_cfg('local_ops_payout_multiplier', 1.0);
  bonus    numeric := coalesce((SELECT all_cargo_capacity_bonus FROM operating_rules LIMIT 1), 0.5);
  rng_share numeric := least(1, greatest(0.1, economy_number_or('mission_class_range_share', 0.8)));
  h record; t local_ops_templates%ROWTYPE; o airports%ROWTYPE; d airports%ROWTYPE; ac aircraft_types%ROWTYPE;
  open_local int; area_open int; recent text[]; tries int; made int := 0; seen int := 0;
  nm numeric; kg int; pax int; pay numeric; o_name text; d_name text;
  fit boolean; cap numeric; reach numeric; pax_hi int; kg_hi int; big_class boolean;
BEGIN
  /*CR116:spawn*/
  IF local_ops_cfg('local_ops_enabled', 1) = 0 THEN RETURN jsonb_build_object('skipped', 'disabled'); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('smoothsky.special_missions'));
  UPDATE special_missions SET status = 'EXPIRED'
   WHERE status = 'OPEN' AND expires_at < now() AND local_template_id IS NOT NULL;
  SELECT count(*) INTO open_local FROM special_missions WHERE status = 'OPEN' AND local_template_id IS NOT NULL;

  FOR h IN
    WITH last AS (
      SELECT DISTINCT ON (c.user_id) c.user_id, c.id AS company_id, c.home_base_icao, f.dest_icao, a.lat, a.lon, f.aircraft_type_id AS type_id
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

    -- templates used near this hotspot, oldest use first
    SELECT coalesce(array_agg(u.tid ORDER BY u.used), '{}') INTO recent
      FROM (SELECT m.local_template_id AS tid, max(m.created_at) AS used
              FROM special_missions m JOIN airports a ON a.icao = m.origin_icao
             WHERE m.local_template_id IS NOT NULL
               AND m.created_at > now() - make_interval(secs => (region_d * 86400)::double precision)
               AND a.lat BETWEEN h.lat - 2 * ring_max / 60 AND h.lat + 2 * ring_max / 60
               AND local_ops_nm(a.lat, a.lon, h.lat, h.lon) <= 2 * ring_max
             GROUP BY 1) u;

    -- is there any template the pilot's aircraft can fly?
    SELECT * INTO ac FROM aircraft_types WHERE id = h.type_id;
    cap   := floor(coalesce(ac.cargo_kg, 0) * (1 + CASE WHEN coalesce(ac.is_freighter, false) THEN 0 ELSE bonus END));
    reach := floor(coalesce(ac.range_nm, 0) * rng_share);
    fit := ac.id IS NOT NULL AND EXISTS (
      SELECT 1 FROM local_ops_templates x
       WHERE x.enabled AND (x.aircraft_class IS NULL OR mission_class_tier_ok(x.aircraft_class, ac.tier)) AND x.min_nm <= reach
         AND CASE WHEN x.category = 'CHARTER' THEN ac.pax >= x.pax_min AND ac.cargo_kg >= x.pax_min * 15 ELSE cap >= x.kg_min END);

    tries := 0;
    FOR t IN SELECT x.* FROM local_ops_templates x
              WHERE x.enabled AND CASE
                      WHEN fit THEN (x.aircraft_class IS NULL OR mission_class_tier_ok(x.aircraft_class, ac.tier)) AND x.min_nm <= reach
                                    AND CASE WHEN x.category = 'CHARTER' THEN ac.pax >= x.pax_min AND ac.cargo_kg >= x.pax_min * 15
                                             ELSE cap >= x.kg_min END
                      ELSE x.aircraft_class IS NULL OR x.aircraft_class IN ('GA_T1_T3', 'CARGO_T2_T3') END
              ORDER BY array_position(recent, x.id) NULLS FIRST, -ln(greatest(random(), 1e-9)) / x.weight
    LOOP
      tries := tries + 1;
      EXIT WHEN tries > 5;
      SELECT a.* INTO o FROM airports a
       WHERE a.lat BETWEEN h.lat - ring_max / 60 AND h.lat + ring_max / 60
         AND a.icao <> h.dest_icao AND a.icao <> coalesce(h.home_base_icao, '')
         AND a.airport_type IN ('small_airport', 'medium_airport', 'large_airport')
         AND a.size <= t.origin_size_max AND coalesce(a.longest_runway_ft, 0) >= t.min_rwy_ft
         AND (h.type_id IS NULL OR public.mission_runway_ok(h.type_id, a.icao, true))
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
         AND (h.type_id IS NULL OR public.mission_runway_ok(h.type_id, b.icao, true))
         AND local_ops_nm(o.lat, o.lon, b.lat, b.lon) BETWEEN t.min_nm AND CASE WHEN fit THEN least(t.max_nm, reach) ELSE t.max_nm END
       ORDER BY random() LIMIT 1;
      CONTINUE WHEN NOT FOUND;

      nm := round(local_ops_nm(o.lat, o.lon, d.lat, d.lon), 1);
      big_class := coalesce(t.aircraft_class IN ('BIZJET_T4', 'REGIONAL_T5', 'MEDIUM_T6', 'LONGHAUL_T7', 'CARGO_T4_T5', 'CARGO_T6_T7'), false);
      IF t.category = 'CHARTER' THEN
        pax_hi := CASE WHEN fit THEN least(t.pax_max, ac.pax, ac.cargo_kg / 15) ELSE t.pax_max END;
        pax := t.pax_min + floor(random() * (pax_hi - t.pax_min + 1))::int;
        kg  := greatest(pax * 15, 1);
        pay := charter_mission_payout(pax, nm);
        IF big_class THEN pay := pay + round(nm * greatest(0, mission_class_cfg('mission_class_charter_nm_rate', t.aircraft_class, 0))); END IF;
      ELSE
        pax := 0;
        kg_hi := CASE WHEN fit THEN least(t.kg_max, cap)::int ELSE t.kg_max END;
        kg  := t.kg_min + floor(random() * (kg_hi - t.kg_min + 1))::int;
        pay := special_mission_payout(t.category, nm, kg);
      END IF;
      IF big_class THEN pay := pay * mission_class_cfg('mission_class_payout_mult', t.aircraft_class, 1); END IF;
      o_name := coalesce(nullif(btrim(o.city), ''), o.name, o.icao);
      d_name := coalesce(nullif(btrim(d.city), ''), d.name, d.icao);
      INSERT INTO special_missions (category, origin_icao, destination_icao, distance_nm, cargo_kg, passengers, payout,
                                    deadline_hours, expires_at, local_template_id, local_title, local_story, aircraft_class)
      VALUES (t.category, o.icao, d.icao, nm, kg, pax, greatest(round(pay * (0.9 + random() * 0.2) * mult), 1),
              t.deadline_h, now() + make_interval(secs => (expiry * 3600)::double precision), t.id,
              left(replace(replace(t.title, '{o}', o_name), '{d}', d_name), 120),
              left(replace(replace(t.story, '{o}', o_name), '{d}', d_name), 260), t.aircraft_class);
      made := made + 1;
      open_local := open_local + 1;
      EXIT;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('hotspots', seen, 'created', made, 'open_local', open_local);
END $function$;

REVOKE ALL ON FUNCTION public.local_ops_spawn() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.local_ops_spawn() TO service_role;

COMMIT;

-- Result (read only): expected templates >= 48, no_class = 0, spawn_ok = true.
SELECT count(*) AS templates, count(*) FILTER (WHERE aircraft_class IS NULL) AS no_class,
       position('/*CR116:spawn*/' IN pg_get_functiondef('public.local_ops_spawn()'::regprocedure)) > 0 AS spawn_ok
  FROM public.local_ops_templates;
