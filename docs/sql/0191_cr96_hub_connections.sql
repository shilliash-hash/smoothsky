-- 0191 · CR-96 Hub Connections + hub development bonus + Special Ops bulk rate
-- Ręczna, powtarzalna migracja (DEV → PROD), jedna transakcja. NAJPIERW ta migracja, POTEM frontend.
-- Wymaga: 0155 (CR-65), 0117 (CR-32), 0126 (CR-47), 0151 (CR-62), 0146 (CR-60), pg_cron.
--
-- Zakres:
--   1) HUB BONUS: +1 % przychodu lotu za każdy poziom lotniska ponad L1 (L2 +1 % … L5 +4 %), gdy lot zaczyna się lub kończy
--      na własnym otwartym FBO, a linia ma tam >= 3 zaliczone loty w 30 dniach. Raz na lot (lepszy z dwóch końców).
--   2) HUB CONNECTION: raz na dobę UTC każdy żywy hub L2+ publikuje trasę do huba w innym kraju. 12 h pierwszeństwa dla linii,
--      które w ostatnich 30 dniach rozwijały hub, potem kto pierwszy, ten lepszy. Gracz przypisuje samolot stojący w hubie i leci
--      ZWYKŁYMI lotami (PAX i/lub cargo, wycena jak zawsze), wprost lub z maks. 2 międzylądowaniami. Premia 25 / 30 / 35 / 40 %
--      przychodu (L2–L5) wpływa dopiero po dolocie do celu. Zastępuje HUB BONUS na tych lotach (bez sumowania).
--   3) SPECIAL OPS: ładunki ponad coop_cargo_kg_max (1 800 kg) liczone stawką bulk z krzywą CR-43 zamiast 13 SC/t/NM.
--      Tylko NOWE operacje.
-- Zasady bezpieczeństwa:
--   * % i warunki zamrożone w flights.estimate.hub_dev przy dispatchu. Wycena, settlement i opłaty bez zmian: premia to osobny
--     wpis HUB_DEV_BONUS w company_ledger, liczony z rozliczonego przychodu (bez napiwków).
--   * tylko ACARS, bez ferry, misji, Relay / Special Ops i lotów krótszych niż airport_dev_min_nm.
--   * objazd nie podnosi premii: liczy się przychód × min(1, zbliżenie do celu / przeleciany dystans).
--   * jedno Hub Connection na gracza na dobę UTC (konto, nie firma) i jedno aktywne naraz.
--   * CLAWBACK (CR-60) cofa też premię danego lotu.
-- Nie zmienia: istniejących lotów, zamrożonych wycen, rozliczeń, otwartych Special Ops, poziomów i pasków, Relay, misji.
-- WYŁĄCZNIKI: hub_dev_bonus_enabled, hub_conn_enabled (economy_config / Admin → Rules → Airport development).
-- ROLLBACK (najpierw frontend): oba wyłączniki na false; SELECT cron.unschedule('smoothsky-hub-connections');
--   Special Ops: UPDATE economy_config SET value='13' WHERE key='special_ops_bulk_sc_per_t_nm' (zbliżone do dawnej stawki).
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.airport_dev_spawn_op(text)') IS NULL THEN RAISE EXCEPTION '0191 needs 0155 (CR-65) first'; END IF;
  IF to_regprocedure('public.mission_runway_ok(text,text,boolean)') IS NULL THEN RAISE EXCEPTION '0191 needs 0151 (CR-62) first'; END IF;
  IF to_regprocedure('public.coop_gc_nm(text,text)') IS NULL THEN RAISE EXCEPTION '0191 needs 0117 (CR-32) first'; END IF;
  IF to_regprocedure('public.act_as(uuid)') IS NULL THEN RAISE EXCEPTION '0191 needs act_as(uuid)'; END IF;
END $$;

-- 1) Konfiguracja ---------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('hub_dev_bonus_enabled',       'true', 'CR-96: hub development bonus (% of flight revenue at your own FBO on a developed airport). Needs airport_dev_enabled.'),
 ('hub_dev_bonus_pct_per_level', '0.01', 'CR-96: bonus per airport level above L1 (0.01 = L2 +1 %, L5 +4 %). Frozen at dispatch.'),
 ('hub_dev_active_flights',      '3',    'CR-96: counted flights at the hub in the active window needed for the bonus.'),
 ('hub_dev_active_days',         '30',   'CR-96: active window (days) for the bonus and for the Hub Connection priority.'),
 ('hub_conn_enabled',            'true', 'CR-96: daily Hub Connections. Needs airport_dev_enabled.'),
 ('hub_conn_min_level',          '2',    'CR-96: lowest airport level that publishes a Hub Connection.'),
 ('hub_conn_base_pct',           '0.25', 'CR-96: Hub Connection premium at L2, share of the settled flight revenue.'),
 ('hub_conn_step_pct',           '0.05', 'CR-96: extra premium per level above L2.'),
 ('hub_conn_max_per_day',        '40',   'CR-96: new Hub Connections per UTC day, world-wide.'),
 ('hub_conn_priority_hours',     '12',   'CR-96: hours in which only airlines that recently developed the hub may claim.'),
 ('hub_conn_reserve_hours',      '12',   'CR-96: a claim without a first flight goes back to the board after this many hours.'),
 ('hub_conn_deadline_hours',     '48',   'CR-96: hours from the claim to the arrival at the destination.'),
 ('hub_conn_late_factor',        '0.5',  'CR-96: share of the premium paid when the arrival is late (up to 24 h, then nothing).'),
 ('hub_conn_max_sectors',        '3',    'CR-96: most flights per connection (3 = two stopovers).'),
 ('hub_conn_min_hours',          '2',    'CR-96: shortest connection in cruise hours of the reference aircraft.'),
 ('hub_conn_max_hours',          '6',    'CR-96: longest connection in cruise hours of the reference aircraft.'),
 ('special_ops_bulk_sc_per_t_nm','2.5',  'CR-96: Special Ops base rate for shipments above coop_cargo_kg_max (SC per tonne per NM, CR-43 curve above 25 t).')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.hub_dev_config_ok(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN k NOT LIKE 'hub\_dev\_%' AND k NOT LIKE 'hub\_conn\_%' AND k <> 'special_ops_bulk_sc_per_t_nm' THEN true
    WHEN k IN ('hub_dev_bonus_enabled','hub_conn_enabled') THEN jsonb_typeof(v) = 'boolean'
    WHEN v IS NULL OR jsonb_typeof(v) <> 'number' THEN false
    ELSE CASE k
      WHEN 'hub_dev_bonus_pct_per_level' THEN (v #>> '{}')::numeric BETWEEN 0 AND 0.05
      WHEN 'hub_dev_active_flights'      THEN (v #>> '{}')::numeric BETWEEN 1 AND 50
      WHEN 'hub_dev_active_days'         THEN (v #>> '{}')::numeric BETWEEN 1 AND 90
      WHEN 'hub_conn_min_level'          THEN (v #>> '{}')::numeric BETWEEN 2 AND 10
      WHEN 'hub_conn_base_pct'           THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'hub_conn_step_pct'           THEN (v #>> '{}')::numeric BETWEEN 0 AND 0.25
      WHEN 'hub_conn_max_per_day'        THEN (v #>> '{}')::numeric BETWEEN 0 AND 60
      WHEN 'hub_conn_priority_hours'     THEN (v #>> '{}')::numeric BETWEEN 0 AND 24
      WHEN 'hub_conn_reserve_hours'      THEN (v #>> '{}')::numeric BETWEEN 1 AND 48
      WHEN 'hub_conn_deadline_hours'     THEN (v #>> '{}')::numeric BETWEEN 6 AND 168
      WHEN 'hub_conn_late_factor'        THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'hub_conn_max_sectors'        THEN (v #>> '{}')::numeric BETWEEN 1 AND 5
      WHEN 'hub_conn_min_hours'          THEN (v #>> '{}')::numeric BETWEEN 0.5 AND 12
      WHEN 'hub_conn_max_hours'          THEN (v #>> '{}')::numeric BETWEEN 1 AND 16
      WHEN 'special_ops_bulk_sc_per_t_nm' THEN (v #>> '{}')::numeric BETWEEN 0 AND 20
      ELSE false END
  END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hub_dev_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT hub_dev_config_bounds CHECK (public.hub_dev_config_ok(key, value));
  END IF;
END $$;

-- 2) Typ wpisu HUB_DEV_BONUS (z ŻYWEGO constraintu, wzór 0179) ------------------------------------------------------------------
DO $$
DECLARE d text; types text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'company_ledger_entry_type_check' AND conrelid = 'public.company_ledger'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'CR-96: company_ledger_entry_type_check missing'; END IF;
  IF position('HUB_DEV_BONUS' IN d) > 0 THEN RETURN; END IF;
  SELECT array_agg(DISTINCT t) INTO types FROM (
    SELECT m[1] AS t FROM regexp_matches(d, '''([A-Z0-9_]+)''', 'g') m
    UNION
    SELECT trim(x) AS t FROM regexp_matches(d, '\{([A-Z0-9_,]+)\}', 'g') b, regexp_split_to_table(b[1], ',') x
  ) s WHERE t <> '';
  IF coalesce(array_length(types, 1), 0) < 5 THEN RAISE EXCEPTION 'CR-96: could not parse the live ledger constraint: %', d; END IF;
  types := types || ARRAY['HUB_DEV_BONUS'];
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))', types);
END $$;

-- 3) Tabele (tylko serwer: RLS bez polityk) -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hub_connections (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day              date NOT NULL,
  hub_icao         text NOT NULL REFERENCES public.airports(icao),
  dest_icao        text NOT NULL REFERENCES public.airports(icao),
  hub_level        smallint NOT NULL,
  pct              numeric NOT NULL CHECK (pct >= 0),          -- premia zamrożona przy publikacji
  distance_nm      numeric NOT NULL CHECK (distance_nm > 0),
  status           text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLAIMED','COMPLETED','FAILED','EXPIRED')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  open_to_all_at   timestamptz NOT NULL,
  expires_at       timestamptz NOT NULL,
  claimed_by       uuid,
  company_id       uuid,
  aircraft_id      uuid,
  claimed_at       timestamptz,
  deadline_at      timestamptz,
  current_icao     text NOT NULL,
  remaining_nm     numeric NOT NULL,
  sectors          smallint NOT NULL DEFAULT 0,
  active_flight_id uuid,
  paid_sc          numeric,
  late             boolean NOT NULL DEFAULT false,
  completed_at     timestamptz,
  CONSTRAINT hub_connections_one_per_day UNIQUE (hub_icao, day),
  CHECK (hub_icao <> dest_icao)
);
CREATE INDEX IF NOT EXISTS hub_connections_open_idx ON public.hub_connections (expires_at) WHERE status = 'OPEN';
CREATE UNIQUE INDEX IF NOT EXISTS hub_connections_one_active ON public.hub_connections (claimed_by) WHERE status = 'CLAIMED';
CREATE INDEX IF NOT EXISTS hub_connections_user_idx ON public.hub_connections (claimed_by, claimed_at DESC) WHERE claimed_by IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.hub_dev_bonuses (
  flight_id     uuid PRIMARY KEY REFERENCES public.flights(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('HUB','CONNECTION')),
  company_id    uuid NOT NULL,
  connection_id uuid REFERENCES public.hub_connections(id) ON DELETE SET NULL,
  icao          text NOT NULL,
  level         smallint NOT NULL,
  pct           numeric NOT NULL,
  base_sc       numeric NOT NULL,                              -- przychód zaliczony do premii
  amount        numeric NOT NULL,
  status        text NOT NULL CHECK (status IN ('PENDING','PAID','FORFEIT','VOID')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hub_dev_bonuses_conn_idx ON public.hub_dev_bonuses (connection_id) WHERE connection_id IS NOT NULL;

ALTER TABLE public.hub_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hub_dev_bonuses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.hub_connections, public.hub_dev_bonuses FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.hub_connections, public.hub_dev_bonuses TO service_role;

-- 4) Pomocnicze -----------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hub_dev_on(k text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT airport_dev_on('airport_dev_enabled') AND airport_dev_on(k) $$;

-- Loty gracza zaliczone na lotnisku w oknie aktywności. raw_pct, nie credit: na L5 i przy pełnym limicie dobowym credit = 0.
CREATE OR REPLACE FUNCTION public.hub_dev_flights(p_user uuid, p_icao text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::int FROM airport_dev_facts x
   WHERE x.icao = p_icao AND x.owner_id = p_user AND NOT x.voided AND x.raw_pct > 0
     AND x.completed_at > now() - make_interval(days => economy_number_or('hub_dev_active_days', 30)::int) $$;

CREATE OR REPLACE FUNCTION public.hub_dev_pct(p_level integer) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT greatest(coalesce(p_level, 1) - 1, 0) * economy_number_or('hub_dev_bonus_pct_per_level', 0.01) $$;

CREATE OR REPLACE FUNCTION public.hub_conn_min_progress(p_remaining numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$ SELECT round(p_remaining * 0.2, 1) $$;

-- 5) Generator + sprzątanie -----------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hub_connections_sweep() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE k record;
BEGIN
  -- zajęte, ale bez pierwszego lotu: wraca na tablicę (albo wygasa)
  UPDATE hub_connections SET status = CASE WHEN expires_at > now() THEN 'OPEN' ELSE 'EXPIRED' END,
         claimed_by = NULL, company_id = NULL, aircraft_id = NULL, claimed_at = NULL, deadline_at = NULL
   WHERE id IN (SELECT id FROM hub_connections WHERE status = 'CLAIMED' AND sectors = 0 AND active_flight_id IS NULL
                   AND claimed_at < now() - make_interval(hours => economy_number_or('hub_conn_reserve_hours', 12)::int)
                 FOR UPDATE SKIP LOCKED);
  -- przerwane w trasie: 24 h po terminie przepada
  FOR k IN SELECT id FROM hub_connections WHERE status = 'CLAIMED' AND active_flight_id IS NULL
              AND deadline_at < now() - interval '24 hours' FOR UPDATE SKIP LOCKED LOOP
    UPDATE hub_connections SET status = 'FAILED', completed_at = now() WHERE id = k.id;
    UPDATE hub_dev_bonuses SET status = 'FORFEIT' WHERE connection_id = k.id AND status = 'PENDING';
  END LOOP;
  UPDATE hub_connections SET status = 'EXPIRED'
   WHERE id IN (SELECT id FROM hub_connections WHERE status = 'OPEN' AND expires_at <= now() FOR UPDATE SKIP LOCKED);
END $$;

CREATE OR REPLACE FUNCTION public.hub_connections_generate() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE h record; t aircraft_types%ROWTYPE; dst record; dmin numeric; dmax numeric; dlat numeric; made int := 0; room int;
  today date := (now() AT TIME ZONE 'UTC')::date;
  minl int := economy_number_or('hub_conn_min_level', 2)::int;
  since timestamptz := now() - make_interval(days => economy_number_or('hub_dev_active_days', 30)::int);
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('smoothsky.hub_connections')) THEN RETURN 0; END IF;
  PERFORM hub_connections_sweep();
  IF NOT hub_dev_on('hub_conn_enabled') THEN RETURN 0; END IF;
  room := economy_number_or('hub_conn_max_per_day', 40)::int - (SELECT count(*)::int FROM hub_connections WHERE day = today);
  IF room <= 0 THEN RETURN 0; END IF;
  FOR h IN SELECT s.icao, s.level, a.lat, a.lon, a.country
             FROM airport_dev_state s JOIN airports a ON a.icao = s.icao
            WHERE s.level >= minl AND NOT s.frozen
              AND NOT EXISTS (SELECT 1 FROM hub_connections c WHERE c.hub_icao = s.icao AND c.day = today)
              AND EXISTS (SELECT 1 FROM airport_dev_facts x WHERE x.icao = s.icao AND NOT x.voided AND x.raw_pct > 0 AND x.completed_at > since)
            ORDER BY random() LOOP
    EXIT WHEN made >= room;
    -- samolot odniesienia: losowy z flot linii, które niedawno rozwijały ten hub (i może na nim wylądować)
    SELECT ty.* INTO t FROM fleet_aircraft fa JOIN companies c ON c.id = fa.company_id AND NOT c.is_personal AND c.closed_at IS NULL
             JOIN aircraft_types ty ON ty.id = fa.aircraft_type_id
     WHERE fa.returned_at IS NULL AND fa.ownership <> 'RENTAL' AND ty.cruise_kts > 0 AND ty.range_nm > 0
       AND c.user_id IN (SELECT x.owner_id FROM airport_dev_facts x
                          WHERE x.icao = h.icao AND NOT x.voided AND x.raw_pct > 0 AND x.completed_at > since)
       AND mission_runway_ok(ty.id, h.icao, true)
     ORDER BY random() LIMIT 1;
    CONTINUE WHEN NOT FOUND;
    dmax := least(t.range_nm * 1.6, t.cruise_kts * economy_number_or('hub_conn_max_hours', 6));
    dmin := greatest(50, least(t.cruise_kts * economy_number_or('hub_conn_min_hours', 2), dmax * 0.6));
    dlat := dmax / 60.0 + 0.5;
    -- cel: rozwinięty hub > lotnisko z FBO > duże lotnisko; inny kraj ma pierwszeństwo; bez powtórki z ostatnich 5 dni
    -- (najpierw ranking i 60 najlepszych, dopiero potem droższe sprawdzenie pasa)
    WITH z AS MATERIALIZED (
      SELECT a.icao, a.country, airport_distance_nm(h.lat, h.lon, a.lat, a.lon)::numeric AS nm,
             CASE WHEN coalesce(ds.level, 1) >= minl THEN 0
                  WHEN EXISTS (SELECT 1 FROM company_fobs f WHERE f.airport_icao = a.icao AND f.closed_at IS NULL) THEN 1
                  WHEN a.size >= 5 THEN 2 ELSE 3 END AS pri
        FROM airports a LEFT JOIN airport_dev_state ds ON ds.icao = a.icao
       WHERE a.icao <> h.icao AND (a.size >= 4 OR coalesce(ds.level, 1) >= minl)
         AND a.airport_type NOT IN ('closed','heliport','seaplane_base','balloonport')
         AND a.lat BETWEEN h.lat - dlat AND h.lat + dlat
    ), top AS MATERIALIZED (
      SELECT z.icao, z.nm, row_number() OVER (ORDER BY (z.country IS NOT DISTINCT FROM h.country), z.pri + random() * 1.5) AS rn
        FROM z WHERE z.nm BETWEEN dmin AND dmax
         AND NOT EXISTS (SELECT 1 FROM hub_connections c WHERE c.hub_icao = h.icao AND c.dest_icao = z.icao AND c.day > today - 5)
       ORDER BY rn LIMIT 60)
    SELECT top.icao, top.nm INTO dst FROM top WHERE mission_runway_ok(t.id, top.icao, true) ORDER BY top.rn LIMIT 1;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO hub_connections (day, hub_icao, dest_icao, hub_level, pct, distance_nm, open_to_all_at, expires_at, current_icao, remaining_nm)
      VALUES (today, h.icao, dst.icao, h.level,
              economy_number_or('hub_conn_base_pct', 0.25) + economy_number_or('hub_conn_step_pct', 0.05) * greatest(h.level - 2, 0),
              coop_gc_nm(h.icao, dst.icao), now() + make_interval(hours => economy_number_or('hub_conn_priority_hours', 12)::int),
              now() + interval '24 hours', h.icao, coop_gc_nm(h.icao, dst.icao))
      ON CONFLICT (hub_icao, day) DO NOTHING;
    IF FOUND THEN made := made + 1; END IF;
  END LOOP;
  RETURN made;
END $$;

-- 6) Akcje gracza ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_hub_connection(p_id uuid, p_aircraft uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c companies%ROWTYPE; k hub_connections%ROWTYPE; f fleet_aircraft%ROWTYPE; t aircraft_types%ROWTYPE; reach numeric;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  IF NOT hub_dev_on('hub_conn_enabled') THEN RAISE EXCEPTION 'Hub Connections are switched off'; END IF;
  SELECT * INTO c FROM companies WHERE user_id = uid AND NOT is_personal ORDER BY created_at LIMIT 1 FOR UPDATE;   -- ta sama kolejność co dispatch
  IF NOT FOUND THEN RAISE EXCEPTION 'Hub Connections need an airline'; END IF;
  PERFORM hub_connections_sweep();
  IF EXISTS (SELECT 1 FROM hub_connections WHERE claimed_by = uid AND status = 'CLAIMED') THEN
    RAISE EXCEPTION 'Finish or release your current Hub Connection first'; END IF;
  IF EXISTS (SELECT 1 FROM hub_connections WHERE claimed_by = uid AND claimed_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') THEN
    RAISE EXCEPTION 'One Hub Connection per day: the next one is available after 00:00 UTC'; END IF;
  SELECT * INTO k FROM hub_connections WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR k.status <> 'OPEN' OR k.expires_at <= now() THEN RAISE EXCEPTION 'This Hub Connection is no longer available'; END IF;
  IF now() < k.open_to_all_at AND hub_dev_flights(uid, k.hub_icao) = 0 THEN
    RAISE EXCEPTION 'Until % only airlines that recently developed % can claim it', to_char(k.open_to_all_at AT TIME ZONE 'UTC', 'HH24:MI "UTC"'), k.hub_icao; END IF;
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft AND company_id = c.id AND returned_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  IF f.ownership = 'RENTAL' THEN RAISE EXCEPTION 'Single-flight rentals cannot fly a Hub Connection'; END IF;
  IF f.status <> 'AVAILABLE' OR f.location_icao <> k.hub_icao THEN RAISE EXCEPTION 'The aircraft must be available at %', k.hub_icao; END IF;
  SELECT * INTO t FROM aircraft_types WHERE id = f.aircraft_type_id;
  IF NOT mission_runway_ok(t.id, k.dest_icao, true) THEN RAISE EXCEPTION 'The runway at % does not suit %', k.dest_icao, f.registration; END IF;
  reach := t.range_nm * economy_number_or('hub_conn_max_sectors', 3) * 0.9;
  IF k.distance_nm > reach THEN
    RAISE EXCEPTION '% NM is too far for % even with stopovers', round(k.distance_nm), f.registration; END IF;
  UPDATE hub_connections SET status = 'CLAIMED', claimed_by = uid, company_id = c.id, aircraft_id = f.id, claimed_at = now(),
         deadline_at = now() + make_interval(hours => economy_number_or('hub_conn_deadline_hours', 48)::int)
   WHERE id = k.id RETURNING * INTO k;
  RETURN jsonb_build_object('id', k.id, 'deadline_at', k.deadline_at, 'direct', k.distance_nm <= t.range_nm);
END $$;

CREATE OR REPLACE FUNCTION public.release_hub_connection(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE k hub_connections%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  SELECT * INTO k FROM hub_connections WHERE id = p_id AND claimed_by = auth.uid() FOR UPDATE;
  IF NOT FOUND OR k.status <> 'CLAIMED' THEN RAISE EXCEPTION 'Hub Connection not found'; END IF;
  IF k.active_flight_id IS NOT NULL THEN RAISE EXCEPTION 'A flight of this connection is under way: finish or cancel it first'; END IF;
  IF k.sectors = 0 THEN
    UPDATE hub_connections SET status = CASE WHEN expires_at > now() THEN 'OPEN' ELSE 'EXPIRED' END,
           claimed_by = NULL, company_id = NULL, aircraft_id = NULL, claimed_at = NULL, deadline_at = NULL WHERE id = k.id;
  ELSE
    UPDATE hub_connections SET status = 'FAILED', completed_at = now() WHERE id = k.id;
    UPDATE hub_dev_bonuses SET status = 'FORFEIT' WHERE connection_id = k.id AND status = 'PENDING';
  END IF;
END $$;

-- Jedno wywołanie dla /missions, radaru i Dispatch (cache 10 min w przeglądarce, bez pollingu). Liczba wierszy jest z definicji mała:
-- jedna oferta na hub na dobę, limit hub_conn_max_per_day (<= 60), oferty żyją 24 h.
CREATE OR REPLACE FUNCTION public.get_hub_connections() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); co uuid; rows_ jsonb; hubs jsonb;
  need int := economy_number_or('hub_dev_active_flights', 3)::int;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  PERFORM hub_connections_sweep();
  SELECT id INTO co FROM companies WHERE user_id = uid AND NOT is_personal ORDER BY created_at LIMIT 1;
  SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.mine DESC, q.priority DESC, q.expires_at), '[]'::jsonb) INTO rows_ FROM (
    SELECT k.id, k.hub_icao, h.name AS hub_name, h.country AS hub_country, h.lat AS hub_lat, h.lon AS hub_lon,
           k.dest_icao, d.name AS dest_name, d.country AS dest_country, d.lat AS dest_lat, d.lon AS dest_lon, d.longest_runway_ft AS dest_runway_ft,
           k.hub_level, k.pct, k.distance_nm, k.status, k.open_to_all_at, k.expires_at,
           coalesce(k.claimed_by = uid, false) AS mine,
           (k.status = 'OPEN' AND hub_dev_flights(uid, k.hub_icao) > 0) AS priority,
           CASE WHEN k.claimed_by = uid THEN jsonb_build_object('aircraft_id', k.aircraft_id,
             'registration', (SELECT fa.registration FROM fleet_aircraft fa WHERE fa.id = k.aircraft_id),
             'aircraft_icao', (SELECT fa.location_icao FROM fleet_aircraft fa WHERE fa.id = k.aircraft_id),
             'current_icao', k.current_icao, 'remaining_nm', k.remaining_nm, 'min_progress_nm', hub_conn_min_progress(k.remaining_nm),
             'sectors', k.sectors, 'in_flight', k.active_flight_id IS NOT NULL, 'deadline_at', k.deadline_at,
             'pending_sc', (SELECT coalesce(sum(b.amount), 0) FROM hub_dev_bonuses b WHERE b.connection_id = k.id AND b.status = 'PENDING'),
             'paid_sc', k.paid_sc, 'late', k.late) END AS claim
      FROM hub_connections k JOIN airports h ON h.icao = k.hub_icao JOIN airports d ON d.icao = k.dest_icao
     WHERE (k.status = 'OPEN' AND k.expires_at > now())
        OR (k.claimed_by = uid AND (k.status = 'CLAIMED' OR (k.status = 'COMPLETED' AND k.completed_at > now() - interval '3 days')))
     ORDER BY k.expires_at DESC LIMIT 70) q;
  SELECT coalesce(jsonb_agg(jsonb_build_object('icao', f.airport_icao, 'level', coalesce(s.level, 1),
           'pct', hub_dev_pct(coalesce(s.level, 1)), 'flights', hub_dev_flights(uid, f.airport_icao),
           'active', coalesce(s.level, 1) > 1 AND hub_dev_flights(uid, f.airport_icao) >= need) ORDER BY f.base_type, f.airport_icao), '[]'::jsonb)
    INTO hubs FROM company_fobs f LEFT JOIN airport_dev_state s ON s.icao = f.airport_icao
   WHERE f.company_id = co AND f.closed_at IS NULL AND f.decommission_requested_at IS NULL;
  RETURN jsonb_build_object('enabled', hub_dev_on('hub_conn_enabled'), 'bonus_enabled', hub_dev_on('hub_dev_bonus_enabled'),
    'connections', rows_, 'my_hubs', hubs, 'need_flights', need, 'active_days', economy_number_or('hub_dev_active_days', 30),
    'min_level', economy_number_or('hub_conn_min_level', 2), 'max_sectors', economy_number_or('hub_conn_max_sectors', 3),
    'deadline_hours', economy_number_or('hub_conn_deadline_hours', 48), 'late_factor', economy_number_or('hub_conn_late_factor', 0.5),
    'used_today', EXISTS (SELECT 1 FROM hub_connections k WHERE k.claimed_by = uid AND k.claimed_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),
    'server_time', floor(extract(epoch FROM clock_timestamp()) * 1000));
END $$;

-- Propozycje międzylądowania dla przypisanego samolotu (tylko po kliknięciu).
CREATE OR REPLACE FUNCTION public.hub_connection_stops(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE k hub_connections%ROWTYPE; t aircraft_types%ROWTYPE; o airports%ROWTYPE; d airports%ROWTYPE; r numeric; legs_left int; res jsonb; dlat numeric;
BEGIN
  SELECT * INTO k FROM hub_connections WHERE id = p_id AND claimed_by = auth.uid() AND status = 'CLAIMED';
  IF NOT FOUND THEN RAISE EXCEPTION 'Hub Connection not found'; END IF;
  SELECT ty.* INTO t FROM fleet_aircraft fa JOIN aircraft_types ty ON ty.id = fa.aircraft_type_id WHERE fa.id = k.aircraft_id;
  SELECT * INTO o FROM airports WHERE icao = k.current_icao; SELECT * INTO d FROM airports WHERE icao = k.dest_icao;
  r := t.range_nm * 0.9; dlat := r / 60.0;
  legs_left := economy_number_or('hub_conn_max_sectors', 3)::int - k.sectors;
  IF legs_left < 2 THEN RETURN '[]'::jsonb; END IF;
  WITH y AS MATERIALIZED (
    SELECT x.icao, x.name, x.country, x.size, round(x.a) AS from_nm, round(x.b) AS to_nm, round(x.a + x.b - k.remaining_nm) AS detour_nm
      FROM (SELECT a.icao, a.name, a.country, a.size, airport_distance_nm(o.lat, o.lon, a.lat, a.lon)::numeric AS a,
                   airport_distance_nm(a.lat, a.lon, d.lat, d.lon)::numeric AS b
              FROM airports a WHERE a.size >= 3 AND a.icao NOT IN (k.current_icao, k.dest_icao)
               AND a.airport_type NOT IN ('closed','heliport','seaplane_base','balloonport')
               AND a.lat BETWEEN o.lat - dlat AND o.lat + dlat) x
     WHERE x.a BETWEEN 20 AND r AND x.b <= r * (legs_left - 1) AND k.remaining_nm - x.b >= hub_conn_min_progress(k.remaining_nm)
       AND x.a + x.b <= k.remaining_nm * 1.25
     ORDER BY x.a + x.b - x.size * 15 LIMIT 40)
  SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY v.detour_nm - v.size * 15), '[]'::jsonb) INTO res
    FROM (SELECT * FROM y WHERE mission_runway_ok(t.id, y.icao, true) ORDER BY y.detour_nm - y.size * 15 LIMIT 6) v;
  RETURN res;
END $$;

-- 7) Dispatch: zamrożenie warunków premii w estimate.hub_dev (BEFORE INSERT, po pozostałych triggerach) ---------------------------
CREATE OR REPLACE FUNCTION public.hub_dev_stamp() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; k hub_connections%ROWTYPE; d_end numeric; lvl int; hub text; maxs int;
BEGIN
  IF NEW.estimate IS NULL OR NEW.estimate ? 'hub_dev' OR NOT airport_dev_on('airport_dev_enabled') THEN RETURN NEW; END IF;
  IF coalesce(NEW.estimate->>'ferry', 'false') = 'true' OR NEW.estimate->>'mission_id' IS NOT NULL OR NEW.estimate ? 'coop_leg_id'
     OR NEW.origin_icao = NEW.destination_icao
     OR coalesce(NEW.passengers, 0) + coalesce(cr96_num(NEW.estimate->'cargo_kg'), 0) <= 0
     OR coalesce(NEW.distance_nm, 0) < economy_number_or('airport_dev_min_nm', 20) THEN RETURN NEW; END IF;
  BEGIN
    SELECT * INTO c FROM companies WHERE id = NEW.company_id;
    IF NOT FOUND OR c.is_personal THEN RETURN NEW; END IF;
    -- a) lot należący do przyjętego Hub Connection
    SELECT * INTO k FROM hub_connections WHERE claimed_by = c.user_id AND status = 'CLAIMED' AND aircraft_id = NEW.aircraft_id
       AND current_icao = NEW.origin_icao AND active_flight_id IS NULL FOR UPDATE;
    IF FOUND THEN
      maxs := economy_number_or('hub_conn_max_sectors', 3)::int;
      d_end := CASE WHEN NEW.destination_icao = k.dest_icao THEN 0 ELSE coop_gc_nm(NEW.destination_icao, k.dest_icao) END;
      IF k.sectors < maxs AND (d_end = 0 OR (k.sectors + 1 < maxs AND k.remaining_nm - d_end >= hub_conn_min_progress(k.remaining_nm))) THEN
        UPDATE hub_connections SET active_flight_id = NEW.id WHERE id = k.id;
        NEW.estimate := NEW.estimate || jsonb_build_object('hub_dev', jsonb_build_object('kind', 'CONNECTION', 'connection_id', k.id,
          'icao', k.hub_icao, 'dest', k.dest_icao, 'level', k.hub_level, 'pct', k.pct));
        RETURN NEW;
      END IF;
    END IF;
    -- b) zwykły lot z / do własnego FBO na rozwiniętym lotnisku: lepszy z dwóch końców, raz
    IF airport_dev_on('hub_dev_bonus_enabled') THEN
      SELECT s.icao, s.level INTO hub, lvl FROM company_fobs f JOIN airport_dev_state s ON s.icao = f.airport_icao
       WHERE f.company_id = c.id AND f.closed_at IS NULL AND f.decommission_requested_at IS NULL
         AND f.airport_icao IN (NEW.origin_icao, NEW.destination_icao) AND s.level > 1
         AND hub_dev_flights(c.user_id, s.icao) >= economy_number_or('hub_dev_active_flights', 3)
       ORDER BY s.level DESC, (s.icao = NEW.origin_icao) DESC LIMIT 1;
      IF hub IS NOT NULL AND hub_dev_pct(lvl) > 0 THEN
        NEW.estimate := NEW.estimate || jsonb_build_object('hub_dev', jsonb_build_object('kind', 'HUB', 'icao', hub, 'level', lvl, 'pct', hub_dev_pct(lvl)));
      END IF;
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'hub_dev_stamp(%): %', NEW.id, SQLERRM;        -- premia nigdy nie blokuje dispatchu
  END;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.cr96_num(p jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$ SELECT CASE jsonb_typeof(p) WHEN 'number' THEN (p #>> '{}')::numeric
  WHEN 'string' THEN CASE WHEN (p #>> '{}') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (p #>> '{}')::numeric END END $$;

DROP TRIGGER IF EXISTS zz_hub_dev_stamp ON public.flights;
CREATE TRIGGER zz_hub_dev_stamp BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.hub_dev_stamp();

-- 8) Rozliczenie: osobny wpis w ledgerze, settlement bez zmian --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hub_dev_post(p_company uuid, p_delta numeric, p_desc text, p_ref text, p_key text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE old_claims text; own uuid;
BEGIN
  IF p_delta = 0 OR EXISTS (SELECT 1 FROM company_ledger WHERE idempotency_key = p_key) THEN RETURN; END IF;
  SELECT user_id INTO own FROM companies WHERE id = p_company FOR UPDATE;
  IF own IS NULL THEN RETURN; END IF;
  old_claims := act_as(own);
  PERFORM company_post(p_company, 'HUB_DEV_BONUS', CASE WHEN p_delta > 0 THEN 'COMPANY_CASH' ELSE 'HUB_DEV_REVENUE' END,
                       CASE WHEN p_delta > 0 THEN 'HUB_DEV_REVENUE' ELSE 'COMPANY_CASH' END, p_delta, p_desc, p_ref, p_key);
  PERFORM set_config('request.jwt.claims', coalesce(nullif(old_claims, ''), '{}'), true);
END $$;

CREATE OR REPLACE FUNCTION public.hub_dev_settle(p_flight uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f flights%ROWTYPE; h jsonb; k hub_connections%ROWTYPE; rev numeric; nm numeric; d_end numeric; share numeric := 1; amt numeric;
  factor numeric; total numeric; done boolean; is_late boolean; hub text;
BEGIN
  SELECT * INTO f FROM flights WHERE id = p_flight;
  -- po dywersji kontynuacja podmienia estimate; warunki z dispatchu są w divert_state.contract
  h := coalesce(f.divert_state->'contract'->'hub_dev', f.estimate->'hub_dev');
  IF jsonb_typeof(h) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM hub_dev_bonuses WHERE flight_id = f.id) THEN RETURN; END IF;
  rev := greatest(coalesce(cr96_num(f.settlement->'revenue'), 0), 0);
  nm := coalesce(cr96_num(f.divert_state->'contract'->'distance_nm'), f.distance_nm, 0);       -- trasa z dispatchu: dywersja nie karze
  hub := h->>'icao';

  IF h->>'kind' = 'HUB' THEN
    IF f.execution_source <> 'ACARS_AGENT' THEN RETURN; END IF;
    amt := round(rev * (h->>'pct')::numeric, 2);
    IF amt <= 0 THEN RETURN; END IF;
    INSERT INTO hub_dev_bonuses (flight_id, kind, company_id, icao, level, pct, base_sc, amount, status)
      VALUES (f.id, 'HUB', f.company_id, hub, (h->>'level')::int, (h->>'pct')::numeric, rev, amt, 'PAID');
    PERFORM hub_dev_post(f.company_id, amt, 'Hub development bonus – ' || coalesce(f.flight_number, '') || ' · ' || hub || ' L' || (h->>'level')
      || ' +' || trim_scale(round((h->>'pct')::numeric * 100, 2)) || '%', f.id::text, 'hubdev:' || f.id);
    RETURN;
  END IF;

  SELECT * INTO k FROM hub_connections WHERE id = (h->>'connection_id')::uuid FOR UPDATE;
  IF NOT FOUND OR k.active_flight_id IS DISTINCT FROM f.id THEN RETURN; END IF;
  IF f.execution_source <> 'ACARS_AGENT' OR k.status <> 'CLAIMED' THEN
    UPDATE hub_connections SET active_flight_id = NULL WHERE id = k.id; RETURN; END IF;
  done := f.destination_icao = k.dest_icao;
  d_end := CASE WHEN done THEN 0 ELSE coop_gc_nm(f.destination_icao, k.dest_icao) END;
  share := CASE WHEN nm > 0 THEN least(1, greatest(0, k.remaining_nm - d_end) / nm) ELSE 0 END;    -- objazd nic nie daje
  amt := round(rev * share * k.pct, 2);
  INSERT INTO hub_dev_bonuses (flight_id, kind, company_id, connection_id, icao, level, pct, base_sc, amount, status)
    VALUES (f.id, 'CONNECTION', f.company_id, k.id, k.hub_icao, k.hub_level, k.pct, round(rev * share, 2), amt, 'PENDING');
  IF NOT done THEN
    UPDATE hub_connections SET active_flight_id = NULL, sectors = sectors + 1, current_icao = f.destination_icao, remaining_nm = d_end WHERE id = k.id;
    RETURN;
  END IF;
  is_late := coalesce(f.completed_at, now()) > k.deadline_at;
  factor := CASE WHEN NOT is_late THEN 1 WHEN coalesce(f.completed_at, now()) <= k.deadline_at + interval '24 hours'
                 THEN economy_number_or('hub_conn_late_factor', 0.5) ELSE 0 END;
  UPDATE hub_dev_bonuses SET amount = round(amount * factor, 2), status = CASE WHEN factor > 0 THEN 'PAID' ELSE 'FORFEIT' END
   WHERE connection_id = k.id AND status = 'PENDING';
  SELECT coalesce(sum(amount), 0) INTO total FROM hub_dev_bonuses WHERE connection_id = k.id AND status = 'PAID';
  UPDATE hub_connections SET active_flight_id = NULL, sectors = sectors + 1, current_icao = k.dest_icao, remaining_nm = 0,
         status = 'COMPLETED', completed_at = now(), paid_sc = total, late = is_late WHERE id = k.id;
  PERFORM hub_dev_post(f.company_id, total, 'Hub Connection – ' || k.hub_icao || ' → ' || k.dest_icao || ' · +' || trim_scale(round(k.pct * 100, 2)) || '%'
    || CASE WHEN is_late THEN ' · late' ELSE '' END, f.id::text, 'hubconn:' || k.id);
END $$;

CREATE OR REPLACE FUNCTION public.hub_dev_flight_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  BEGIN
    IF NEW.status = 'COMPLETED' THEN PERFORM hub_dev_settle(NEW.id);
    ELSE UPDATE hub_connections SET active_flight_id = NULL WHERE active_flight_id = NEW.id;      -- anulowany / porzucony: odcinek można powtórzyć
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'hub_dev_flight_status(%): %', NEW.id, SQLERRM;                                 -- nigdy nie blokuje rozliczenia
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS hub_dev_flight_status ON public.flights;
CREATE TRIGGER hub_dev_flight_status AFTER UPDATE OF status ON public.flights FOR EACH ROW
  WHEN (NEW.status IN ('COMPLETED','CANCELLED','ABANDONED') AND OLD.status IS DISTINCT FROM NEW.status
        AND (NEW.estimate ? 'hub_dev' OR NEW.divert_state->'contract' ? 'hub_dev'))
  EXECUTE FUNCTION public.hub_dev_flight_status();

-- CLAWBACK (CR-60): premia za ten lot też wraca; loty, które jeszcze nie wypłaciły premii, po prostu wypadają.
CREATE OR REPLACE FUNCTION public.hub_dev_clawback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE fid uuid; b hub_dev_bonuses%ROWTYPE;
BEGIN
  BEGIN
    fid := substring(NEW.idempotency_key FROM '^flight:([0-9a-fA-F-]{36}):CLAWBACK$')::uuid;
    IF fid IS NULL THEN RETURN NULL; END IF;
    SELECT * INTO b FROM hub_dev_bonuses WHERE flight_id = fid AND status IN ('PENDING','PAID') FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE hub_dev_bonuses SET status = 'VOID' WHERE flight_id = fid;
    IF b.status = 'PAID' AND b.amount > 0 THEN
      PERFORM hub_dev_post(b.company_id, -b.amount, 'Hub bonus reversed (PIREP review) – ' || b.icao, fid::text, 'hubdev:' || fid || ':CLAWBACK');
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'hub_dev_clawback: %', SQLERRM;
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS hub_dev_clawback ON public.company_ledger;
CREATE TRIGGER hub_dev_clawback AFTER INSERT ON public.company_ledger
  FOR EACH ROW WHEN (NEW.entry_type = 'FLIGHT_CLAWBACK') EXECUTE FUNCTION public.hub_dev_clawback();

-- 9) Special Ops: stawka za duże ładunki (tylko nowe operacje) ---------------------------------------------------------------------
-- Do coop_cargo_kg_max bez zmian (13 SC/t/NM). Powyżej: bulk × krzywa CR-43, nigdy mniej niż ładunek graniczny na tej samej trasie.
CREATE OR REPLACE FUNCTION public.special_ops_cargo_value(p_nm numeric, p_kg numeric) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_nm / 1000.0 * greatest(
    least(p_kg, coop_cfg('coop_cargo_kg_max', 1800)) * coop_cfg('coop_reward_sc_per_t_nm', 10) * coop_cfg('coop_relay_multiplier', 1.3),
    CASE WHEN p_kg > coop_cfg('coop_cargo_kg_max', 1800) THEN
      (least(p_kg, coop_cfg('freighter_degressive_threshold_kg', 25000))
       + coop_cfg('freighter_degressive_factor', 0.475) * greatest(0, p_kg - coop_cfg('freighter_degressive_threshold_kg', 25000)))
      * coop_cfg('special_ops_bulk_sc_per_t_nm', 2.5) ELSE 0 END) $$;

DO $cr96$
DECLARE src text; anchor text := 'dst.nm * kg / 1000.0 * coop_cfg(''coop_reward_sc_per_t_nm'', 10) * coop_cfg(''coop_relay_multiplier'', 1.3)';
BEGIN
  src := pg_get_functiondef('public.airport_dev_spawn_op(text)'::regprocedure);
  IF position('/*CR96:bulk*/' IN src) > 0 THEN RAISE NOTICE 'CR96: airport_dev_spawn_op already patched'; RETURN; END IF;
  IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'CR96: airport_dev_spawn_op — reward anchor missing or not unique (send the PROD definition)'; END IF;
  EXECUTE replace(src, anchor, 'special_ops_cargo_value(dst.nm, kg) /*CR96:bulk*/');
END $cr96$;

-- 10) Uprawnienia ----------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.hub_dev_on(text), public.hub_dev_flights(uuid,text), public.hub_dev_pct(integer), public.hub_conn_min_progress(numeric),
  public.hub_connections_sweep(), public.hub_connections_generate(), public.claim_hub_connection(uuid,uuid), public.release_hub_connection(uuid),
  public.get_hub_connections(), public.hub_connection_stops(uuid), public.hub_dev_stamp(), public.cr96_num(jsonb),
  public.hub_dev_post(uuid,numeric,text,text,text), public.hub_dev_settle(uuid), public.hub_dev_flight_status(), public.hub_dev_clawback(),
  public.special_ops_cargo_value(numeric,numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_hub_connection(uuid,uuid), public.release_hub_connection(uuid), public.get_hub_connections(),
  public.hub_connection_stops(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hub_connections_generate() TO service_role;

-- 11) Cron: 5 minut po ticku rozwoju lotnisk (03:15 UTC), żeby świeży awans od razu dał trasę ---------------------------------------
SELECT cron.schedule('smoothsky-hub-connections', '20 3 * * *', 'SELECT public.hub_connections_generate()');

COMMIT;
NOTIFY pgrst, 'reload schema';

-- Pierwsze trasy od razu (bez czekania na 03:20 UTC); powtórne uruchomienie nic nie dubluje. Wynik: liczba nowych i otwartych tras.
SELECT public.hub_connections_generate() AS created_now,
       (SELECT count(*) FROM public.airport_dev_state WHERE level >= 2) AS airports_l2_plus;
SELECT hub_icao, dest_icao, hub_level, pct, round(distance_nm) AS nm, expires_at FROM public.hub_connections WHERE status = 'OPEN' ORDER BY hub_icao;
