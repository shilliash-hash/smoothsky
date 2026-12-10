-- 0126 — CR-47: Real-World Crisis Missions (USGS earthquakes + NASA EONET disasters).
-- Manual, replayable migration (Supabase SQL Editor: DEV first, then PROD). A second run changes nothing.
-- REQUIRES on the target database: 0117 (CR-32 relay), 0114/0116/0118 (CR-41/41b leagues), pg_net (installed on PROD),
-- pg_cron (available on PROD, enabled below). Function changes on existing objects are anchor patches on the LIVE
-- definitions (pg_get_functiondef): a missing anchor aborts the whole transaction and nothing changes.
-- Every UPDATE/DELETE carries a WHERE clause (pg_safeupdate on PROD).
--
-- Flow (no player browser ever calls an external feed, no polling):
--   cron 'smoothsky-crisis-fetch'  (0 */6 * * *)  crisis_fetch()  : pg_net GET of USGS 4.5_week + EONET open events,
--                                                                   request ids logged in world_event_fetches.
--   cron 'smoothsky-crisis-ingest' (15 */6 * * *) crisis_ingest() : reads net._http_response, normalises events,
--                                                                   dedups, picks airports, publishes missions.
-- Dedup: UNIQUE (source, external_id); USGS also by any overlap of properties.ids (alt_ids, GIN); same-kind events
--   within crisis_cluster_nm of an ACTIVE event are stored as SKIPPED/CLUSTER; at most crisis_max_new_per_run new
--   and crisis_max_active active events. Missions are only created in the run that INSERTS the event.
-- Economy (frozen at creation, never recalculated; later USGS revisions only touch world_events):
--   MEDEVAC  special_mission_payout('MEDEVAC', nm, kg) × crisis_reward_multiplier
--   RELIEF   (crisis_relief_base_fee + fare_per_nm × nm × cargo_pax_rate_ratio × kg/100 × crisis_relief_multiplier)
--            × crisis_reward_multiplier — mechanics of AOG Cargo (fees, deadline, 50 % late penalty)
--   Relay ≤ coop_cargo_kg_max : CR-32 formula × crisis_reward_multiplier
--   Relay bulk (> coop_cargo_kg_max): nm × eff_t × crisis_bulk_sc_per_t_nm × crisis_reward_multiplier,
--            eff_t uses freighter_degressive_threshold_kg / freighter_degressive_factor (CR-43)
-- Crisis missions are excluded from the open-target counters of refresh_special_missions and coop_sweep.
--
-- Rollback (manual):
--   SELECT cron.unschedule('smoothsky-crisis-fetch'); SELECT cron.unschedule('smoothsky-crisis-ingest');
--   UPDATE public.economy_config SET value = 'false' WHERE key = 'crisis_enabled';   -- or switch off only
--   (Missions already published stay valid until they expire; do not drop the columns while any is open.)

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.coop_cargo_contracts') IS NULL THEN RAISE EXCEPTION '0126 needs 0117 (CR-32) first'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='specialization_flight_facts' AND column_name='mission_kind')
    THEN RAISE EXCEPTION '0126 needs 0118 (CR-41b) first'; END IF;
END $$;

-- 0) Extensions (pg_net is already on PROD; pg_cron is available and gets enabled here) ------------------------------
DO $$ BEGIN
  IF to_regnamespace('net') IS NULL THEN CREATE EXTENSION IF NOT EXISTS pg_net; END IF;
  IF to_regnamespace('cron') IS NULL THEN CREATE EXTENSION IF NOT EXISTS pg_cron; END IF;
END $$;

-- 1) Configuration (editable in admin; changes apply to new missions only) ------------------------------------------
INSERT INTO public.economy_config(key, value, description) VALUES
  ('crisis_enabled',                 'true',  'CR-47: master switch for real-world crisis missions'),
  ('crisis_reward_multiplier',       '1.5',   'CR-47: payout multiplier for crisis missions (frozen at creation)'),
  ('crisis_max_new_per_run',         '3',     'CR-47: max new crisis events per ingest run'),
  ('crisis_max_active',              '6',     'CR-47: max ACTIVE crisis events at once'),
  ('crisis_event_max_age_days',      '7',     'CR-47: ignore feed events older than this'),
  ('crisis_active_days',             '7',     'CR-47: an event is ACTIVE (headline, clustering) for this many days'),
  ('crisis_cluster_nm',              '100',   'CR-47: same-kind events closer than this join the existing event'),
  ('crisis_eq_min_mag',              '5.5',   'CR-47: minimum USGS magnitude'),
  ('crisis_fire_min_acres',          '5000',  'CR-47: minimum EONET wildfire size (acres)'),
  ('crisis_fire_big_acres',          '100000','CR-47: wildfire size that adds a third RELIEF mission'),
  ('crisis_storm_min_kts',           '64',    'CR-47: minimum EONET storm wind (kts)'),
  ('crisis_strip_max_nm',            '60',    'CR-47: forward strip radius (runway >= 2500 ft)'),
  ('crisis_gateway_max_nm',          '150',   'CR-47: gateway radius (size >= 4, runway >= 7000 ft)'),
  ('crisis_hub_min_nm',              '800',   'CR-47: relay hub minimum distance'),
  ('crisis_hub_regional_max_nm',     '1800',  'CR-47: relay hub maximum distance for regional (T2) events'),
  ('crisis_hub_max_nm',              '3000',  'CR-47: relay hub maximum distance for humanitarian (T3) events'),
  ('crisis_mission_expiry_hours',    '72',    'CR-47: board lifetime of crisis MEDEVAC / RELIEF missions'),
  ('crisis_relief_base_fee',         '4000',  'CR-47: RELIEF base fee'),
  ('crisis_relief_multiplier',       '2.0',   'CR-47: RELIEF distance x weight multiplier'),
  ('crisis_heavy_rwy_ft',            '10000', 'CR-47: runway needed for the 40-90 t tranche destination and hub'),
  ('crisis_bulk_sc_per_t_nm',        '2.5',   'CR-47: relay rate for tranches above coop_cargo_kg_max (SC per effective t x NM)'),
  ('crisis_usgs_url',                '"https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson"', 'CR-47: USGS feed'),
  ('crisis_eonet_url',               '"https://eonet.gsfc.nasa.gov/api/v3/events?status=open&category=wildfires,volcanoes,severeStorms,floods&days=10&limit=200"', 'CR-47: NASA EONET feed')
ON CONFLICT (key) DO NOTHING;

-- 2) Categories ------------------------------------------------------------------------------------------------------
ALTER TABLE public.special_missions DROP CONSTRAINT IF EXISTS special_missions_category_check;
ALTER TABLE public.special_missions ADD CONSTRAINT special_missions_category_check
  CHECK (category IN ('MEDEVAC','AOG','CHARTER','RELIEF'));
ALTER TABLE public.coop_cargo_contracts DROP CONSTRAINT IF EXISTS coop_cargo_contracts_cargo_category_check;
ALTER TABLE public.coop_cargo_contracts ADD CONSTRAINT coop_cargo_contracts_cargo_category_check
  CHECK (cargo_category IN ('MINING_OFFSHORE','ELECTRONICS','AEROSPACE_AUTO','ECOMMERCE_LUXURY','HUMANITARIAN'));

-- 3) Tables ----------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.world_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('USGS','EONET')),
  external_id text NOT NULL,
  alt_ids text[] NOT NULL DEFAULT '{}',
  kind text NOT NULL CHECK (kind IN ('EARTHQUAKE','WILDFIRE','VOLCANO','STORM','FLOOD')),
  title text NOT NULL,
  magnitude numeric,
  magnitude_unit text,
  alert text,
  tsunami boolean NOT NULL DEFAULT false,
  lat double precision NOT NULL,
  lon double precision NOT NULL,
  event_at timestamptz NOT NULL,
  source_url text,
  tier smallint CHECK (tier BETWEEN 1 AND 3),
  strip_icao text REFERENCES public.airports(icao),
  strip_nm numeric,
  gateway_icao text REFERENCES public.airports(icao),
  gateway_nm numeric,
  headline text,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ENDED','SKIPPED','HIDDEN')),
  skip_reason text,
  cluster_of uuid REFERENCES public.world_events(id) ON DELETE SET NULL,
  missions_count smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS world_events_alt_ids_gin ON public.world_events USING gin (alt_ids);
CREATE INDEX IF NOT EXISTS world_events_active_idx ON public.world_events (created_at DESC, id DESC) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS public.world_event_fetches (
  id bigserial PRIMARY KEY,
  source text NOT NULL,
  url text NOT NULL,
  request_id bigint,
  requested_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  http_status integer,
  events_seen integer,
  error text
);
CREATE INDEX IF NOT EXISTS world_event_fetches_open_idx ON public.world_event_fetches (id) WHERE processed_at IS NULL;

ALTER TABLE public.world_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.world_event_fetches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.world_events, public.world_event_fetches FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.world_events, public.world_event_fetches TO service_role;
REVOKE ALL ON SEQUENCE public.world_event_fetches_id_seq FROM PUBLIC, anon, authenticated;

ALTER TABLE public.special_missions
  ADD COLUMN IF NOT EXISTS world_event_id uuid REFERENCES public.world_events(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS crisis_tag text;
ALTER TABLE public.special_missions
  ADD COLUMN IF NOT EXISTS is_crisis boolean GENERATED ALWAYS AS (world_event_id IS NOT NULL) STORED;
CREATE INDEX IF NOT EXISTS special_missions_world_event_idx ON public.special_missions (world_event_id) WHERE world_event_id IS NOT NULL;

ALTER TABLE public.coop_cargo_contracts
  ADD COLUMN IF NOT EXISTS world_event_id uuid REFERENCES public.world_events(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS crisis_tag text;
CREATE INDEX IF NOT EXISTS coop_contracts_world_event_idx ON public.coop_cargo_contracts (world_event_id) WHERE world_event_id IS NOT NULL;

-- 4) Helpers ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crisis_cfg_text(p_key text, p_default text) RETURNS text
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce((SELECT value #>> '{}' FROM economy_config WHERE key = p_key), p_default) $$;

-- Longitude difference that survives the date line (Tonga, Fiji, Aleutians).
CREATE OR REPLACE FUNCTION public.crisis_dlon(p_a double precision, p_b double precision) RETURNS double precision
LANGUAGE sql IMMUTABLE AS $$ SELECT abs(abs(((p_a - p_b)::numeric + 540) % 360) - 180)::double precision $$;

-- Nearest landable airport within p_max_nm (forward strip / gateway).
CREATE OR REPLACE FUNCTION public.crisis_nearest_airport(p_lat double precision, p_lon double precision, p_max_nm numeric,
  p_min_size int, p_min_rwy int)
RETURNS TABLE(icao text, nm numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT a.icao, round(airport_distance_nm(p_lat, p_lon, a.lat, a.lon)::numeric, 1)
    FROM airports a
   WHERE a.lat BETWEEN p_lat - p_max_nm / 60.0 AND p_lat + p_max_nm / 60.0
     AND (abs(p_lat) > 75 OR crisis_dlon(a.lon, p_lon) <= p_max_nm / (60.0 * greatest(cos(radians(p_lat)), 0.2)))
     AND coalesce(a.size, 0) >= p_min_size AND coalesce(a.longest_runway_ft, 0) >= p_min_rwy
     AND coalesce(a.airport_type, '') NOT IN ('closed','heliport')
     AND airport_distance_nm(p_lat, p_lon, a.lat, a.lon) <= p_max_nm
   ORDER BY airport_distance_nm(p_lat, p_lon, a.lat, a.lon), a.icao
   LIMIT 1 $$;

-- Random airport in a distance ring (supply base, hospital, relay hub).
CREATE OR REPLACE FUNCTION public.crisis_pick_airport(p_icao text, p_min_nm numeric, p_max_nm numeric,
  p_min_size int, p_max_size int, p_min_rwy int)
RETURNS TABLE(icao text, nm numeric)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  SELECT x.icao, round(airport_distance_nm(o.lat, o.lon, x.lat, x.lon)::numeric, 1)
    FROM airports o JOIN airports x ON x.icao <> o.icao
   WHERE o.icao = p_icao
     AND x.lat BETWEEN o.lat - p_max_nm / 60.0 AND o.lat + p_max_nm / 60.0
     AND coalesce(x.size, 0) BETWEEN p_min_size AND p_max_size AND coalesce(x.longest_runway_ft, 0) >= p_min_rwy
     AND coalesce(x.airport_type, '') NOT IN ('closed','heliport')
     AND airport_distance_nm(o.lat, o.lon, x.lat, x.lon) BETWEEN p_min_nm AND p_max_nm
   ORDER BY random()
   LIMIT 1 $$;

CREATE OR REPLACE FUNCTION public.crisis_tag(p_ev public.world_events, p_icao text) RETURNS text
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT CASE p_ev.kind
           WHEN 'EARTHQUAKE' THEN 'USGS M' || to_char(p_ev.magnitude, 'FM990.0')
           WHEN 'WILDFIRE'   THEN 'EONET Wildfire'
           WHEN 'VOLCANO'    THEN 'EONET Volcano'
           WHEN 'STORM'      THEN 'EONET Storm' || coalesce(' ' || round(p_ev.magnitude)::text || ' kt', '')
           ELSE 'EONET Flood' END
         || ' · ' || round(airport_distance_nm(p_ev.lat, p_ev.lon, a.lat, a.lon)::numeric)::text || ' NM from ' || a.icao
    FROM airports a WHERE a.icao = p_icao $$;

CREATE OR REPLACE FUNCTION public.crisis_relief_payout(p_nm numeric, p_kg numeric) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT round(coop_cfg('crisis_relief_base_fee', 4000)
    + coop_cfg('fare_per_nm', 0.18) * greatest(p_nm, 0)
      * coalesce((SELECT cargo_pax_rate_ratio FROM operating_rules WHERE singleton), 1)
      * greatest(p_kg, 0) / 100 * coop_cfg('crisis_relief_multiplier', 2.0)) $$;

CREATE OR REPLACE FUNCTION public.crisis_relay_reward(p_nm numeric, p_kg numeric) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT round(CASE
    WHEN p_kg <= coop_cfg('coop_cargo_kg_max', 1800)
      THEN p_nm * p_kg / 1000.0 * coop_cfg('coop_reward_sc_per_t_nm', 10) * coop_cfg('coop_relay_multiplier', 1.3)
    ELSE p_nm * (least(p_kg, coop_cfg('freighter_degressive_threshold_kg', 25000))
                 + coop_cfg('freighter_degressive_factor', 0.475) * greatest(0, p_kg - coop_cfg('freighter_degressive_threshold_kg', 25000))) / 1000.0
         * coop_cfg('crisis_bulk_sc_per_t_nm', 2.5) END
    * coop_cfg('crisis_reward_multiplier', 1.5), 0) $$;

-- 5) Mission builders (return 1 when a mission was published) ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crisis_add_medevac(p_ev public.world_events, p_origin text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE h record; kg int := 150 + floor(random() * 151)::int;
BEGIN
  SELECT * INTO h FROM crisis_pick_airport(p_origin, 80, 300, 4, 7, 4000);
  IF NOT FOUND THEN RETURN 0; END IF;
  INSERT INTO special_missions(category, origin_icao, destination_icao, distance_nm, cargo_kg, passengers, payout, deadline_hours,
                               expires_at, world_event_id, crisis_tag)
  VALUES ('MEDEVAC', p_origin, h.icao, h.nm, kg, 0,
          round(special_mission_payout('MEDEVAC', h.nm, kg) * coop_cfg('crisis_reward_multiplier', 1.5)),
          2 + floor(random() * 4) / 2,
          now() + make_interval(hours => coop_cfg('crisis_mission_expiry_hours', 72)::int), p_ev.id, crisis_tag(p_ev, p_origin));
  RETURN 1;
END $$;

CREATE OR REPLACE FUNCTION public.crisis_add_relief(p_ev public.world_events, p_dest text, p_kg_min int, p_kg_max int) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record; kg int := p_kg_min + floor(random() * (greatest(p_kg_max - p_kg_min, 0) + 1))::int;
BEGIN
  SELECT * INTO s FROM crisis_pick_airport(p_dest, 40, 250, 3, 7, 3000);
  IF NOT FOUND THEN RETURN 0; END IF;
  INSERT INTO special_missions(category, origin_icao, destination_icao, distance_nm, cargo_kg, passengers, payout, deadline_hours,
                               expires_at, world_event_id, crisis_tag)
  VALUES ('RELIEF', s.icao, p_dest, s.nm, kg, 0,
          round(crisis_relief_payout(s.nm, kg) * coop_cfg('crisis_reward_multiplier', 1.5)),
          round((3 + s.nm / 180) * 2) / 2,
          now() + make_interval(hours => coop_cfg('crisis_mission_expiry_hours', 72)::int), p_ev.id, crisis_tag(p_ev, p_dest));
  RETURN 1;
END $$;

CREATE OR REPLACE FUNCTION public.crisis_add_relay(p_ev public.world_events, p_dest text, p_kg_min int, p_kg_max int,
  p_hub_max_nm numeric, p_min_rwy int DEFAULT 0) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE hub record; kg int := p_kg_min + floor(random() * (greatest(p_kg_max - p_kg_min, 0) + 1))::int; reward numeric;
BEGIN
  IF p_dest IS NULL THEN RETURN 0; END IF;
  SELECT * INTO hub FROM crisis_pick_airport(p_dest, coop_cfg('crisis_hub_min_nm', 800), p_hub_max_nm, 6, 7, p_min_rwy);
  IF NOT FOUND THEN RETURN 0; END IF;
  reward := crisis_relay_reward(hub.nm, kg);
  INSERT INTO coop_cargo_contracts(origin_icao, final_dest_icao, current_icao, cargo_category, cargo_kg,
     total_distance_nm, total_reward, rate_per_nm, min_distance_to_dest_nm, world_event_id, crisis_tag)
  VALUES (hub.icao, p_dest, hub.icao, 'HUMANITARIAN', kg, hub.nm, reward, round(reward / hub.nm, 4), hub.nm,
          p_ev.id, crisis_tag(p_ev, p_dest));
  RETURN 1;
END $$;

-- Scale fits the event: fires → short C208-size RELIEF, quakes T1–T3, storms/floods regional.
-- Heavy tranche: only to an airport whose runway takes a wide-body freighter (crisis_heavy_rwy_ft, MD-11F/777F class);
-- otherwise a 767F-size tranche when the gateway has >= 8000 ft, otherwise one more medium (ATR 72F) tranche.
CREATE OR REPLACE FUNCTION public.crisis_generate_missions(p_ev public.world_events) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int := 0; local text := coalesce(p_ev.strip_icao, p_ev.gateway_icao); gw text := p_ev.gateway_icao; hg record; gw_rwy int;
  kg_small_max int := coop_cfg('coop_cargo_kg_max', 1800)::int; kg_small_min int := coop_cfg('coop_cargo_kg_min', 800)::int;
  regional numeric := coop_cfg('crisis_hub_regional_max_nm', 1800); far numeric := coop_cfg('crisis_hub_max_nm', 3000);
  heavy_rwy int := coop_cfg('crisis_heavy_rwy_ft', 10000)::int;
BEGIN
  IF p_ev.kind = 'WILDFIRE' THEN
    n := n + crisis_add_relief(p_ev, local, 700, 1300) + crisis_add_relief(p_ev, local, 700, 1300);
    IF p_ev.magnitude >= coop_cfg('crisis_fire_big_acres', 100000) THEN n := n + crisis_add_relief(p_ev, local, 700, 1300); END IF;
  ELSIF p_ev.kind = 'VOLCANO' THEN
    n := n + crisis_add_relief(p_ev, local, 1000, 2400) + crisis_add_medevac(p_ev, local);
  ELSIF p_ev.kind IN ('STORM','FLOOD') THEN
    n := n + crisis_add_relief(p_ev, local, 1000, 2400) + crisis_add_relief(p_ev, local, 1000, 2400)
           + crisis_add_relay(p_ev, gw, 3000, 9000, regional);
    IF p_ev.tier >= 3 THEN n := n + crisis_add_relay(p_ev, gw, 3000, 9000, regional); END IF;
  ELSE -- EARTHQUAKE
    n := n + crisis_add_medevac(p_ev, local) + crisis_add_medevac(p_ev, local) + crisis_add_relief(p_ev, local, 1000, 2400);
    IF p_ev.tier = 2 THEN
      n := n + crisis_add_relay(p_ev, gw, 3000, 9000, regional) + crisis_add_relay(p_ev, gw, 3000, 9000, regional);
    ELSIF p_ev.tier = 3 THEN
      n := n + crisis_add_relief(p_ev, local, 1000, 2400)
             + crisis_add_relay(p_ev, gw, kg_small_min, kg_small_max, far) + crisis_add_relay(p_ev, gw, kg_small_min, kg_small_max, far)
             + crisis_add_relay(p_ev, gw, 5000, 9000, far);
      SELECT * INTO hg FROM crisis_nearest_airport(p_ev.lat, p_ev.lon, coop_cfg('crisis_gateway_max_nm', 150), 4, heavy_rwy);
      SELECT longest_runway_ft INTO gw_rwy FROM airports WHERE icao = gw;
      IF hg.icao IS NOT NULL THEN
        n := n + crisis_add_relay(p_ev, hg.icao, 40000, 90000, far, heavy_rwy);
      ELSIF coalesce(gw_rwy, 0) >= 8000 THEN
        n := n + crisis_add_relay(p_ev, gw, 30000, 50000, far, 8000);
      ELSE
        n := n + crisis_add_relay(p_ev, gw, 5000, 9000, far);
      END IF;
    END IF;
  END IF;
  RETURN n;
END $$;

-- 6) Feed parsing (pure, set-returning; one normalised jsonb per candidate) --------------------------------------------
CREATE OR REPLACE FUNCTION public.crisis_parse_usgs(p_body jsonb) RETURNS SETOF jsonb
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT jsonb_build_object(
           'source', 'USGS', 'external_id', f->>'id',
           'alt_ids', to_jsonb(array_remove(string_to_array(trim(both ',' from coalesce(f->'properties'->>'ids', '')), ','), '')),
           'kind', 'EARTHQUAKE', 'title', left(coalesce(f->'properties'->>'title', f->'properties'->>'place', f->>'id'), 200),
           'magnitude', coop_jnum(f->'properties'->'mag'), 'magnitude_unit', f->'properties'->>'magType',
           'alert', f->'properties'->>'alert', 'tsunami', coalesce(coop_jnum(f->'properties'->'tsunami'), 0) = 1,
           'lat', coop_jnum(f->'geometry'->'coordinates'->1), 'lon', coop_jnum(f->'geometry'->'coordinates'->0),
           'event_at', to_timestamp(coop_jnum(f->'properties'->'time') / 1000),
           'source_url', f->'properties'->>'url',
           'prio', 1000 + coop_jnum(f->'properties'->'mag') * 10)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_body->'features') = 'array' THEN p_body->'features' ELSE '[]'::jsonb END) f
   WHERE coalesce(f->'properties'->>'type', 'earthquake') = 'earthquake'
     AND coalesce(f->'properties'->>'status', '') <> 'deleted'
     AND f->>'id' IS NOT NULL
     AND coop_jnum(f->'properties'->'mag') >= coop_cfg('crisis_eq_min_mag', 5.5)
     AND coop_jnum(f->'properties'->'time') IS NOT NULL
     AND to_timestamp(coop_jnum(f->'properties'->'time') / 1000) >= now() - make_interval(days => coop_cfg('crisis_event_max_age_days', 7)::int)
     AND coop_jnum(f->'geometry'->'coordinates'->1) BETWEEN -90 AND 90
     AND coop_jnum(f->'geometry'->'coordinates'->0) BETWEEN -180 AND 180 $$;

CREATE OR REPLACE FUNCTION public.crisis_parse_eonet(p_body jsonb) RETURNS SETOF jsonb
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH ev AS (
    SELECT e, CASE e->'categories'->0->>'id' WHEN 'wildfires' THEN 'WILDFIRE' WHEN 'volcanoes' THEN 'VOLCANO'
                WHEN 'severeStorms' THEN 'STORM' WHEN 'floods' THEN 'FLOOD' END AS kind,
           (SELECT g FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e->'geometry') = 'array' THEN e->'geometry' ELSE '[]'::jsonb END)
                     WITH ORDINALITY t(g, n) ORDER BY n DESC LIMIT 1) AS g
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_body->'events') = 'array' THEN p_body->'events' ELSE '[]'::jsonb END) e
     WHERE e->>'id' IS NOT NULL AND (e->'closed' IS NULL OR jsonb_typeof(e->'closed') = 'null')
  ), pt AS (
    SELECT ev.*, CASE WHEN g->>'type' = 'Point' THEN coop_jnum(g->'coordinates'->1)
                      WHEN g->>'type' = 'Polygon' THEN (SELECT avg(coop_jnum(c->1)) FROM jsonb_array_elements(g->'coordinates'->0) c) END AS lat,
                 CASE WHEN g->>'type' = 'Point' THEN coop_jnum(g->'coordinates'->0)
                      WHEN g->>'type' = 'Polygon' THEN (SELECT avg(coop_jnum(c->0)) FROM jsonb_array_elements(g->'coordinates'->0) c) END AS lon,
                 coop_jnum(g->'magnitudeValue') AS mag, g->>'magnitudeUnit' AS unit,
                 CASE WHEN g->>'date' ~ '^\d{4}-\d{2}-\d{2}' THEN (g->>'date')::timestamptz END AS at
      FROM ev WHERE kind IS NOT NULL AND g IS NOT NULL
  )
  SELECT jsonb_build_object(
           'source', 'EONET', 'external_id', e->>'id', 'alt_ids', '[]'::jsonb, 'kind', kind,
           'title', left(coalesce(e->>'title', e->>'id'), 200), 'magnitude', mag, 'magnitude_unit', unit,
           'alert', NULL, 'tsunami', false, 'lat', lat, 'lon', lon, 'event_at', at,
           'source_url', coalesce(e->'sources'->0->>'url', e->>'link'),
           'prio', CASE kind WHEN 'STORM' THEN 900 WHEN 'VOLCANO' THEN 800 WHEN 'FLOOD' THEN 700
                             ELSE 100 + least(coalesce(mag, 0) / 10000, 500) END)
    FROM pt
   WHERE lat BETWEEN -90 AND 90 AND lon BETWEEN -180 AND 180
     AND at >= now() - make_interval(days => coop_cfg('crisis_event_max_age_days', 7)::int)
     AND (kind <> 'WILDFIRE' OR (coalesce(e->>'title', '') !~* '(^|[^a-z])(rx|prescribed)([^a-z]|$)'
                                 AND coalesce(unit, '') ILIKE 'acres%' AND mag >= coop_cfg('crisis_fire_min_acres', 5000)))
     AND (kind <> 'STORM' OR (coalesce(unit, '') ILIKE 'kts%' AND mag >= coop_cfg('crisis_storm_min_kts', 64))) $$;

-- 7) One candidate → UPDATED | NEW | CLUSTER | CAP | NO_AIRPORT | NO_ROUTE --------------------------------------------
CREATE OR REPLACE FUNCTION public.crisis_process_event(c jsonb, p_allow_new boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ev world_events%ROWTYPE; ids text[]; cl uuid; s record; g record; v_tier smallint; n int;
  v_lat double precision := (c->>'lat')::double precision; v_lon double precision := (c->>'lon')::double precision;
  v_mag numeric := coop_jnum(c->'magnitude'); v_kind text := c->>'kind';
  active_window interval := make_interval(days => coop_cfg('crisis_active_days', 7)::int);
BEGIN
  ids := ARRAY(SELECT jsonb_array_elements_text(coalesce(c->'alt_ids', '[]'::jsonb)));
  ids := array(SELECT DISTINCT x FROM unnest(ids || (c->>'external_id')) x WHERE x <> '');
  IF c->>'source' = 'USGS' THEN
    SELECT * INTO ev FROM world_events w
     WHERE w.source = 'USGS' AND (w.external_id = c->>'external_id' OR w.alt_ids && ids)
     ORDER BY w.created_at LIMIT 1 FOR UPDATE;
  ELSE
    SELECT * INTO ev FROM world_events w WHERE w.source = c->>'source' AND w.external_id = c->>'external_id' FOR UPDATE;
  END IF;
  IF FOUND THEN
    -- Revisions (magnitude, position, id merges) touch the event only, never the frozen missions.
    UPDATE world_events SET title = c->>'title', magnitude = coalesce(v_mag, magnitude), magnitude_unit = coalesce(c->>'magnitude_unit', magnitude_unit),
           alert = coalesce(c->>'alert', alert), tsunami = tsunami OR coalesce((c->>'tsunami')::boolean, false),
           alt_ids = array(SELECT DISTINCT x FROM unnest(alt_ids || ids) x), updated_at = now()
     WHERE id = ev.id;
    RETURN 'UPDATED';
  END IF;

  SELECT w.id INTO cl FROM world_events w
   WHERE w.kind = v_kind AND w.status = 'ACTIVE' AND w.created_at > now() - active_window
     AND airport_distance_nm(w.lat, w.lon, v_lat, v_lon) <= coop_cfg('crisis_cluster_nm', 100)
   ORDER BY w.created_at LIMIT 1;
  IF FOUND THEN
    INSERT INTO world_events(source, external_id, alt_ids, kind, title, magnitude, magnitude_unit, alert, tsunami, lat, lon,
                             event_at, source_url, status, skip_reason, cluster_of)
    VALUES (c->>'source', c->>'external_id', ids, v_kind, c->>'title', v_mag, c->>'magnitude_unit', c->>'alert',
            coalesce((c->>'tsunami')::boolean, false), v_lat, v_lon, (c->>'event_at')::timestamptz, c->>'source_url', 'SKIPPED', 'CLUSTER', cl)
    ON CONFLICT (source, external_id) DO NOTHING;
    RETURN 'CLUSTER';
  END IF;

  IF NOT p_allow_new OR (SELECT count(*) FROM world_events WHERE status = 'ACTIVE') >= coop_cfg('crisis_max_active', 6) THEN
    RETURN 'CAP';  -- not stored: reconsidered next run while it is fresh
  END IF;

  SELECT * INTO s FROM crisis_nearest_airport(v_lat, v_lon, coop_cfg('crisis_strip_max_nm', 60), 0, 2500);
  SELECT * INTO g FROM crisis_nearest_airport(v_lat, v_lon, coop_cfg('crisis_gateway_max_nm', 150), 4, 7000);
  IF s.icao IS NULL AND g.icao IS NULL THEN
    RETURN 'NO_AIRPORT';  -- not stored: a storm may still reach land
  END IF;

  v_tier := CASE
    WHEN v_kind = 'EARTHQUAKE' AND (v_mag >= 7 OR c->>'alert' IN ('orange','red') OR (coalesce((c->>'tsunami')::boolean, false) AND v_mag >= 6.5)) THEN 3
    WHEN v_kind = 'EARTHQUAKE' AND (v_mag >= 6.5 OR c->>'alert' = 'yellow') THEN 2
    WHEN v_kind = 'STORM' AND v_mag >= 100 THEN 3
    WHEN v_kind IN ('STORM','FLOOD') THEN 2
    ELSE 1 END;

  INSERT INTO world_events(source, external_id, alt_ids, kind, title, magnitude, magnitude_unit, alert, tsunami, lat, lon, event_at,
                           source_url, tier, strip_icao, strip_nm, gateway_icao, gateway_nm, status)
  VALUES (c->>'source', c->>'external_id', ids, v_kind, c->>'title', v_mag, c->>'magnitude_unit', c->>'alert',
          coalesce((c->>'tsunami')::boolean, false), v_lat, v_lon, (c->>'event_at')::timestamptz, c->>'source_url', v_tier,
          coalesce(s.icao, g.icao), coalesce(s.nm, g.nm), g.icao, g.nm, 'ACTIVE')
  ON CONFLICT (source, external_id) DO NOTHING
  RETURNING * INTO ev;
  IF ev.id IS NULL THEN RETURN 'UPDATED'; END IF;

  UPDATE world_events SET headline = crisis_tag(ev, ev.strip_icao) WHERE id = ev.id RETURNING * INTO ev;
  n := crisis_generate_missions(ev);
  UPDATE world_events SET missions_count = n,
         status = CASE WHEN n = 0 THEN 'SKIPPED' ELSE status END,
         skip_reason = CASE WHEN n = 0 THEN 'NO_ROUTE' END
   WHERE id = ev.id;
  RETURN CASE WHEN n > 0 THEN 'NEW' ELSE 'NO_ROUTE' END;
END $$;

-- 8) Scheduler entry points ----------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.crisis_fetch() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u text; src text; n int := 0;
BEGIN
  IF coop_cfg('crisis_enabled', 0) = 0 THEN RETURN 0; END IF;
  FOR src, u IN SELECT 'USGS', crisis_cfg_text('crisis_usgs_url', NULL) UNION ALL SELECT 'EONET', crisis_cfg_text('crisis_eonet_url', NULL) LOOP
    CONTINUE WHEN u IS NULL OR u !~ '^https://';
    INSERT INTO world_event_fetches(source, url, request_id)
    VALUES (src, u, net.http_get(url := u, headers := jsonb_build_object('User-Agent', 'SmoothSky-CrisisFeed/1.0', 'Accept', 'application/json'),
                                  timeout_milliseconds := 20000));
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.crisis_ingest() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r world_event_fetches%ROWTYPE; resp record; body jsonb; cands jsonb := '[]'::jsonb; part jsonb; c jsonb; res text;
  made int := 0; cap int := coop_cfg('crisis_max_new_per_run', 3)::int; stats jsonb := '{}'::jsonb; ended int;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('smoothsky.crisis_ingest')) THEN RETURN jsonb_build_object('skipped', 'locked'); END IF;
  FOR r IN SELECT * FROM world_event_fetches WHERE processed_at IS NULL ORDER BY id FOR UPDATE SKIP LOCKED LOOP
    SELECT x.status_code, x.timed_out, x.content, x.error_msg INTO resp FROM net._http_response x WHERE x.id = r.request_id;
    IF NOT FOUND THEN
      IF r.requested_at < now() - interval '2 hours' THEN
        UPDATE world_event_fetches SET processed_at = now(), error = 'NO_RESPONSE' WHERE id = r.id;
      END IF;
      CONTINUE;
    END IF;
    IF coalesce(resp.timed_out, false) OR resp.status_code IS DISTINCT FROM 200 THEN
      UPDATE world_event_fetches SET processed_at = now(), http_status = resp.status_code,
             error = left(coalesce(resp.error_msg, CASE WHEN resp.timed_out THEN 'TIMEOUT' ELSE 'HTTP' END), 200) WHERE id = r.id;
      CONTINUE;
    END IF;
    BEGIN
      body := resp.content::jsonb;
      SELECT coalesce(jsonb_agg(x), '[]'::jsonb) INTO part
        FROM (SELECT crisis_parse_usgs(body) AS x WHERE r.source = 'USGS'
              UNION ALL SELECT crisis_parse_eonet(body) WHERE r.source = 'EONET') q;
    EXCEPTION WHEN others THEN
      UPDATE world_event_fetches SET processed_at = now(), http_status = 200, error = left('PARSE: ' || SQLERRM, 200) WHERE id = r.id;
      CONTINUE;
    END;
    cands := cands || part;
    UPDATE world_event_fetches SET processed_at = now(), http_status = 200, events_seen = jsonb_array_length(part) WHERE id = r.id;
  END LOOP;

  FOR c IN SELECT x FROM jsonb_array_elements(cands) x ORDER BY coop_jnum(x->'prio') DESC NULLS LAST, x->>'external_id' LOOP
    res := crisis_process_event(c, made < cap);
    IF res = 'NEW' THEN made := made + 1; END IF;
    stats := jsonb_set(stats, ARRAY[res], to_jsonb(coalesce((stats->>res)::int, 0) + 1));
  END LOOP;

  UPDATE world_events SET status = 'ENDED', updated_at = now()
   WHERE status = 'ACTIVE' AND created_at < now() - make_interval(days => coop_cfg('crisis_active_days', 7)::int);
  GET DIAGNOSTICS ended = ROW_COUNT;
  DELETE FROM world_event_fetches WHERE requested_at < now() - interval '30 days';
  RETURN jsonb_build_object('candidates', jsonb_array_length(cands), 'results', stats, 'ended', ended);
END $$;

-- 9) Player / admin read + admin hide --------------------------------------------------------------------------------------
-- Dashboard strip: at most 3 tiny rows, read once and cached on the client (staleTime 30 min, no polling).
CREATE OR REPLACE FUNCTION public.get_crisis_headlines()
RETURNS TABLE(id uuid, kind text, title text, headline text, tier smallint, created_at timestamptz, open_missions integer, open_relay integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT w.id, w.kind, w.title, w.headline, w.tier, w.created_at,
         (SELECT count(*)::int FROM special_missions m WHERE m.world_event_id = w.id AND m.status = 'OPEN' AND m.expires_at > now()),
         (SELECT count(*)::int FROM coop_cargo_contracts k WHERE k.world_event_id = w.id AND k.status IN ('AVAILABLE','RESERVED','IN_FLIGHT'))
    FROM world_events w
   WHERE w.status = 'ACTIVE' AND auth.uid() IS NOT NULL
   ORDER BY w.created_at DESC, w.id DESC
   LIMIT 3 $$;

-- Admin: hide an event (sensitivity) — open missions without any player commitment are withdrawn, nothing else changes.
CREATE OR REPLACE FUNCTION public.crisis_hide_event(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE sm int; rk int;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  UPDATE world_events SET status = 'HIDDEN', updated_at = now() WHERE id = p_id AND status <> 'HIDDEN';
  UPDATE special_missions SET status = 'EXPIRED' WHERE world_event_id = p_id AND status = 'OPEN';
  GET DIAGNOSTICS sm = ROW_COUNT;
  UPDATE coop_cargo_contracts k SET status = 'EXPIRED', closed_at = now()
   WHERE k.world_event_id = p_id AND k.status = 'AVAILABLE' AND k.legs_count = 0
     AND NOT EXISTS (SELECT 1 FROM coop_cargo_legs l WHERE l.contract_id = k.id);
  GET DIAGNOSTICS rk = ROW_COUNT;
  RETURN jsonb_build_object('special_missions', sm, 'relay_contracts', rk);
END $$;

-- 10) Anchor patches on live functions --------------------------------------------------------------------------------------
-- One DO block; anchors carry no statement-like text with ';' (chr(59) instead) and no nested dollar quotes, so no
-- client-side splitter can cut them. Each patch names itself in the error if it fails.
DO $cr47$
DECLARE
  p record; d text; pos int;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    -- 10a) Crisis missions never count towards the regular open targets.
    (1, 'public.refresh_special_missions()', '/*CR47:count*/',
        'FROM special_missions WHERE status=''OPEN''' || chr(59),
        'FROM special_missions WHERE status=''OPEN'' AND world_event_id IS NULL /*CR47:count*/' || chr(59)),
    (2, 'public.coop_sweep(integer)', '/*CR47:count*/',
        'FROM coop_cargo_contracts WHERE status IN (''AVAILABLE'',''RESERVED'',''IN_FLIGHT'')' || chr(59),
        'FROM coop_cargo_contracts WHERE status IN (''AVAILABLE'',''RESERVED'',''IN_FLIGHT'') AND world_event_id IS NULL /*CR47:count*/' || chr(59)),
    -- 10b) Contract Hunter (CR-41b): RELIEF is its own kind (5th tile); settled flights before 0126 have no RELIEF.
    (3, 'public.refresh_specialization_leagues(boolean)', '/*CR47:kind*/',
        'WHEN ''MEDEVAC'' THEN ''MEDEVAC'' WHEN ''AOG'' THEN ''AOG''',
        'WHEN ''MEDEVAC'' THEN ''MEDEVAC'' WHEN ''AOG'' THEN ''AOG'' WHEN ''RELIEF'' THEN ''RELIEF'' /*CR47:kind*/'),
    (4, 'public.refresh_specialization_leagues(boolean)', '/*CR47:payout*/',
        'IN (''MEDEVAC'',''AOG'',''CHARTER'')',
        'IN (''MEDEVAC'',''AOG'',''CHARTER'',''RELIEF'') /*CR47:payout*/'),
    (5, 'public.refresh_specialization_leagues(boolean)', '/*CR47:sort*/',
        'WHEN ''VIP'' THEN 3 ELSE 4 END',
        'WHEN ''VIP'' THEN 3 WHEN ''GROUP'' THEN 4 ELSE 5 END /*CR47:sort*/')
  ) AS v(n, fn, marker, old_text, new_text) ORDER BY n
  LOOP
    d := pg_get_functiondef(p.fn::regprocedure);
    CONTINUE WHEN position(p.marker IN d) > 0;
    pos := position(p.old_text IN d);
    IF pos = 0 THEN RAISE EXCEPTION 'CR-47 patch %: anchor % missing in %', p.n, p.marker, p.fn; END IF;
    IF position(p.old_text IN substr(d, pos + 1)) > 0 THEN RAISE EXCEPTION 'CR-47 patch %: anchor % not unique in %', p.n, p.marker, p.fn; END IF;
    BEGIN
      EXECUTE replace(d, p.old_text, p.new_text);
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'CR-47 patch % (%) failed: % [%]', p.n, p.fn, SQLERRM, SQLSTATE;
    END;
  END LOOP;
END $cr47$;

-- 10c) Relay board carries crisis_tag (new OUT column → DROP + CREATE from the live text).
DO $$
DECLARE d text := pg_get_functiondef('public.get_coop_board(timestamptz,uuid,int)'::regprocedure); n text;
BEGIN
  IF position('crisis_tag' IN d) > 0 THEN RETURN; END IF;
  IF position('my_progress_nm numeric, board_at timestamp with time zone)' IN d) = 0
     OR d !~ 'k\.board_at\s+FROM coop_cargo_contracts k' THEN
    RAISE EXCEPTION 'CR-47: get_coop_board anchors missing';
  END IF;
  n := replace(d, 'my_progress_nm numeric, board_at timestamp with time zone)',
                  'my_progress_nm numeric, board_at timestamp with time zone, crisis_tag text)');
  n := regexp_replace(n, 'k\.board_at(\s+)FROM coop_cargo_contracts k', 'k.board_at, k.crisis_tag /*CR47:board*/\1FROM coop_cargo_contracts k');
  DROP FUNCTION public.get_coop_board(timestamptz,uuid,int);
  EXECUTE n;
END $$;

-- 11) Grants --------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.crisis_cfg_text(text,text), public.crisis_dlon(double precision,double precision),
  public.crisis_nearest_airport(double precision,double precision,numeric,int,int),
  public.crisis_pick_airport(text,numeric,numeric,int,int,int), public.crisis_tag(public.world_events,text),
  public.crisis_relief_payout(numeric,numeric), public.crisis_relay_reward(numeric,numeric),
  public.crisis_add_medevac(public.world_events,text), public.crisis_add_relief(public.world_events,text,int,int),
  public.crisis_add_relay(public.world_events,text,int,int,numeric,int), public.crisis_generate_missions(public.world_events),
  public.crisis_parse_usgs(jsonb), public.crisis_parse_eonet(jsonb), public.crisis_process_event(jsonb,boolean),
  public.crisis_fetch(), public.crisis_ingest(), public.get_crisis_headlines(), public.crisis_hide_event(uuid),
  public.get_coop_board(timestamptz,uuid,int)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_crisis_headlines(), public.crisis_hide_event(uuid), public.get_coop_board(timestamptz,uuid,int)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.crisis_fetch(), public.crisis_ingest(), public.crisis_process_event(jsonb,boolean)
  TO service_role;

-- 12) Schedule (cron.schedule with an existing name updates the job, so a re-run does not duplicate it) ----------------------
SELECT cron.schedule('smoothsky-crisis-fetch',  '0 */6 * * *',  'SELECT public.crisis_fetch()');
SELECT cron.schedule('smoothsky-crisis-ingest', '15 */6 * * *', 'SELECT public.crisis_ingest()');

COMMIT;

-- First run without waiting for the cron (SQL Editor):
--   SELECT public.crisis_fetch();      -- queues 2 HTTP requests (sent after commit)
--   -- wait ~1 minute
--   SELECT public.crisis_ingest();     -- {"candidates":…, "results":{"NEW":…,"CLUSTER":…,"UPDATED":…}, "ended":…}
-- Post-check (read-only):
--   SELECT id, source, http_status, events_seen, error FROM public.world_event_fetches ORDER BY id DESC LIMIT 4;
--   SELECT kind, tier, status, skip_reason, headline, missions_count FROM public.world_events ORDER BY created_at DESC LIMIT 10;
--   SELECT jobname, schedule FROM cron.job WHERE jobname LIKE 'smoothsky-crisis%';
--   SELECT p.oid::regprocedure FROM pg_proc p WHERE p.prosrc LIKE '%/*CR47:%' ORDER BY 1;   -- 4 patched functions
