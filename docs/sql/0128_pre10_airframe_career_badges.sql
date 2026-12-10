-- 0128 · Krok 1 przed 1.0: historia egzemplarza, karta kariery pilota, odznaki lig w Dossier
-- Ręczna, powtarzalna migracja (PROD; DEV w Lovable Cloud wyłączony). Jedna transakcja: jeśli którakolwiek kotwica
-- nie pasuje, nic się nie zmienia. Kolejność wdrożenia: ten plik na PROD → frontend na GitHub main.
--
-- Zakres (decyzje Maćka z 10.12.2026):
--   * public.flight_career_facts — wąska tabela faktów (bez JSONB), jeden wiersz na rozliczony lot (status COMPLETED).
--     Zasilana odroczonym constraint triggerem przy COMMIT, więc widzi ostateczny settlement (landing_rate_fpm
--     z passenger_landing_tip()). Nie zmienia żadnej funkcji rozliczenia, ACARS ani ledgera.
--   * Godziny, loty i dystans: wszystkie rozliczone loty. V/S, oceny lądowań, kraje, lotniska i najdłuższa noga:
--     tylko execution_source = 'ACARS_AGENT', |vs| >= 5 fpm (glitch), |vs| <= 5000 fpm (zakres walidatora ACARS).
--   * Ocena lądowania zamrożona w chwili ingestu: BUTTER <= operating_rules.butter_landing_max_fpm,
--     SMOOTH <= smooth_landing_max_fpm, HARD > economy_config.spot_rental_hard_landing_fpm, pomiędzy NORMAL.
--     Późniejsza zmiana progów w adminie nie przepisuje historii. Backfill starych lotów według dzisiejszych progów.
--   * aircraft_finance(uuid): łatka kotwicowa (po CR-48) — 'flights' liczone z faktów + nowy klucz 'history'
--     (since_new anonimowo dla całego płatowca; in_fleet, grades i 5 ostatnich lotów tylko obecnego właściciela).
--   * get_public_company_profile(text): łatka kotwicowa — 'league_badges' (TOP-3 z gotowego snapshotu CR-41),
--     'butter_tiers', 'leagues_as_of'. Tylko odczyt snapshotu, bez refresh_specialization_leagues().
--   * get_my_pilot_career(): jedyny nowy endpoint (tylko /profile i jednorazowo po przylocie), filtr auth.uid().
--   * Indeks flights(aircraft_id) dla podzapytania referencji ledgera w aircraft_finance (dziś bez indeksu dla
--     lotów innych niż COMPLETED).
-- Nie zmienia: zamrożonych wycen, rozliczonych lotów (flights.settlement / estimate), ledgera, sald, ACARS, lig CR-41.
--
-- Rollback (gdyby był potrzebny):
--   DROP TRIGGER IF EXISTS flights_career_fact ON public.flights;
--   DROP FUNCTION IF EXISTS public.get_my_pilot_career(), public.flight_career_trigger(), public.flight_career_upsert(uuid),
--     public.aircraft_career_history(public.fleet_aircraft), public.flight_career_grade(numeric);
--   DROP TABLE IF EXISTS public.flight_career_facts;
--   + przywrócenie aircraft_finance / get_public_company_profile z definicji sprzed 0128 (pg_get_functiondef przed wdrożeniem).

BEGIN;

-- 1) Tabela faktów ------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.flight_career_facts (
  flight_id        uuid PRIMARY KEY REFERENCES public.flights(id) ON DELETE CASCADE,
  operator_id      uuid,                    -- faktyczny pilot: flights.operator_id → pilot_id → właściciel firmy
  company_id       uuid NOT NULL,
  aircraft_id      uuid NOT NULL,
  aircraft_type_id text,
  completed_at     timestamptz NOT NULL,
  origin_icao      text NOT NULL,
  dest_icao        text NOT NULL,
  flight_number    text,
  minutes          integer NOT NULL DEFAULT 0,
  distance_nm      integer NOT NULL DEFAULT 0,
  is_acars         boolean NOT NULL,
  landing_vs_abs   smallint,                -- tylko ACARS, 5…5000 fpm, inaczej NULL
  landing_grade    text CHECK (landing_grade IN ('BUTTER','SMOOTH','NORMAL','HARD')),
  origin_country   text,
  dest_country     text,
  ingested_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS flight_career_facts_aircraft ON public.flight_career_facts (aircraft_id, completed_at DESC);
CREATE INDEX IF NOT EXISTS flight_career_facts_operator ON public.flight_career_facts (operator_id, completed_at DESC);
CREATE INDEX IF NOT EXISTS flights_aircraft_all ON public.flights (aircraft_id);

-- Tabela tylko serwerowa: brak polityk dla graczy, odczyt wyłącznie przez funkcje SECURITY DEFINER.
ALTER TABLE public.flight_career_facts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.flight_career_facts FROM PUBLIC, anon, authenticated;

-- 2) Ocena lądowania (progi z bazy, bez stałych w kodzie) ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.flight_career_grade(p_vs numeric) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN p_vs IS NULL THEN NULL
    WHEN p_vs <= r.butter_landing_max_fpm THEN 'BUTTER'
    WHEN p_vs <= r.smooth_landing_max_fpm THEN 'SMOOTH'
    WHEN p_vs > public.economy_number_or('spot_rental_hard_landing_fpm', 600) THEN 'HARD'
    ELSE 'NORMAL' END
  FROM public.operating_rules r WHERE r.singleton
$$;

-- 3) Ingest: jeden lot (trigger) albo wszystkie brakujące (backfill). Idempotentny: ON CONFLICT DO NOTHING. --------------
CREATE OR REPLACE FUNCTION public.flight_career_upsert(p_flight uuid DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  INSERT INTO public.flight_career_facts AS cf (
    flight_id, operator_id, company_id, aircraft_id, aircraft_type_id, completed_at, origin_icao, dest_icao, flight_number,
    minutes, distance_nm, is_acars, landing_vs_abs, landing_grade, origin_country, dest_country)
  SELECT f.id, coalesce(f.operator_id, f.pilot_id, c.user_id), f.company_id, f.aircraft_id, fa.aircraft_type_id,
         f.completed_at, f.origin_icao, f.destination_icao, f.flight_number,
         round(greatest(coalesce(public.specialization_jnum(f.settlement->'minutes'), f.estimated_minutes, 0), 0))::integer,
         round(greatest(coalesce(public.specialization_jnum(f.settlement->'distance_nm'), f.distance_nm, 0), 0))::integer,
         acars, vs::smallint, public.flight_career_grade(vs), oa.country, da.country
    FROM public.flights f
    JOIN public.companies c ON c.id = f.company_id
    LEFT JOIN public.fleet_aircraft fa ON fa.id = f.aircraft_id
    LEFT JOIN public.airports oa ON oa.icao = f.origin_icao
    LEFT JOIN public.airports da ON da.icao = f.destination_icao
    CROSS JOIN LATERAL (SELECT f.execution_source = 'ACARS_AGENT' AS acars) a
    CROSS JOIN LATERAL (SELECT CASE WHEN a.acars THEN round(abs(coalesce(
        public.specialization_jnum(f.settlement->'landing_rate_fpm'),
        public.specialization_jnum(f.telemetry->'landing_rate_fpm'),
        public.specialization_jnum(f.telemetry->'pirep'->'landing_rate_fpm')))) END AS raw) r
    CROSS JOIN LATERAL (SELECT CASE WHEN r.raw BETWEEN 5 AND 5000 THEN r.raw END AS vs) v
   WHERE f.status = 'COMPLETED' AND f.completed_at IS NOT NULL
     AND (p_flight IS NULL OR f.id = p_flight)
     AND (p_flight IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.flight_career_facts x WHERE x.flight_id = f.id))
  ON CONFLICT (flight_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- 4) Odroczony trigger: odpala się przy COMMIT transakcji rozliczenia, czyta wiersz ponownie (ostateczny settlement).
--    Błąd ingestu nigdy nie blokuje rozliczenia lotu (WARNING + brak faktu; ponowne uruchomienie backfillu go uzupełni).
CREATE OR REPLACE FUNCTION public.flight_career_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  BEGIN
    PERFORM public.flight_career_upsert(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'flight_career_upsert(%) failed: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS flights_career_fact ON public.flights;
CREATE CONSTRAINT TRIGGER flights_career_fact
  AFTER UPDATE OF status ON public.flights
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status = 'COMPLETED' AND OLD.status IS DISTINCT FROM 'COMPLETED')
  EXECUTE FUNCTION public.flight_career_trigger();

-- 5) Historia egzemplarza (wywoływana tylko z aircraft_finance, które sprawdza właściciela) ----------------------------
CREATE OR REPLACE FUNCTION public.aircraft_career_history(f public.fleet_aircraft) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH since AS (SELECT coalesce(f.acquired_at, f.leased_at, '-infinity'::timestamptz) AS t),
  mine AS (
    SELECT x.* FROM public.flight_career_facts x, since
     WHERE x.aircraft_id = f.id AND x.company_id = f.company_id AND x.completed_at >= since.t
  )
  SELECT jsonb_build_object(
    'since_new', (SELECT jsonb_build_object(
        'hours', round(coalesce(f.airframe_hours, 0), 1),
        'landings', count(*),
        'acars_landings', count(*) FILTER (WHERE is_acars),
        'best_vs', min(landing_vs_abs),
        'avg_vs', round(avg(landing_vs_abs)),
        'countries', (SELECT count(DISTINCT c) FROM public.flight_career_facts y
                        CROSS JOIN LATERAL (VALUES (y.origin_country), (y.dest_country)) u(c)
                       WHERE y.aircraft_id = f.id AND y.is_acars AND c IS NOT NULL))
      FROM public.flight_career_facts WHERE aircraft_id = f.id),
    'in_fleet', (SELECT jsonb_build_object(
        'since', (SELECT CASE WHEN t = '-infinity' THEN NULL ELSE t END FROM since),
        'flights', count(*),
        'hours', round(coalesce(sum(minutes), 0) / 60.0, 1),
        'distance_nm', coalesce(sum(distance_nm), 0),
        'best_vs', min(landing_vs_abs),
        'avg_vs', round(avg(landing_vs_abs)))
      FROM mine),
    'grades', (SELECT jsonb_build_object(
        'butter', count(*) FILTER (WHERE landing_grade = 'BUTTER'),
        'smooth', count(*) FILTER (WHERE landing_grade = 'SMOOTH'),
        'normal', count(*) FILTER (WHERE landing_grade = 'NORMAL'),
        'hard',   count(*) FILTER (WHERE landing_grade = 'HARD'))
      FROM mine),
    'recent', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'flight_number', r.flight_number, 'origin', r.origin_icao, 'destination', r.dest_icao,
        'completed_at', r.completed_at, 'minutes', r.minutes, 'distance_nm', r.distance_nm,
        'landing_vs', r.landing_vs_abs, 'grade', r.landing_grade) ORDER BY r.completed_at DESC)
      FROM (SELECT * FROM mine ORDER BY completed_at DESC LIMIT 5) r), '[]'::jsonb))
$$;

-- 6) Karta kariery pilota: tylko własne loty (auth.uid()) ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_pilot_career() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH me AS (SELECT auth.uid() AS uid),
  facts AS (SELECT x.* FROM public.flight_career_facts x, me WHERE me.uid IS NOT NULL AND x.operator_id = me.uid)
  SELECT CASE WHEN (SELECT uid FROM me) IS NULL THEN NULL ELSE jsonb_build_object(
    'flights', (SELECT count(*) FROM facts),
    'acars_flights', (SELECT count(*) FROM facts WHERE is_acars),
    'hours', (SELECT round(coalesce(sum(minutes), 0) / 60.0, 1) FROM facts),
    'distance_nm', (SELECT coalesce(sum(distance_nm), 0) FROM facts),
    'countries', (SELECT count(DISTINCT c) FROM facts CROSS JOIN LATERAL (VALUES (origin_country), (dest_country)) u(c)
                   WHERE is_acars AND c IS NOT NULL),
    'airports', (SELECT count(DISTINCT a) FROM facts CROSS JOIN LATERAL (VALUES (origin_icao), (dest_icao)) u(a) WHERE is_acars),
    'avg_vs', (SELECT round(avg(landing_vs_abs)) FROM facts),
    'best_vs', (SELECT min(landing_vs_abs) FROM facts),
    'grades', (SELECT jsonb_build_object(
        'butter', count(*) FILTER (WHERE landing_grade = 'BUTTER'),
        'smooth', count(*) FILTER (WHERE landing_grade = 'SMOOTH'),
        'normal', count(*) FILTER (WHERE landing_grade = 'NORMAL'),
        'hard',   count(*) FILTER (WHERE landing_grade = 'HARD')) FROM facts),
    'favourite_type', (SELECT jsonb_build_object('id', t.id, 'name', t.manufacturer || ' ' || t.model, 'hours', round(s.m / 60.0, 1))
        FROM (SELECT aircraft_type_id, sum(minutes) m FROM facts WHERE aircraft_type_id IS NOT NULL
               GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 1) s JOIN public.aircraft_types t ON t.id = s.aircraft_type_id),
    'longest_leg', (SELECT jsonb_build_object('origin', origin_icao, 'destination', dest_icao, 'distance_nm', distance_nm)
        FROM facts WHERE is_acars ORDER BY distance_nm DESC, completed_at DESC LIMIT 1),
    'last', (SELECT jsonb_build_object('flight_id', flight_id, 'flight_number', flight_number, 'origin', origin_icao,
        'destination', dest_icao, 'landing_vs', landing_vs_abs, 'grade', landing_grade, 'completed_at', completed_at)
        FROM facts ORDER BY completed_at DESC LIMIT 1)) END
$$;

REVOKE ALL ON FUNCTION public.flight_career_grade(numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.flight_career_upsert(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.flight_career_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.aircraft_career_history(public.fleet_aircraft) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_pilot_career() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_pilot_career() TO authenticated;

-- 7) Łatki kotwicowe istniejących RPC (powtarzalne: znacznik /*P10:…*/ pomija już nałożoną łatkę) ----------------------
CREATE OR REPLACE FUNCTION pg_temp.p10_patch(p_fn text, p_marker text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*P10:' || p_marker || '*/' IN d) > 0 THEN RETURN; END IF;
  IF position(p_old IN d) = 0 THEN RAISE EXCEPTION 'P10: anchor % not found in %', p_marker, p_fn; END IF;
  IF position(p_old IN substr(d, position(p_old IN d) + length(p_old))) > 0 THEN
    RAISE EXCEPTION 'P10: anchor % is not unique in %', p_marker, p_fn; END IF;
  EXECUTE replace(d, p_old, p_new || '/*P10:' || p_marker || '*/');
END $$;

-- 7a) aircraft_finance: licznik lotów z faktów + historia egzemplarza (ten sam request co dziś)
SELECT pg_temp.p10_patch('public.aircraft_finance(uuid)', 'history',
  '''flights'',(SELECT count(*) FROM flights WHERE aircraft_id=f.id AND status=''COMPLETED'')',
  '''flights'',(SELECT count(*) FROM flight_career_facts WHERE aircraft_id=f.id),''history'',public.aircraft_career_history(f)');

-- 7b) get_public_company_profile: odznaki TOP-3 z gotowego snapshotu CR-41 (bez przebudowy lig)
SELECT pg_temp.p10_patch('public.get_public_company_profile(text)', 'badges',
  '''flights'', coalesce((SELECT jsonb_agg(x ORDER BY x->>''date'' DESC)',
  '''league_badges'', coalesce((SELECT jsonb_agg(jsonb_build_object(''league'', lr.league, ''rank'', lr.rank) ORDER BY lr.rank, lr.league)
      FROM specialization_league_ranks lr WHERE lr.company_id = c.id AND lr.rank <= 3), ''[]''),
    ''butter_tiers'', coalesce((SELECT jsonb_agg(bt.tier ORDER BY bt.tier) FROM specialization_butter_tiers bt WHERE bt.company_id = c.id), ''[]''),
    ''leagues_as_of'', (SELECT ls.refreshed_at FROM specialization_league_state ls WHERE ls.id),
    ''flights'', coalesce((SELECT jsonb_agg(x ORDER BY x->>''date'' DESC)');

CREATE INDEX IF NOT EXISTS specialization_league_ranks_company_top
  ON public.specialization_league_ranks (company_id) WHERE rank <= 3;

-- 8) Backfill (jednorazowo, po stronie serwera; ponowne uruchomienie dopisuje tylko brakujące) ------------------------
SELECT public.flight_career_upsert(NULL);

COMMIT;

-- Post-check (tylko odczyt). Oczekiwane: missing_facts = 0, patched = 2, trigger = 1, anon_exec = false.
-- SELECT (SELECT count(*) FROM public.flights f WHERE f.status = 'COMPLETED' AND f.completed_at IS NOT NULL
--           AND NOT EXISTS (SELECT 1 FROM public.flight_career_facts x WHERE x.flight_id = f.id)) AS missing_facts,
--        (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%/*P10:%') AS patched,
--        (SELECT count(*) FROM pg_trigger WHERE tgname = 'flights_career_fact') AS trigger,
--        has_function_privilege('anon', 'public.get_my_pilot_career()', 'EXECUTE') AS anon_exec,
--        (SELECT jsonb_object_agg(coalesce(landing_grade, 'none'), n) FROM (SELECT landing_grade, count(*) n
--           FROM public.flight_career_facts GROUP BY 1) g) AS grades;
