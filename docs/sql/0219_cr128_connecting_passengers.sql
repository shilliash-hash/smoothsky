-- 0219 · CR-128 · Connecting passengers: część pasażerów zostających po lądowaniu w hubie dostaje cel i termin na dalszy lot
-- Ręczna, powtarzalna migracja (Supabase SQL Editor, cały plik). Drugie uruchomienie niczego nie zmienia. PRZED frontendem.
-- Wymaga 0139 (CR-55), 0172 (CR-80 sc_linked_users), 0192 (CR-97), 0195 (CR-100), 0214 (CR-120) i tabel sojuszy.
--
-- Zasady (Maciek, 2026-12-29):
--   * Lot PAX z ACARS, który ląduje w hubie własnej linii, podpisuje część osób, które settle_flight i tak zostawia w puli lotniska.
--     Pule, wyceny, settle_flight i company_ledger są bez zmian. Mechanika nie tworzy SC ani pasażerów.
--   * Cele: własne huby + Scheduled Routes 60%, huby sojuszu 25%, huby innych linii 15% (najwyżej 2 na hub, zmiana co tydzień).
--     Dopóki sojusze są wyłączone, ich część przechodzi na inne linie. Innych nieużytych części nikt nie przejmuje.
--   * Zwykły dispatch hub → cel zabiera czekających automatycznie (najkrótszy termin pierwszy). Termin dotyczy dispatchu.
--     Anulowanie oddaje ich z pierwotnym terminem, dywersja zostawia na pokładzie, porzucenie kończy podróż bez zaliczenia.
--   * Jedna przesiadka; nigdy powrót na lotnisko startu; oba odcinki >= 50 NM; całość <= 2 × linia prosta.
--   * Hub satisfaction 50–100 z 14 dni liczona z tabel (bez osobnego licznika). Raz w tygodniu do +0,5 pkt reputacji na hub,
--     we wspólnym tygodniowym limicie ze Scheduled Routes. Nigdy nie odejmuje.
--   * Konta z sc_linked_users nie zabierają sobie nawzajem pasażerów i nie są dla siebie celem.
-- Koszt: wyzwalacze robią kilka odczytów po indeksach na lot; my_connections() zwraca <= 60 wierszy, bez JSONB z flights.
--
-- WŁĄCZENIE (po wgraniu frontendu): UPDATE public.economy_config SET value='true' WHERE key='connections_enabled';
-- WYŁĄCZENIE: to samo z 'false' (loty w powietrzu dokończą swoje przesiadki, nowe nie powstają).
-- ROLLBACK (najpierw frontend): wyłącz jak wyżej, potem
--   SELECT cron.unschedule('smoothsky-connections');
--   DROP TRIGGER IF EXISTS zz_connections_board ON public.flights; DROP TRIGGER IF EXISTS zz_connections_status ON public.flights;
--   DROP TRIGGER IF EXISTS connections_clawback ON public.company_ledger;  Następnie uruchom ponownie 0214. Tabele mogą zostać.
BEGIN;

DO $pre$ BEGIN
  IF to_regclass('public.company_reputation') IS NULL THEN RAISE EXCEPTION '0219 needs 0139 (CR-55) first'; END IF;
  IF to_regclass('public.sc_linked_users') IS NULL THEN RAISE EXCEPTION '0219 needs 0172 (CR-80) first'; END IF;
  IF to_regclass('public.route_pledge_weeks') IS NULL OR to_regprocedure('public.rp_my_airline()') IS NULL THEN RAISE EXCEPTION '0219 needs 0195 (CR-100) first'; END IF;
  IF to_regprocedure('public.acars_daily_report(uuid)') IS NULL THEN RAISE EXCEPTION '0219 needs 0214 (CR-120) first'; END IF;
  IF to_regclass('public.alliance_memberships') IS NULL THEN RAISE EXCEPTION '0219 needs the alliance tables first'; END IF;
END $pre$;

-- 1) Konfiguracja ---------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('connections_enabled',          'false', 'CR-128: connecting passengers. Off = no new connections and no boarding; flights already carrying them still finish.'),
 ('connections_alliance_enabled', 'true',  'CR-128: alliance hubs as destinations. Works only while alliances_enabled is on; until then their share goes to other airlines.'),
 ('connections_foreign_enabled',  'true',  'CR-128: hubs of other airlines as destinations.'),
 ('connections_pax_share',        '0.70',  'CR-128: share of the passengers who stay after a landing that want to fly on (grows to 1 at satisfaction 100).'),
 ('connections_share_own',        '0.60',  'CR-128: share of connections to own hubs and scheduled routes.'),
 ('connections_share_alliance',   '0.25',  'CR-128: share of connections to alliance hubs.'),
 ('connections_share_foreign',    '0.15',  'CR-128: share of connections to hubs of other airlines.'),
 ('connections_ttl_hours',        '48',    'CR-128: hours connecting passengers wait for a dispatch.'),
 ('connections_min_nm',           '50',    'CR-128: shortest leg of a connection (NM).'),
 ('connections_max_detour',       '2',     'CR-128: longest trip as a multiple of the direct distance.'),
 ('connections_daily_pool_pct',   '0.20',  'CR-128: most new connections per hub in 24 h, as a share of the airport passenger capacity.'),
 ('connections_foreign_links',    '2',     'CR-128: other-airline destinations per hub and week.'),
 ('connections_active_days',      '14',    'CR-128: another airline is a destination only if it landed a flight within this many days.'),
 ('connections_sat_days',         '14',    'CR-128: days counted in hub satisfaction.'),
 ('connections_sat_min_pax',      '20',    'CR-128: below this many passengers satisfaction stays closer to 50.'),
 ('connections_foreign_credit',   '0.5',   'CR-128: weight for the transfer hub when another airline delivers the passengers.'),
 ('connections_rep_low_avg',      '70',    'CR-128: weekly average satisfaction for the smaller reputation gain.'),
 ('connections_rep_low',          '0.25',  'CR-128: smaller weekly reputation gain per hub (points).'),
 ('connections_rep_high_avg',     '85',    'CR-128: weekly average satisfaction for the larger reputation gain.'),
 ('connections_rep_high',         '0.5',   'CR-128: larger weekly reputation gain per hub (points).')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.connections_config_ok(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN k NOT LIKE 'connections\_%' THEN true
    WHEN k IN ('connections_enabled','connections_alliance_enabled','connections_foreign_enabled') THEN coalesce(jsonb_typeof(v) = 'boolean', false)
    WHEN v IS NULL OR jsonb_typeof(v) <> 'number' THEN false
    ELSE CASE k
      WHEN 'connections_pax_share'      THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'connections_share_own'      THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'connections_share_alliance' THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'connections_share_foreign'  THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'connections_ttl_hours'      THEN (v #>> '{}')::numeric BETWEEN 1 AND 168
      WHEN 'connections_min_nm'         THEN (v #>> '{}')::numeric BETWEEN 0 AND 1000
      WHEN 'connections_max_detour'     THEN (v #>> '{}')::numeric BETWEEN 1 AND 10
      WHEN 'connections_daily_pool_pct' THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'connections_foreign_links'  THEN (v #>> '{}')::numeric BETWEEN 0 AND 10
      WHEN 'connections_active_days'    THEN (v #>> '{}')::numeric BETWEEN 1 AND 90
      WHEN 'connections_sat_days'       THEN (v #>> '{}')::numeric BETWEEN 1 AND 30
      WHEN 'connections_sat_min_pax'    THEN (v #>> '{}')::numeric BETWEEN 1 AND 1000
      WHEN 'connections_foreign_credit' THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'connections_rep_low_avg'    THEN (v #>> '{}')::numeric BETWEEN 50 AND 100
      WHEN 'connections_rep_low'        THEN (v #>> '{}')::numeric BETWEEN 0 AND 5
      WHEN 'connections_rep_high_avg'   THEN (v #>> '{}')::numeric BETWEEN 50 AND 100
      WHEN 'connections_rep_high'       THEN (v #>> '{}')::numeric BETWEEN 0 AND 5
      ELSE false END
  END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'connections_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT connections_config_bounds CHECK (public.connections_config_ok(key, value));
  END IF;
END $$;

-- 2) Tabele (tylko serwer: RLS bez polityk) -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.connection_groups (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hub_company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  hub_icao         text NOT NULL REFERENCES public.airports(icao),
  origin_icao      text NOT NULL REFERENCES public.airports(icao),        -- skąd pasażerowie przylecieli do huba
  dest_icao        text NOT NULL REFERENCES public.airports(icao),
  kind             text NOT NULL CHECK (kind IN ('OWN','ROUTE','ALLIANCE','FOREIGN')),
  dest_company_id  uuid REFERENCES public.companies(id) ON DELETE SET NULL,
  source_flight_id uuid NOT NULL REFERENCES public.flights(id) ON DELETE CASCADE,
  pax              integer NOT NULL CHECK (pax > 0),
  pax_left         integer NOT NULL CHECK (pax_left >= 0),
  expires_at       timestamptz NOT NULL,
  voided           boolean NOT NULL DEFAULT false,                        -- lot źródłowy cofnięty w PIREP review
  ignored          boolean NOT NULL DEFAULT false,                        -- urlop linii: przeterminowani nie liczą się do wyniku
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (pax_left <= pax), CHECK (dest_icao <> hub_icao AND dest_icao <> origin_icao),
  UNIQUE (source_flight_id, dest_icao)
);
CREATE INDEX IF NOT EXISTS connection_groups_waiting ON public.connection_groups (hub_icao, dest_icao, expires_at) WHERE pax_left > 0;
CREATE INDEX IF NOT EXISTS connection_groups_to ON public.connection_groups (dest_icao, expires_at) WHERE pax_left > 0;
CREATE INDEX IF NOT EXISTS connection_groups_hub ON public.connection_groups (hub_company_id, hub_icao, expires_at);

CREATE TABLE IF NOT EXISTS public.connection_boardings (
  flight_id         uuid NOT NULL REFERENCES public.flights(id) ON DELETE CASCADE,
  group_id          uuid NOT NULL REFERENCES public.connection_groups(id) ON DELETE CASCADE,
  company_id        uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  pax               integer NOT NULL CHECK (pax > 0),
  status            text NOT NULL DEFAULT 'ABOARD' CHECK (status IN ('ABOARD','DELIVERED','RETURNED','LOST','VOIDED')),
  hub_weight        numeric(4,3) NOT NULL DEFAULT 1,                      -- waga dla huba przesiadki (obca linia = 0,5)
  credit_company_id uuid REFERENCES public.companies(id) ON DELETE SET NULL,  -- hub docelowy, który też dostaje wynik
  created_at        timestamptz NOT NULL DEFAULT now(),
  resolved_at       timestamptz,
  PRIMARY KEY (flight_id, group_id)
);
CREATE INDEX IF NOT EXISTS connection_boardings_group ON public.connection_boardings (group_id);
CREATE INDEX IF NOT EXISTS connection_boardings_credit ON public.connection_boardings (credit_company_id, resolved_at) WHERE status = 'DELIVERED';

CREATE TABLE IF NOT EXISTS public.connection_links (                      -- wybrane na tydzień huby innych linii
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  hub_icao    text NOT NULL REFERENCES public.airports(icao),
  week_start  date NOT NULL,
  dests       jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, hub_icao, week_start)
);

CREATE TABLE IF NOT EXISTS public.connection_hub_weeks (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  hub_icao   text NOT NULL REFERENCES public.airports(icao),
  week_start date NOT NULL,
  avg_sat    numeric(5,2) NOT NULL,
  rep_delta  numeric(4,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, hub_icao, week_start)
);

ALTER TABLE public.connection_groups    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connection_boardings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connection_links     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connection_hub_weeks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.connection_groups, public.connection_boardings, public.connection_links, public.connection_hub_weeks FROM PUBLIC, anon, authenticated;

-- 3) Pomocnicze -------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cx_flag(p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT value = 'true'::jsonb FROM economy_config WHERE key = p_key), false) $$;

CREATE OR REPLACE FUNCTION public.cx_hubs(p_company uuid) RETURNS TABLE (icao text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.home_base_icao FROM companies c WHERE c.id = p_company AND c.home_base_icao IS NOT NULL
  UNION
  SELECT f.airport_icao FROM company_fobs f WHERE f.company_id = p_company AND f.closed_at IS NULL $$;

-- Ta sama osoba albo para z sc_linked_users.
CREATE OR REPLACE FUNCTION public.cx_linked(p_a uuid, p_b uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM companies a, companies b WHERE a.id = p_a AND b.id = p_b AND a.id <> b.id
    AND (a.user_id = b.user_id OR EXISTS (SELECT 1 FROM sc_linked_users l
           WHERE l.user_lo = least(a.user_id, b.user_id) AND l.user_hi = greatest(a.user_id, b.user_id)))) $$;

CREATE OR REPLACE FUNCTION public.cx_allies(p_a uuid, p_b uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT cx_flag('alliances_enabled') AND cx_flag('connections_alliance_enabled') AND EXISTS (
    SELECT 1 FROM alliance_memberships x JOIN alliance_memberships y ON y.alliance_id = x.alliance_id AND y.left_at IS NULL
     WHERE x.company_id = p_a AND x.left_at IS NULL AND y.company_id = p_b AND p_a <> p_b) $$;

-- Powtarzalne „losowanie” 0..1: ten sam lot daje zawsze ten sam wynik.
CREATE OR REPLACE FUNCTION public.cx_draw(p_seed text) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$ SELECT (('x' || substr(md5(p_seed), 1, 8))::bit(32)::bigint)::numeric / 4294967296 $$;

-- Czy cokolwiek z floty linii (pasażerskie, aktywne) doleci p_nm i wyląduje na p_icao.
CREATE OR REPLACE FUNCTION public.cx_fleet_reaches(p_company uuid, p_icao text, p_nm numeric) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM fleet_aircraft x JOIN aircraft_types t ON t.id = x.aircraft_type_id JOIN airports a ON a.icao = p_icao
    WHERE x.company_id = p_company AND x.returned_at IS NULL AND t.pax > 0 AND NOT t.is_freighter AND t.range_nm >= p_nm
      AND a.longest_runway_ft >= t.minimum_runway_ft
      AND (t.unpaved_capable OR a.longest_paved_ft IS NULL OR a.longest_paved_ft >= t.minimum_runway_ft)) $$;

-- Satysfakcja huba w chwili p_at: 50 + 50 × dowiezieni ÷ (dowiezieni + przeterminowani), tłumiona przy małej liczbie osób.
CREATE OR REPLACE FUNCTION public.cx_satisfaction(p_company uuid, p_hub text, p_at timestamptz DEFAULT now()) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t1 timestamptz := p_at; t0 timestamptz; good numeric; late numeric; vac timestamptz;
BEGIN
  SELECT vacation_starts_at INTO vac FROM companies WHERE id = p_company;
  IF vac IS NOT NULL AND vac < t1 THEN t1 := vac; END IF;                      -- urlop zatrzymuje wynik
  t0 := t1 - make_interval(days => economy_number_or('connections_sat_days', 14)::int);
  SELECT coalesce(sum(b.pax * b.hub_weight), 0) INTO good
    FROM connection_groups g JOIN connection_boardings b ON b.group_id = g.id
   WHERE g.hub_company_id = p_company AND g.hub_icao = p_hub AND g.expires_at > t0
     AND b.status = 'DELIVERED' AND b.resolved_at > t0 AND b.resolved_at <= t1;
  SELECT good + coalesce(sum(b.pax), 0) INTO good
    FROM connection_boardings b JOIN connection_groups g ON g.id = b.group_id
   WHERE b.credit_company_id = p_company AND g.dest_icao = p_hub AND b.status = 'DELIVERED' AND b.resolved_at > t0 AND b.resolved_at <= t1;
  SELECT coalesce(sum(g.pax_left), 0) INTO late FROM connection_groups g
   WHERE g.hub_company_id = p_company AND g.hub_icao = p_hub AND g.expires_at > t0 AND g.expires_at <= t1
     AND g.pax_left > 0 AND NOT g.voided AND NOT g.ignored;
  IF good + late <= 0 THEN RETURN 50; END IF;
  RETURN round(50 + 50 * good / (good + late) * least(1, (good + late) / economy_number_or('connections_sat_min_pax', 20)), 1);
END $$;

-- 4) Huby innych linii na bieżący tydzień (liczone przy pierwszym lądowaniu; pusty wynik próbujemy ponownie po dobie) --------------
CREATE OR REPLACE FUNCTION public.cx_foreign_links(p_company uuid, p_hub text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE wk date := rp_week(now()); l connection_links%ROWTYPE; h airports%ROWTYPE; res jsonb;
BEGIN
  SELECT * INTO l FROM connection_links WHERE company_id = p_company AND hub_icao = p_hub AND week_start = wk;
  IF FOUND AND (l.dests <> '[]'::jsonb OR l.computed_at > now() - interval '24 hours') THEN RETURN l.dests; END IF;
  SELECT * INTO h FROM airports WHERE icao = p_hub;
  SELECT coalesce(jsonb_agg(jsonb_build_object('icao', z.icao, 'company', z.id) ORDER BY z.o), '[]'::jsonb) INTO res FROM (
    SELECT y.icao, y.id, y.o FROM (
      SELECT DISTINCT ON (k.icao) k.icao, c.id, md5(p_company::text || p_hub || wk::text || k.icao) AS o
        FROM companies c CROSS JOIN LATERAL cx_hubs(c.id) k JOIN airports a ON a.icao = k.icao
       WHERE c.id <> p_company AND NOT c.is_personal AND c.business_type = 'AIRLINE' AND c.closed_at IS NULL AND c.vacation_starts_at IS NULL
         AND k.icao <> p_hub AND k.icao NOT IN (SELECT m.icao FROM cx_hubs(p_company) m)
         AND EXISTS (SELECT 1 FROM flights f WHERE f.company_id = c.id AND f.status = 'COMPLETED'
                        AND f.completed_at > now() - make_interval(days => economy_number_or('connections_active_days', 14)::int))
         AND NOT cx_linked(p_company, c.id) AND NOT cx_allies(p_company, c.id)
         AND airport_distance_nm(h.lat, h.lon, a.lat, a.lon) >= economy_number_or('connections_min_nm', 50)
         AND cx_fleet_reaches(p_company, k.icao, airport_distance_nm(h.lat, h.lon, a.lat, a.lon)::numeric)
       ORDER BY k.icao, md5(wk::text || c.id::text)
    ) y ORDER BY y.o LIMIT economy_number_or('connections_foreign_links', 2)::int
  ) z;
  INSERT INTO connection_links (company_id, hub_icao, week_start, dests) VALUES (p_company, p_hub, wk, res)
    ON CONFLICT (company_id, hub_icao, week_start) DO UPDATE SET dests = excluded.dests, computed_at = now();
  RETURN res;
END $$;

-- 5) Lądowanie w hubie: podpisz część zatrzymanych pasażerów --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cx_create(p_flight uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f flights%ROWTYPE; c companies%ROWTYPE; con jsonb; org text; hub text; o airports%ROWTYPE; h airports%ROWTYPE;
  stay int; ended int; want int; room int; made int := 0; direct numeric; min_nm numeric := economy_number_or('connections_min_nm', 50);
  det numeric := economy_number_or('connections_max_detour', 2); sat numeric; base numeric; s_own numeric; s_all numeric; s_for numeric;
  ally boolean; links jsonb := '[]'::jsonb; t record; tier_n int; n int; k int; i int; d record; got int;
  ttl interval := make_interval(hours => economy_number_or('connections_ttl_hours', 48)::int);
BEGIN
  IF NOT cx_flag('connections_enabled') THEN RETURN 0; END IF;
  SELECT * INTO f FROM flights WHERE id = p_flight;
  IF NOT FOUND OR f.status <> 'COMPLETED' OR f.execution_source <> 'ACARS_AGENT' OR coalesce(f.passengers, 0) <= 0 THEN RETURN 0; END IF;
  con := coalesce(f.divert_state->'contract', f.estimate);
  IF coalesce(con->>'ferry', 'false') = 'true' OR con->>'mission_id' IS NOT NULL OR con ? 'coop_leg_id' THEN RETURN 0; END IF;
  SELECT * INTO c FROM companies WHERE id = f.company_id;
  IF NOT FOUND OR c.is_personal OR c.business_type <> 'AIRLINE' OR c.closed_at IS NOT NULL THEN RETURN 0; END IF;
  hub := f.destination_icao; org := coalesce(f.divert_state->>'original_origin', f.origin_icao);
  IF hub = org OR NOT EXISTS (SELECT 1 FROM cx_hubs(c.id) x WHERE x.icao = hub) THEN RETURN 0; END IF;
  IF EXISTS (SELECT 1 FROM connection_groups WHERE source_flight_id = f.id) THEN RETURN 0; END IF;
  SELECT * INTO o FROM airports WHERE icao = org; SELECT * INTO h FROM airports WHERE icao = hub;
  IF airport_distance_nm(o.lat, o.lon, h.lat, h.lon) < min_nm THEN RETURN 0; END IF;

  -- Zostają w puli minus osoby, które właśnie skończyły przesiadkę (jedna przesiadka na podróż).
  SELECT coalesce(sum(pax), 0) INTO ended FROM connection_boardings WHERE flight_id = f.id AND status = 'DELIVERED';
  stay := least(f.passengers - ended, f.passengers - greatest(0, coalesce(rp_num(f.settlement->'dissolved_passengers'), f.passengers))::int);
  IF stay <= 0 THEN RETURN 0; END IF;
  -- Limit doby liczony pod blokadą huba: dwa równoległe lądowania nie przekroczą go razem.
  PERFORM pg_advisory_xact_lock(hashtext('cx:' || c.id || ':' || hub));
  sat := cx_satisfaction(c.id, hub, now());
  base := economy_number_or('connections_pax_share', 0.7);
  want := floor(stay * (base + (1 - base) * (sat - 50) / 50) + cx_draw(f.id || ':n'))::int;
  room := floor(coalesce(passenger_capacity(hub), 0) * economy_number_or('connections_daily_pool_pct', 0.2))::int
          - coalesce((SELECT sum(pax) FROM connection_groups WHERE hub_company_id = c.id AND hub_icao = hub AND created_at > now() - interval '24 hours'), 0)::int;
  want := least(want, stay, room);
  IF want <= 0 THEN RETURN 0; END IF;

  s_own := economy_number_or('connections_share_own', 0.6);
  s_all := economy_number_or('connections_share_alliance', 0.25);
  s_for := economy_number_or('connections_share_foreign', 0.15);
  ally := cx_flag('alliances_enabled') AND cx_flag('connections_alliance_enabled');
  IF NOT ally THEN s_for := s_for + s_all; s_all := 0; END IF;                 -- sojusze wyłączone: ich część dla innych linii
  IF cx_flag('connections_foreign_enabled') THEN links := cx_foreign_links(c.id, hub); ELSE s_for := 0; END IF;
  direct := NULL;

  FOR t IN SELECT * FROM (VALUES (1, s_own), (2, s_all), (3, s_for)) v(tier, share) ORDER BY 1 LOOP
    tier_n := least(want - made, floor(want * t.share + cx_draw(f.id || ':t' || t.tier))::int);
    CONTINUE WHEN tier_n <= 0;
    n := 0; i := 0; k := NULL; got := 0;
    FOR d IN
      WITH cand AS (
        SELECT x.icao, 'OWN' AS kind, c.id AS company, 1 AS pr FROM cx_hubs(c.id) x WHERE t.tier = 1
        UNION ALL
        SELECT CASE WHEN p.hub_icao = hub THEN p.other_icao ELSE p.hub_icao END, 'ROUTE', c.id, 2 FROM route_pledges p
         WHERE t.tier = 1 AND p.company_id = c.id AND p.status = 'ACTIVE' AND hub IN (p.hub_icao, p.other_icao)
        UNION ALL
        SELECT x.icao, 'ALLIANCE', y.company_id, 3 FROM alliance_memberships m
          JOIN alliance_memberships y ON y.alliance_id = m.alliance_id AND y.left_at IS NULL AND y.company_id <> c.id
          JOIN companies ac ON ac.id = y.company_id AND ac.closed_at IS NULL AND ac.vacation_starts_at IS NULL
          CROSS JOIN LATERAL cx_hubs(y.company_id) x
         WHERE t.tier = 2 AND m.company_id = c.id AND m.left_at IS NULL AND NOT cx_linked(c.id, y.company_id)
        UNION ALL
        SELECT e->>'icao', 'FOREIGN', (e->>'company')::uuid, 4 FROM jsonb_array_elements(links) e
         WHERE t.tier = 3 AND EXISTS (SELECT 1 FROM companies fc JOIN LATERAL cx_hubs(fc.id) fh ON fh.icao = e->>'icao'
                 WHERE fc.id = (e->>'company')::uuid AND fc.closed_at IS NULL AND fc.vacation_starts_at IS NULL)
      ), ok AS (
        SELECT DISTINCT ON (q.icao) q.icao, q.kind, q.company FROM cand q JOIN airports a ON a.icao = q.icao
         WHERE q.icao <> hub AND q.icao <> org
           AND NOT EXISTS (SELECT 1 FROM connection_groups g WHERE g.source_flight_id = f.id AND g.dest_icao = q.icao)
           AND airport_distance_nm(h.lat, h.lon, a.lat, a.lon) >= min_nm
           AND airport_distance_nm(o.lat, o.lon, h.lat, h.lon) + airport_distance_nm(h.lat, h.lon, a.lat, a.lon)
               <= det * airport_distance_nm(o.lat, o.lon, a.lat, a.lon)
           AND (q.pr <> 3 OR cx_fleet_reaches(c.id, q.icao, airport_distance_nm(h.lat, h.lon, a.lat, a.lon)::numeric))
         ORDER BY q.icao, q.pr, q.company
      )
      SELECT ok.*, count(*) OVER () AS total FROM ok ORDER BY md5(f.id::text || ok.icao)
    LOOP
      IF k IS NULL THEN k := least(d.total, greatest(1, ceil(tier_n / 4.0)::int)); END IF;  -- grupy po ok. 4 osoby zamiast pojedynczych
      EXIT WHEN i >= k;
      n := tier_n / k + CASE WHEN i < tier_n % k THEN 1 ELSE 0 END; i := i + 1;
      CONTINUE WHEN n <= 0;
      INSERT INTO connection_groups (hub_company_id, hub_icao, origin_icao, dest_icao, kind, dest_company_id, source_flight_id, pax, pax_left, expires_at)
        VALUES (c.id, hub, org, d.icao, d.kind, d.company, f.id, n, n, now() + ttl) ON CONFLICT (source_flight_id, dest_icao) DO NOTHING;
      GET DIAGNOSTICS got = ROW_COUNT;
      made := made + n * got;
    END LOOP;
  END LOOP;
  RETURN made;
END $$;

-- 6) Dispatch: zabierz czekających hub → cel ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.connections_board() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE g record; seats int := NEW.passengers; n int; mine boolean; allied boolean; own_dest boolean;
BEGIN
  BEGIN
    -- Przy INSERT lot jest jeszcze WEB_MANUAL (ACARS przejmuje go później), więc źródło sprawdza dopiero lądowanie.
    IF NOT cx_flag('connections_enabled') THEN RETURN NULL; END IF;
    IF coalesce(NEW.estimate->>'ferry', 'false') = 'true' OR NEW.estimate->>'mission_id' IS NOT NULL OR NEW.estimate ? 'coop_leg_id' THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM connection_groups WHERE hub_icao = NEW.origin_icao AND dest_icao = NEW.destination_icao AND pax_left > 0 AND expires_at > now()) THEN RETURN NULL; END IF;
    IF EXISTS (SELECT 1 FROM companies WHERE id = NEW.company_id AND is_personal) THEN RETURN NULL; END IF;
    own_dest := EXISTS (SELECT 1 FROM cx_hubs(NEW.company_id) x WHERE x.icao = NEW.destination_icao);
    FOR g IN SELECT * FROM connection_groups WHERE hub_icao = NEW.origin_icao AND dest_icao = NEW.destination_icao
                AND pax_left > 0 AND expires_at > now() ORDER BY expires_at, id FOR UPDATE LOOP
      EXIT WHEN seats <= 0;
      CONTINUE WHEN cx_linked(NEW.company_id, g.hub_company_id);
      n := least(seats, g.pax_left);
      mine := g.hub_company_id = NEW.company_id;
      allied := NOT mine AND cx_allies(NEW.company_id, g.hub_company_id);
      INSERT INTO connection_boardings (flight_id, group_id, company_id, pax, hub_weight, credit_company_id)
        VALUES (NEW.id, g.id, NEW.company_id, n, CASE WHEN mine OR allied THEN 1 ELSE economy_number_or('connections_foreign_credit', 0.5) END,
                CASE WHEN NOT mine AND own_dest THEN NEW.company_id WHEN g.kind = 'ALLIANCE' AND cx_allies(g.hub_company_id, g.dest_company_id) THEN g.dest_company_id END);
      UPDATE connection_groups SET pax_left = pax_left - n WHERE id = g.id;
      seats := seats - n;
    END LOOP;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'connections_board(%): %', NEW.id, SQLERRM;                   -- nigdy nie blokuje dispatchu
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS zz_connections_board ON public.flights;
CREATE TRIGGER zz_connections_board AFTER INSERT ON public.flights
  FOR EACH ROW WHEN (NEW.passengers > 0) EXECUTE FUNCTION public.connections_board();

-- 7) Koniec lotu: zalicz / zwróć / zakończ, potem ewentualnie utwórz nowe przesiadki ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.connections_flight_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE b record; res text;
BEGIN
  BEGIN
    FOR b IN SELECT x.flight_id, x.group_id, x.pax, g.dest_icao, g.voided FROM connection_boardings x JOIN connection_groups g ON g.id = x.group_id
              WHERE x.flight_id = NEW.id AND x.status = 'ABOARD' ORDER BY g.expires_at, g.id FOR UPDATE OF g, x LOOP
      res := CASE WHEN NEW.status = 'CANCELLED' THEN 'RETURNED'
                  WHEN NEW.status = 'COMPLETED' AND NEW.execution_source = 'ACARS_AGENT' AND NEW.destination_icao = b.dest_icao THEN 'DELIVERED' ELSE 'LOST' END;
      UPDATE connection_boardings SET status = res, resolved_at = now() WHERE flight_id = b.flight_id AND group_id = b.group_id;
      IF res = 'RETURNED' AND NOT b.voided THEN UPDATE connection_groups SET pax_left = pax_left + b.pax WHERE id = b.group_id; END IF;
    END LOOP;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'connections_flight_status(%): %', NEW.id, SQLERRM;           -- nigdy nie blokuje rozliczenia
  END;
  IF NEW.status = 'COMPLETED' THEN
    BEGIN
      PERFORM cx_create(NEW.id);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'cx_create(%): %', NEW.id, SQLERRM;
    END;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS zz_connections_status ON public.flights;
CREATE TRIGGER zz_connections_status AFTER UPDATE OF status ON public.flights
  FOR EACH ROW WHEN (NEW.passengers > 0 AND NEW.status IN ('COMPLETED','CANCELLED','ABANDONED') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.connections_flight_status();

-- 8) PIREP review cofnął lot: zaliczenia wypadają z wyniku, a czekające jeszcze grupy z tego lotu znikają ---------------------------------
CREATE OR REPLACE FUNCTION public.connections_clawback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE fid uuid;
BEGIN
  BEGIN
    fid := substring(NEW.idempotency_key FROM '^flight:([0-9a-fA-F-]{36}):CLAWBACK$')::uuid;
    IF fid IS NULL THEN RETURN NULL; END IF;
    UPDATE connection_boardings SET status = 'VOIDED' WHERE flight_id = fid AND status = 'DELIVERED';
    UPDATE connection_groups SET voided = true, pax_left = 0 WHERE source_flight_id = fid AND NOT voided;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'connections_clawback: %', SQLERRM;
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS connections_clawback ON public.company_ledger;
CREATE TRIGGER connections_clawback AFTER INSERT ON public.company_ledger
  FOR EACH ROW WHEN (NEW.entry_type = 'FLIGHT_CLAWBACK') EXECUTE FUNCTION public.connections_clawback();

-- 9) Cron: urlopy, tygodniowa reputacja (od wtorku, po rozliczeniu Scheduled Routes) i sprzątanie ------------------------------------------
CREATE OR REPLACE FUNCTION public.connections_tick() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE wk date := rp_week(now()) - 7; r record; a numeric; d numeric; used numeric; hubs int := 0; cleaned int := 0;
  cap numeric := economy_number_or('route_pledge_rep_week_cap', 3);
  rep_on boolean := coalesce((SELECT value = 'true'::jsonb FROM economy_config WHERE key = 'reputation_enabled'), true);
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('connections_tick')) THEN RETURN jsonb_build_object('busy', true); END IF;
  UPDATE connection_groups g SET ignored = true FROM companies c
   WHERE c.id = g.hub_company_id AND c.vacation_starts_at IS NOT NULL AND g.expires_at > c.vacation_starts_at AND g.pax_left > 0 AND NOT g.ignored;
  IF cx_flag('connections_enabled') AND now() >= rp_week_end(wk) + interval '24 hours' THEN
    FOR r IN SELECT q.company_id, q.icao FROM (
               SELECT g.hub_company_id AS company_id, g.hub_icao AS icao FROM connection_groups g WHERE g.expires_at > rp_week_end(wk) - interval '45 days'
               UNION
               SELECT b.credit_company_id, g.dest_icao FROM connection_boardings b JOIN connection_groups g ON g.id = b.group_id
                WHERE b.credit_company_id IS NOT NULL AND b.status = 'DELIVERED' AND b.resolved_at > rp_week_end(wk) - interval '45 days'
             ) q JOIN companies c ON c.id = q.company_id AND c.closed_at IS NULL AND c.vacation_starts_at IS NULL
              WHERE NOT EXISTS (SELECT 1 FROM connection_hub_weeks w WHERE w.company_id = q.company_id AND w.hub_icao = q.icao AND w.week_start = wk)
                AND EXISTS (SELECT 1 FROM cx_hubs(q.company_id) x WHERE x.icao = q.icao)
              ORDER BY 1, 2 LOOP
      SELECT avg(cx_satisfaction(r.company_id, r.icao, (wk + s)::timestamp AT TIME ZONE 'UTC')) INTO a FROM generate_series(1, 7) s;
      d := CASE WHEN a >= economy_number_or('connections_rep_high_avg', 85) THEN economy_number_or('connections_rep_high', 0.5)
                WHEN a >= economy_number_or('connections_rep_low_avg', 70) THEN economy_number_or('connections_rep_low', 0.25) ELSE 0 END;
      IF NOT rep_on THEN d := 0; END IF;
      PERFORM 1 FROM companies WHERE id = r.company_id FOR UPDATE;
      SELECT coalesce((SELECT sum(rep_delta) FROM route_pledge_weeks WHERE company_id = r.company_id AND week_start = wk), 0)
           + coalesce((SELECT sum(rep_delta) FROM connection_hub_weeks WHERE company_id = r.company_id AND week_start = wk), 0) INTO used;
      d := greatest(0, least(d, cap - used));
      INSERT INTO connection_hub_weeks (company_id, hub_icao, week_start, avg_sat, rep_delta) VALUES (r.company_id, r.icao, wk, a, d) ON CONFLICT DO NOTHING;
      IF FOUND THEN
        hubs := hubs + 1;
        IF d > 0 THEN UPDATE company_reputation SET score = least(100, score + d), updated_at = now() WHERE company_id = r.company_id; END IF;
      END IF;
    END LOOP;
  END IF;
  DELETE FROM connection_groups g WHERE g.expires_at < now() - interval '60 days'
     AND NOT EXISTS (SELECT 1 FROM connection_boardings b WHERE b.group_id = g.id AND b.status = 'ABOARD');
  GET DIAGNOSTICS cleaned = ROW_COUNT;
  DELETE FROM connection_links WHERE week_start < rp_week(now()) - 14;
  RETURN jsonb_build_object('hubs', hubs, 'cleaned', cleaned);
END $$;

-- 10) RPC gracza (tylko odczyt) ---------------------------------------------------------------------------------------------------------------
-- Jeden odczyt dla dashboardu, radaru i Dispatch (cache 10 min w przeglądarce, bez pollingu).
CREATE OR REPLACE FUNCTION public.my_connections() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; hubs jsonb; res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  c := rp_my_airline();
  IF c.id IS NULL OR NOT cx_flag('connections_enabled') THEN
    RETURN jsonb_build_object('enabled', cx_flag('connections_enabled'), 'eligible', c.id IS NOT NULL, 'hubs', '[]'::jsonb, 'rows', '[]'::jsonb);
  END IF;
  WITH mine AS MATERIALIZED (SELECT x.icao FROM cx_hubs(c.id) x),
  live AS MATERIALIZED (
    SELECT g.* FROM connection_groups g WHERE g.pax_left > 0 AND g.expires_at > now()
       AND (g.hub_icao IN (SELECT icao FROM mine) OR g.dest_icao IN (SELECT icao FROM mine))
       AND NOT cx_linked(c.id, g.hub_company_id)
  ), pairs AS (
    SELECT l.hub_icao, l.dest_icao, sum(l.pax_left)::int AS pax, min(l.expires_at) AS expires_at,
           bool_or(l.hub_company_id = c.id) AS mine,
           (array_agg(l.kind ORDER BY (l.hub_company_id = c.id) DESC, l.expires_at))[1] AS kind,
           (array_agg(CASE WHEN l.hub_company_id = c.id THEN l.dest_company_id ELSE l.hub_company_id END ORDER BY (l.hub_company_id = c.id) DESC, l.expires_at))[1] AS other
      FROM live l GROUP BY l.hub_icao, l.dest_icao
    HAVING bool_or(l.hub_company_id = c.id) OR l.dest_icao IN (SELECT icao FROM mine)
     ORDER BY min(l.expires_at) LIMIT 60
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('from', p.hub_icao, 'to', p.dest_icao, 'pax', p.pax, 'expires_at', p.expires_at,
           'kind', CASE WHEN p.mine THEN p.kind ELSE 'PICKUP' END,
           'airline', CASE WHEN o.id <> c.id THEN o.name END, 'ally', CASE WHEN o.id <> c.id THEN cx_allies(c.id, o.id) ELSE false END,
           'flight_number', (SELECT rp.flight_number FROM route_pledges rp WHERE rp.company_id = c.id AND rp.status = 'ACTIVE'
                               AND rp.airport_a = least(p.hub_icao, p.dest_icao) AND rp.airport_b = greatest(p.hub_icao, p.dest_icao))
         ) ORDER BY p.expires_at), '[]'::jsonb)
    INTO res FROM pairs p LEFT JOIN companies o ON o.id = p.other;
  SELECT coalesce(jsonb_agg(jsonb_build_object('icao', m.icao, 'satisfaction', cx_satisfaction(c.id, m.icao, now()),
           'week_ago', cx_satisfaction(c.id, m.icao, now() - interval '7 days'),
           'waiting', coalesce((SELECT sum((e->>'pax')::int) FROM jsonb_array_elements(res) e WHERE e->>'from' = m.icao), 0)) ORDER BY m.icao), '[]'::jsonb)
    INTO hubs FROM cx_hubs(c.id) m;
  RETURN jsonb_build_object('enabled', true, 'eligible', true, 'hubs', hubs, 'rows', res,
    'ttl_hours', economy_number_or('connections_ttl_hours', 48), 'server_time', floor(extract(epoch FROM clock_timestamp()) * 1000));
END $$;

-- Szczegóły jednego lotu: potwierdzenie dispatchu i Debrief (czytane po otwarciu).
CREATE OR REPLACE FUNCTION public.flight_connections(p_flight uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE f record; boarded jsonb; created jsonb; onward int; sat jsonb;
BEGIN
  SELECT x.id, x.company_id, x.passengers, x.status, x.origin_icao, x.destination_icao, x.completed_at, rp_num(x.settlement->'dissolved_passengers') AS gone INTO f
    FROM flights x JOIN companies c ON c.id = x.company_id WHERE x.id = p_flight AND (c.user_id = auth.uid() OR x.pilot_id = auth.uid());
  IF NOT FOUND THEN RAISE EXCEPTION 'Flight not found' USING ERRCODE = '42501'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('from', q.origin_icao, 'pax', q.pax, 'status', q.status) ORDER BY q.pax DESC, q.origin_icao), '[]'::jsonb) INTO boarded
    FROM (SELECT g.origin_icao, b.status, sum(b.pax)::int AS pax FROM connection_boardings b JOIN connection_groups g ON g.id = b.group_id
           WHERE b.flight_id = f.id GROUP BY 1, 2) q;
  SELECT coalesce(jsonb_agg(jsonb_build_object('to', g.dest_icao, 'pax', g.pax, 'kind', g.kind,
           'airline', CASE WHEN o.id <> f.company_id THEN o.name END,
           'flight_number', (SELECT rp.flight_number FROM route_pledges rp WHERE rp.company_id = f.company_id AND rp.status = 'ACTIVE'
                               AND rp.airport_a = least(g.hub_icao, g.dest_icao) AND rp.airport_b = greatest(g.hub_icao, g.dest_icao)),
           'waiting', (SELECT coalesce(sum(w.pax_left), 0) FROM connection_groups w WHERE w.hub_icao = g.hub_icao AND w.dest_icao = g.dest_icao AND w.pax_left > 0
                         AND w.expires_at > now() AND NOT cx_linked(f.company_id, w.hub_company_id))) ORDER BY g.pax DESC, g.dest_icao), '[]'::jsonb),
         coalesce(sum(g.pax), 0)::int INTO created, onward
    FROM connection_groups g LEFT JOIN companies o ON o.id = g.dest_company_id WHERE g.source_flight_id = f.id AND NOT g.voided;
  SELECT coalesce(jsonb_agg(jsonb_build_object('icao', h.icao, 'before', cx_satisfaction(f.company_id, h.icao, f.completed_at - interval '1 microsecond'),
           'after', cx_satisfaction(f.company_id, h.icao, f.completed_at)) ORDER BY h.icao), '[]'::jsonb) INTO sat
    FROM (SELECT DISTINCT CASE WHEN g.hub_company_id = f.company_id THEN g.hub_icao ELSE g.dest_icao END AS icao
            FROM connection_boardings b JOIN connection_groups g ON g.id = b.group_id
           WHERE b.flight_id = f.id AND b.status = 'DELIVERED' AND (g.hub_company_id = f.company_id OR b.credit_company_id = f.company_id)) h;
  RETURN jsonb_build_object('landed', f.passengers, 'finished', f.gone, 'pool', greatest(0, f.passengers - coalesce(f.gone, 0) - onward),
    'onward', onward, 'boarded', boarded, 'created', created, 'satisfaction', sat, 'ttl_hours', economy_number_or('connections_ttl_hours', 48));
END $$;

-- 11) Dobowy wydruk ACARS (CR-120): dodatkowy klucz 'connections' w tej samej odpowiedzi --------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cx_daily_report(p_company uuid, p_hub text, p_from timestamptz, p_to timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE arrived int; own int; missed int; took jsonb;
BEGIN
  IF NOT cx_flag('connections_enabled') THEN RETURN NULL; END IF;
  SELECT coalesce(sum(pax) FILTER (WHERE created_at >= p_from AND created_at < p_to), 0)::int,
         coalesce(sum(pax_left) FILTER (WHERE expires_at >= p_from AND expires_at < p_to AND NOT ignored), 0)::int INTO arrived, missed
    FROM connection_groups WHERE hub_company_id = p_company AND hub_icao = p_hub AND expires_at >= p_from AND NOT voided;
  WITH d AS (
    SELECT b.company_id, g.dest_icao, sum(b.pax)::int AS pax FROM connection_groups g JOIN connection_boardings b ON b.group_id = g.id
     WHERE g.hub_company_id = p_company AND g.hub_icao = p_hub AND g.expires_at > p_from - interval '7 days'
       AND b.status = 'DELIVERED' AND b.resolved_at >= p_from AND b.resolved_at < p_to GROUP BY 1, 2
  ), o AS (
    SELECT c.name, d.dest_icao, d.pax, cx_allies(p_company, d.company_id) AS ally FROM d JOIN companies c ON c.id = d.company_id
     WHERE d.company_id <> p_company ORDER BY d.pax DESC, c.name, d.dest_icao LIMIT 5
  )
  SELECT (SELECT coalesce(sum(pax), 0)::int FROM d WHERE company_id = p_company),
         (SELECT coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'to', o.dest_icao, 'pax', o.pax, 'ally', o.ally) ORDER BY o.pax DESC, o.name, o.dest_icao), '[]'::jsonb) FROM o)
    INTO own, took;
  IF arrived = 0 AND own = 0 AND missed = 0 AND took = '[]'::jsonb THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('arrived', arrived, 'own', own, 'took', took, 'missed', missed,
    'satisfaction', cx_satisfaction(p_company, p_hub, p_to), 'before', cx_satisfaction(p_company, p_hub, p_from));
END $$;

DO $patch$
DECLARE d text; a text := '''uplift'', coalesce(u.lines, ''[]''::jsonb))';
BEGIN
  d := pg_get_functiondef('public.acars_daily_report(uuid)'::regprocedure);
  IF position('cx_daily_report' IN d) > 0 THEN RETURN; END IF;
  IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'CR-128: anchor not found in acars_daily_report'; END IF;
  EXECUTE replace(d, a, '''uplift'', coalesce(u.lines, ''[]''::jsonb), ''connections'', cx_daily_report(p_company, a.icao, day0, day1))');
END $patch$;

-- 12) Uprawnienia ---------------------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.cx_flag(text), public.cx_hubs(uuid), public.cx_linked(uuid,uuid), public.cx_allies(uuid,uuid), public.cx_draw(text),
  public.cx_fleet_reaches(uuid,text,numeric), public.cx_satisfaction(uuid,text,timestamptz), public.cx_foreign_links(uuid,text), public.cx_create(uuid),
  public.connections_board(), public.connections_flight_status(), public.connections_clawback(), public.connections_tick(),
  public.cx_daily_report(uuid,text,timestamptz,timestamptz), public.my_connections(), public.flight_connections(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.my_connections(), public.flight_connections(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.connections_tick() TO service_role;

-- 13) Cron co 6 godzin. Powtórne uruchomienie migracji nie dubluje zadania.
DO $$ BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'smoothsky-connections';
  PERFORM cron.schedule('smoothsky-connections', '23 */6 * * *', 'SELECT public.connections_tick()');
END $$;

COMMIT;
NOTIFY pgrst, 'reload schema';

-- Kontrola (tylko odczyt)
SELECT key, value FROM public.economy_config WHERE key LIKE 'connections\_%' ORDER BY key;
SELECT jobname, schedule FROM cron.job WHERE jobname = 'smoothsky-connections';
