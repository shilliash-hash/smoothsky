-- 0192 · CR-97 Freelancer career: one-person company, private aircraft next to it, conversion to an airline
-- Ręczna, powtarzalna migracja (DEV → PROD). Jedna transakcja: jeśli kotwica nie pasuje, nic się nie zmienia.
-- Wymaga: 0143 (CR-58), 0146, 0168, 0172, 0182, 0187 (CR-92), 0191 (CR-96) i CR-30 (urlop).
-- Freelancer = zwykła firma w tym samym silniku (companies.business_type = 'FREELANCER'), właściciel zostaje PILOT_ONLY.
--   Te same wyceny, dispatch, rozliczenia i misje. Limity pilnują triggery na tabelach, a nie pojedyncze RPC.
-- Prywatny samolot = istniejąca ukryta firma is_personal. Dotąd UNIQUE(user_id) nie pozwalał mieć jej obok zwykłej firmy.
--   Funkcje, które brały „firmę gracza” po user_id, biorą teraz firmę samolotu / lotu albo my_company_id().
-- Włącznik: economy_config.freelancer_enabled (startuje jako false). Po samej migracji gracze nie widzą różnicy.
-- Nie zmienia: zamrożonych wycen, rozliczonych lotów, istniejących wpisów ledger, stawek, klienta ACARS.
-- ROLLBACK funkcjonalny: UPDATE economy_config SET value='false' WHERE key='freelancer_enabled' (istniejące kariery działają dalej).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 0) Kontrola wymagań -----------------------------------------------------------------------------------------------------------
DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['settle_company_vacation(uuid)','act_as(uuid)','pilot_post(uuid,text,numeric,text)','company_post(uuid,text,text,text,numeric,text,text,text)',
    'economy_number(text)','economy_number_or(text,numeric)','hub_dev_stamp()','leaderboards_mark_stale()','spot_rental_delivery_zone(uuid,text)'] LOOP
    IF to_regprocedure('public.' || fn) IS NULL THEN RAISE EXCEPTION 'CR97: missing function %', fn; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.companies WHERE NOT is_personal GROUP BY user_id HAVING count(*) > 1)
     OR EXISTS (SELECT 1 FROM public.companies WHERE is_personal GROUP BY user_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'CR97: a user already has two companies of the same kind'; END IF;
END $$;

-- 1) Kolumny, indeksy ----------------------------------------------------------------------------------------------------------
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS business_type text NOT NULL DEFAULT 'AIRLINE';
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS freelancer_icao text REFERENCES public.airports(icao);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'companies_business_type_check' AND conrelid = 'public.companies'::regclass) THEN
    ALTER TABLE public.companies ADD CONSTRAINT companies_business_type_check
      CHECK (business_type IN ('AIRLINE','FREELANCER') AND NOT (is_personal AND business_type = 'FREELANCER'));
  END IF;
END $$;
-- jedna zwykła firma + jedna prywatna na gracza; zwykły indeks zostaje dla RLS i odczytów po user_id
CREATE UNIQUE INDEX IF NOT EXISTS companies_one_business_per_user ON public.companies (user_id) WHERE NOT is_personal;
CREATE UNIQUE INDEX IF NOT EXISTS companies_one_personal_per_user ON public.companies (user_id) WHERE is_personal;
CREATE INDEX IF NOT EXISTS companies_user_id_idx ON public.companies (user_id);
ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_user_id_key;

-- Jeden wiersz na konto, na zawsze: start i konwersja są możliwe tylko raz.
CREATE TABLE IF NOT EXISTS public.freelancer_careers (
  user_id         uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  company_id      uuid,                       -- celowo bez FK: ślad zostaje po admin_cleanup / usunięciu firmy
  started_at      timestamptz NOT NULL DEFAULT now(),
  earned          numeric NOT NULL DEFAULT 0, -- wynik netto własnych lotów ACARS (settlement.net)
  flights         integer NOT NULL DEFAULT 0,
  restarts        integer NOT NULL DEFAULT 0,
  last_restart_at timestamptz,
  last_freeze_end timestamptz,
  converted_at    timestamptz,
  conversion      jsonb
);
CREATE INDEX IF NOT EXISTS freelancer_careers_company ON public.freelancer_careers (company_id);
ALTER TABLE public.freelancer_careers ENABLE ROW LEVEL SECURITY;            -- bez polityk: tylko przez RPC
REVOKE ALL ON public.freelancer_careers FROM PUBLIC, anon, authenticated;

-- 2) Konfiguracja ---------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('freelancer_enabled',             'false', 'CR-97: new players can start a freelancer career. Existing freelancers keep playing when this is off.'),
 ('freelancer_start_capital',       '1500',  'CR-97: starting cash of a freelancer (SC), once per account.'),
 ('freelancer_convert_earned',      '10000', 'CR-97: net result of own ACARS flights needed to become an airline with full terms (SC).'),
 ('freelancer_convert_flights',     '10',    'CR-97: own ACARS flights needed to become an airline with full terms.'),
 ('freelancer_convert_cash_share',  '0.5',   'CR-97: share of the freelancer cash that goes to the new airline on top of the starting capital; the rest goes to the pilot wallet.'),
 ('freelancer_max_tier',            '3',     'CR-97: highest aircraft tier a freelancer can rent or lease.'),
 ('freelancer_max_lease_weeks',     '4',     'CR-97: longest lease term for a freelancer (weeks).'),
 ('freelancer_freeze_min_days',     '3',     'CR-97: shortest account freeze of a freelancer (days, also charged when ended early).'),
 ('freelancer_freeze_gap_hours',    '48',    'CR-97: hours between two account freezes of a freelancer.'),
 ('freelancer_restart_days',        '30',    'CR-97: days between two fresh starts of a freelancer.'),
 ('freelancer_restart_max_cash',    '200',   'CR-97: a fresh start needs less cash than this (SC).')
ON CONFLICT (key) DO UPDATE SET description = excluded.description;

CREATE OR REPLACE FUNCTION public.freelancer_config_ok(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN k NOT LIKE 'freelancer\_%' THEN true
    WHEN k = 'freelancer_enabled' THEN jsonb_typeof(v) = 'boolean'
    WHEN jsonb_typeof(v) <> 'number' THEN false
    WHEN k = 'freelancer_convert_cash_share' THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
    WHEN k = 'freelancer_max_tier' THEN (v #>> '{}')::numeric IN (1, 2, 3)
    WHEN k = 'freelancer_max_lease_weeks' THEN (v #>> '{}')::numeric BETWEEN 1 AND 52 AND (v #>> '{}')::numeric = trunc((v #>> '{}')::numeric)
    WHEN k = 'freelancer_start_capital' THEN (v #>> '{}')::numeric BETWEEN 0 AND 10000
    ELSE (v #>> '{}')::numeric BETWEEN 0 AND 1000000 END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'freelancer_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT freelancer_config_bounds CHECK (public.freelancer_config_ok(key, value));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.freelancer_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT (value #>> '{}')::boolean FROM economy_config WHERE key = 'freelancer_enabled'), false) $$;

-- Nowe typy wpisów z ŻYWEGO constraintu (wzór 0191)
DO $$
DECLARE d text; types text[]; want text[] := ARRAY['CAREER_CONVERSION','FREELANCER_RESTART'];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'company_ledger_entry_type_check' AND conrelid = 'public.company_ledger'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'CR97: company_ledger_entry_type_check missing'; END IF;
  IF position('CAREER_CONVERSION' IN d) > 0 AND position('FREELANCER_RESTART' IN d) > 0 THEN RETURN; END IF;
  SELECT array_agg(DISTINCT t) INTO types FROM (
    SELECT m[1] AS t FROM regexp_matches(d, '''([A-Z0-9_]+)''', 'g') m
    UNION SELECT trim(x) FROM regexp_matches(d, '\{([A-Z0-9_,]+)\}', 'g') b, regexp_split_to_table(b[1], ',') x
    UNION SELECT unnest(want)) s WHERE t <> '';
  IF coalesce(array_length(types, 1), 0) < 40 THEN RAISE EXCEPTION 'CR97: could not parse the live ledger constraint: %', d; END IF;
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))', types);
END $$;

-- 3) „Moja firma” -----------------------------------------------------------------------------------------------------------------
-- Zwykła firma ma pierwszeństwo przed prywatną. Zakup prywatnego samolotu ustawia smoothsky.company na czas transakcji;
-- wartość działa tylko dla firmy należącej do auth.uid().
CREATE OR REPLACE FUNCTION public.my_company_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id FROM companies c WHERE c.user_id = auth.uid()
   ORDER BY (c.id::text = nullif(current_setting('smoothsky.company', true), '')) DESC NULLS LAST, c.is_personal LIMIT 1 $$;
REVOKE ALL ON FUNCTION public.my_company_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_company_id() TO authenticated, service_role;

-- 4) Łatki na żywych definicjach. Każda: marker → pomiń; kotwica musi wystąpić dokładnie n razy -------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr97_patch(fn text, marker text, anchor text, repl text, n int DEFAULT 1) RETURNS void
LANGUAGE plpgsql AS $p$
DECLARE src text; found int;
BEGIN
  IF to_regprocedure('public.' || fn) IS NULL THEN RAISE EXCEPTION 'CR97: missing function %', fn; END IF;
  -- część funkcji na PROD ma końce linii Windows (CRLF) i kotwice wieloliniowe by ich nie znalazły
  src := replace(pg_get_functiondef(('public.' || fn)::regprocedure), E'\r\n', E'\n');
  IF position('/*CR97:' || marker || '*/' IN src) > 0 THEN RETURN; END IF;
  found := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF found <> n THEN RAISE EXCEPTION 'CR97: % — anchor "%" found % times, expected %', fn, marker, found, n; END IF;
  IF position('/*CR97:' || marker || '*/' IN repl) = 0 THEN RAISE EXCEPTION 'CR97: patch % has no marker', marker; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;

DO $patch$
DECLARE own text := 'WHERE user_id=auth.uid() FOR UPDATE'; own2 text := 'WHERE user_id = auth.uid() FOR UPDATE'; f text;
BEGIN
  -- 4a) firma wynika z lotu / samolotu
  PERFORM pg_temp.cr97_patch('settle_flight(uuid,jsonb)', 'own', own,
    'WHERE id=(SELECT x.company_id FROM flights x WHERE x.id=p_flight) AND user_id=auth.uid() /*CR97:own*/ FOR UPDATE');
  PERFORM pg_temp.cr97_patch('start_test_flight(uuid)', 'own', own,
    'WHERE id=(SELECT x.company_id FROM flights x WHERE x.id=p_flight) AND user_id=auth.uid() /*CR97:own*/ FOR UPDATE');
  PERFORM pg_temp.cr97_patch('dispatch_flight(uuid,text)', 'own', own,
    'WHERE id=(SELECT x.company_id FROM fleet_aircraft x WHERE x.id=p_aircraft) AND user_id=auth.uid() /*CR97:own*/ FOR UPDATE');
  PERFORM pg_temp.cr97_patch('dispatch_coop_sector(uuid,uuid,text,text)', 'own', 'WHERE user_id = uid FOR UPDATE',
    'WHERE id = (SELECT x.company_id FROM fleet_aircraft x WHERE x.id = p_aircraft) AND user_id = uid /*CR97:own*/ FOR UPDATE');
  PERFORM pg_temp.cr97_patch('manage_lease(uuid,text,integer)', 'own', own2,
    'WHERE id = (SELECT x.company_id FROM fleet_aircraft x WHERE x.id = p_aircraft) AND user_id = auth.uid() /*CR97:own*/ FOR UPDATE');
  -- 4b) „moja firma”
  FOREACH f IN ARRAY ARRAY['manage_fob(text,text,text,uuid,text)','process_due_obligations_core()','purchase_aircraft(text,text)',
                           'restructure_company()','sync_lease_payments()'] LOOP
    PERFORM pg_temp.cr97_patch(f, 'own', own, 'WHERE id=my_company_id() /*CR97:own*/ FOR UPDATE');
  END LOOP;
  PERFORM pg_temp.cr97_patch('sign_lease(text,integer)', 'own', own2, 'WHERE id = my_company_id() /*CR97:own*/ FOR UPDATE');
  PERFORM pg_temp.cr97_patch('process_due_obligations()', 'own', 'FROM companies WHERE user_id = auth.uid()', 'FROM companies WHERE id = my_company_id() /*CR97:own*/');
  PERFORM pg_temp.cr97_patch('company_financial_health()', 'own', 'FROM companies WHERE user_id=auth.uid()', 'FROM companies WHERE id=my_company_id() /*CR97:own*/');
  PERFORM pg_temp.cr97_patch('company_daily_results()', 'own', 'FROM companies WHERE user_id=auth.uid()', 'FROM companies WHERE id=my_company_id() /*CR97:own*/');
  PERFORM pg_temp.cr97_patch('next_flight_number()', 'own', 'FROM public.companies WHERE user_id=auth.uid()', 'FROM public.companies WHERE id=public.my_company_id() /*CR97:own*/');
  PERFORM pg_temp.cr97_patch('aircraft_registration(text,text)', 'own', 'WHERE co.user_id=auth.uid()', 'WHERE co.id=my_company_id() /*CR97:own*/');

  -- 4c) ACARS: klient dostaje tylko lot, który prowadzi ten gracz (właściciel mógł dotąd trafić na lot swojej załogi)
  PERFORM pg_temp.cr97_patch('acars_position(text,jsonb)', 'operator', 'company_id IN (SELECT id FROM companies WHERE user_id=uid)',
    'company_id IN (SELECT id FROM companies WHERE user_id=uid) AND coalesce(operator_id,uid)=uid /*CR97:operator*/', 4);
  PERFORM pg_temp.cr97_patch('acars_connect(text)', 'operator', '(c.user_id=uid OR x.pilot_id=uid)',
    '(x.pilot_id=uid OR (c.user_id=uid AND coalesce(x.operator_id,uid)=uid)) /*CR97:operator*/', 2);
  PERFORM pg_temp.cr97_patch('acars_pirep(text,jsonb)', 'operator', '(c.user_id=uid OR x.pilot_id=uid)',
    '(x.pilot_id=uid OR (c.user_id=uid AND coalesce(x.operator_id,uid)=uid)) /*CR97:operator*/');
  PERFORM pg_temp.cr97_patch('acars_weather_target(text)', 'operator', '(c.user_id = uid OR x.pilot_id = uid)',
    '(x.pilot_id = uid OR (c.user_id = uid AND coalesce(x.operator_id, uid) = uid)) /*CR97:operator*/');

  -- 4d) prywatny samolot: także dla właściciela linii po konwersji
  PERFORM pg_temp.cr97_patch('pilot_mode_for(uuid,uuid)', 'personal', 'AND p.career_role=''PILOT_ONLY''', 'AND (c.is_personal OR p.career_role=''PILOT_ONLY'') /*CR97:personal*/');
  PERFORM pg_temp.cr97_patch('pilot_flight_action(text,uuid,text,text,uuid)', 'personal', 'IF p.career_role IS DISTINCT FROM ''PILOT_ONLY'' THEN',
    'IF p.career_role IS DISTINCT FROM ''PILOT_ONLY'' AND NOT EXISTS (SELECT 1 FROM companies pc WHERE pc.user_id=uid AND pc.is_personal) /*CR97:personal*/ THEN');
  --     zaliczka z portfela: tyle, ile brakuje firmie prywatnej na koszty i tankowanie do pełna planu (zwrot w PERSONAL_PAYOUT)
  PERFORM pg_temp.cr97_patch('pilot_flight_action(text,uuid,text,text,uuid)', 'funding', E'  IF mode=''PERSONAL'' THEN\n    PERFORM pilot_post(uid,''PRIVATE_FLIGHT_FUNDING''',
    E'  IF mode=''PERSONAL'' THEN costs := greatest(0, costs + greatest(0, round(coalesce((q->''weight_budget''->>''planned_fuel_gal'')::numeric,0)*coalesce((q->>''fuel_price_per_gal'')::numeric,0),2)-(q->>''fuel_cost'')::numeric) - company_balance(c.id)); END IF; /*CR97:funding*/\n'
    || E'  IF mode=''PERSONAL'' AND costs>0 THEN\n    PERFORM pilot_post(uid,''PRIVATE_FLIGHT_FUNDING''');
  PERFORM pg_temp.cr97_patch('buy_personal_aircraft(text,text)', 'hangar', 'IF cid IS NULL AND EXISTS (SELECT 1 FROM companies WHERE user_id=uid) THEN',
    'IF cid IS NULL AND EXISTS (SELECT 1 FROM companies WHERE user_id=uid AND NOT is_personal AND business_type=''AIRLINE'') /*CR97:hangar*/ THEN');
  PERFORM pg_temp.cr97_patch('buy_personal_aircraft(text,text)', 'scope', 'aid := purchase_aircraft(p_type,p_registration);',
    'PERFORM set_config(''smoothsky.company'',cid::text,true); /*CR97:scope*/ aid := purchase_aircraft(p_type,p_registration); PERFORM set_config(''smoothsky.company'','''',true);');
  --     błąd na PROD: INSERT miał 5 kolumn i 4 wartości, więc zakup pierwszego prywatnego samolotu zawsze kończył się błędem
  PERFORM pg_temp.cr97_patch('buy_personal_aircraft(text,text)', 'insert', 'coalesce(p.pilot_home_icao,''EPWA'')) RETURNING id INTO cid;',
    'coalesce(p.pilot_home_icao,''EPWA''),true) RETURNING id INTO cid; /*CR97:insert*/');
  --     rynek wtórny: freelancer kupuje z portfela do prywatnego hangaru, nigdy na firmę
  PERFORM pg_temp.cr97_patch('buy_used_aircraft(uuid)', 'hangar', E'SELECT * INTO buyer FROM companies WHERE user_id=uid AND NOT is_personal FOR UPDATE;\n  IF FOUND THEN',
    E'SELECT * INTO buyer FROM companies WHERE user_id=uid AND NOT is_personal FOR UPDATE;\n  IF FOUND AND buyer.business_type=''AIRLINE'' /*CR97:hangar*/ THEN');
  PERFORM pg_temp.cr97_patch('airport_dev_ingest(uuid)', 'personal', 'SELECT c.user_id INTO owner FROM companies c WHERE c.id = f.company_id;',
    'SELECT c.user_id INTO owner FROM companies c WHERE c.id = f.company_id AND NOT c.is_personal; /*CR97:personal*/');

  -- 4e) role i kariera
  PERFORM pg_temp.cr97_patch('mark_company_entrepreneur()', 'role', 'IF NEW.is_personal THEN', 'IF NEW.is_personal OR NEW.business_type=''FREELANCER'' /*CR97:role*/ THEN');
  PERFORM pg_temp.cr97_patch('create_company(text,text,text)', 'one', 'IF length(trim(p_name))<3',
    'IF EXISTS (SELECT 1 FROM companies WHERE user_id=uid AND NOT is_personal) THEN RAISE EXCEPTION ''You already have a company. Freelancers start an airline with the career conversion.''; END IF; /*CR97:one*/ IF length(trim(p_name))<3');
  PERFORM pg_temp.cr97_patch('restructure_company()', 'nofree', 'PERFORM process_due_obligations();',
    'IF c.business_type=''FREELANCER'' THEN RAISE EXCEPTION ''Freelancers use the fresh start instead of restructuring''; END IF; /*CR97:nofree*/ PERFORM process_due_obligations();');
  PERFORM pg_temp.cr97_patch('mx_perform(uuid,text,uuid)', 'nofree', 'IF p_host IS NOT NULL THEN' || E'\n   IF p_kind NOT IN',
    'IF p_host IS NOT NULL THEN' || E'\n   IF EXISTS (SELECT 1 FROM companies fc WHERE fc.id = a.company_id AND fc.business_type = ''FREELANCER'') THEN RAISE EXCEPTION ''Freelancers cannot use the maintenance bay of another airline''; END IF; /*CR97:nofree*/\n   IF p_kind NOT IN');
  PERFORM pg_temp.cr97_patch('cr59_fact_trigger()', 'debut', 'IF c.id IS NOT NULL AND NOT c.is_personal', 'IF c.id IS NOT NULL AND NOT c.is_personal AND c.business_type = ''AIRLINE'' /*CR97:debut*/');

  -- 4f) odbiór Spot Rental także z miejsca ostatniego lądowania
  PERFORM pg_temp.cr97_patch('spot_rental_delivery_zone(uuid,text)', 'anchor', E'''MAIN''::text kind FROM companies c WHERE c.id=p_company\n',
    E'''MAIN''::text kind FROM companies c WHERE c.id=p_company\n  UNION /*CR97:anchor*/ SELECT c.freelancer_icao, ''MAIN'' FROM companies c WHERE c.id=p_company AND c.business_type=''FREELANCER'' AND c.freelancer_icao IS NOT NULL\n');
  PERFORM pg_temp.cr97_patch('spot_rental_delivery_options(text,text)', 'anchor', E'SELECT c.home_base_icao ai FROM companies c WHERE c.id=cid\n',
    E'SELECT c.home_base_icao ai FROM companies c WHERE c.id=cid\n    UNION /*CR97:anchor*/ SELECT c.freelancer_icao FROM companies c WHERE c.id=cid AND c.business_type=''FREELANCER'' AND c.freelancer_icao IS NOT NULL\n');

  -- 4g) rankingi linii bez freelancerów (ranking pilotów bez zmian)
  PERFORM pg_temp.cr97_patch('leaderboard_totals()', 'board', 'WHERE NOT c.is_personal', 'WHERE NOT c.is_personal AND c.business_type=''AIRLINE'' /*CR97:board*/');
  PERFORM pg_temp.cr97_patch('get_reputation_leaderboard(integer)', 'board', 'AND c.closed_at IS NULL /*CR92:rep*/', 'AND c.business_type=''AIRLINE'' /*CR97:board*/ AND c.closed_at IS NULL /*CR92:rep*/');
END $patch$;

-- Ligi: liczba kotwic zależy od wersji funkcji, więc zamieniamy wszystkie markery CR-92
DO $$
DECLARE r record; src text;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS fn FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('refresh_specialization_leagues','league_season_refresh') LOOP
    src := pg_get_functiondef(r.fn);
    CONTINUE WHEN position('/*CR97:board*/' IN src) > 0;
    IF position('AND c.closed_at IS NULL /*CR92:' IN src) = 0 THEN RAISE EXCEPTION 'CR97: % needs 0187 (CR-92) first', r.fn; END IF;
    EXECUTE replace(src, 'AND c.closed_at IS NULL /*CR92:', 'AND c.business_type=''AIRLINE'' /*CR97:board*/ AND c.closed_at IS NULL /*CR92:');
  END LOOP;
  -- reset konta przez admina: freelancer dostaje swój kapitał, nie kapitał linii
  IF to_regprocedure('public.admin_reset_company(uuid)') IS NOT NULL THEN
    src := pg_get_functiondef('public.admin_reset_company(uuid)'::regprocedure);
    IF position('/*CR97:reset*/' IN src) = 0 THEN
      IF position('capital:=public.economy_number(''starting_capital'');' IN src) = 0 THEN RAISE EXCEPTION 'CR97: admin_reset_company — anchor missing'; END IF;
      EXECUTE replace(src, 'capital:=public.economy_number(''starting_capital'');',
        'capital:=public.economy_number(CASE WHEN c.business_type=''FREELANCER'' THEN ''freelancer_start_capital'' ELSE ''starting_capital'' END); /*CR97:reset*/');
    END IF;
  END IF;
END $$;

-- 5) Limity freelancera na tabelach ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.freelancer_fleet_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t int;
BEGIN
  IF NEW.returned_at IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.company_id = OLD.company_id AND NEW.ownership = OLD.ownership AND OLD.returned_at IS NULL THEN RETURN NEW; END IF;
  -- blokada wiersza firmy: dwa równoległe zakupy nie przejdą razem
  PERFORM 1 FROM companies WHERE id = NEW.company_id AND business_type = 'FREELANCER' FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.ownership = 'OWNED' THEN
    RAISE EXCEPTION 'Freelancers rent or lease their work aircraft. Buy a private aircraft from your pilot wallet instead.'; END IF;
  SELECT tier INTO t FROM aircraft_types WHERE id = NEW.aircraft_type_id;
  IF t > economy_number_or('freelancer_max_tier', 3) THEN
    RAISE EXCEPTION 'Freelancers can use Tier 1–% aircraft', economy_number_or('freelancer_max_tier', 3)::int; END IF;
  IF EXISTS (SELECT 1 FROM fleet_aircraft x WHERE x.company_id = NEW.company_id AND x.returned_at IS NULL AND x.id <> NEW.id) THEN
    RAISE EXCEPTION 'Freelancers can have one work aircraft at a time. Return the current one first.'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a97_freelancer_fleet_guard ON public.fleet_aircraft;
CREATE TRIGGER a97_freelancer_fleet_guard BEFORE INSERT OR UPDATE OF company_id, ownership, returned_at ON public.fleet_aircraft
  FOR EACH ROW EXECUTE FUNCTION public.freelancer_fleet_guard();

CREATE OR REPLACE FUNCTION public.freelancer_lease_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.term_weeks > economy_number_or('freelancer_max_lease_weeks', 4)
     AND EXISTS (SELECT 1 FROM companies WHERE id = NEW.company_id AND business_type = 'FREELANCER') THEN
    RAISE EXCEPTION 'Freelancers can lease for 1–% weeks', economy_number_or('freelancer_max_lease_weeks', 4)::int; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a97_freelancer_lease_guard ON public.lease_contracts;
CREATE TRIGGER a97_freelancer_lease_guard BEFORE INSERT ON public.lease_contracts FOR EACH ROW EXECUTE FUNCTION public.freelancer_lease_guard();

-- Moduły linii: jeden trigger, kolumna z firmą w argumencie
CREATE OR REPLACE FUNCTION public.freelancer_module_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid := nullif(to_jsonb(NEW) ->> 'company_id', '')::uuid;
BEGIN
  IF cid IS NOT NULL AND EXISTS (SELECT 1 FROM companies WHERE id = cid AND business_type = 'FREELANCER') THEN
    RAISE EXCEPTION '% need an airline. Convert your freelancer career first.', TG_ARGV[0]; END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE m record;
BEGIN
  FOR m IN SELECT * FROM (VALUES ('company_fobs','FBO bases','INSERT'),('coop_cargo_legs','Relay Freight legs','INSERT'),
                                 ('hub_connections','Hub Connections','UPDATE OF company_id'),('alliance_memberships','Alliances','INSERT')) v(tab, label, ev) LOOP
    CONTINUE WHEN to_regclass('public.' || m.tab) IS NULL;
    EXECUTE format('DROP TRIGGER IF EXISTS a97_freelancer_module_guard ON public.%I', m.tab);
    EXECUTE format('CREATE TRIGGER a97_freelancer_module_guard BEFORE %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.freelancer_module_guard(%L)', m.ev, m.tab, m.label);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.freelancer_company_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE min_days int; gap numeric; last_end timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.business_type = 'FREELANCER' THEN NEW.hiring_mode := 'closed'; NEW.is_hiring := false; NEW.stake_offer_pct := 0; END IF;
    RETURN NEW;
  END IF;
  IF NEW.business_type IS DISTINCT FROM OLD.business_type AND coalesce(current_setting('smoothsky.career_change', true), '') <> NEW.id::text THEN
    RAISE EXCEPTION 'Career changes only through the conversion'; END IF;
  IF NEW.business_type <> 'FREELANCER' THEN RETURN NEW; END IF;
  IF NEW.hiring_mode <> 'closed' OR NEW.is_hiring THEN RAISE EXCEPTION 'Freelancers cannot hire pilots'; END IF;
  IF NEW.stake_offer_pct > 0 THEN RAISE EXCEPTION 'Freelancers cannot sell stakes'; END IF;
  -- zamrożenie konta (CR-30): min. długość, przerwa między zamrożeniami, minimalny koszt z puli
  min_days := economy_number_or('freelancer_freeze_min_days', 3)::int;
  IF OLD.vacation_starts_at IS NULL AND NEW.vacation_starts_at IS NOT NULL THEN
    gap := economy_number_or('freelancer_freeze_gap_hours', 48);
    IF NEW.vacation_ends_at < NEW.vacation_starts_at + make_interval(days => min_days) THEN
      RAISE EXCEPTION 'The shortest account freeze for a freelancer is % days', min_days; END IF;
    SELECT last_freeze_end INTO last_end FROM freelancer_careers WHERE company_id = NEW.id;
    IF last_end IS NOT NULL AND now() < last_end + make_interval(secs => (gap * 3600)::double precision) THEN
      RAISE EXCEPTION 'The next account freeze is available from %', to_char((last_end + make_interval(secs => (gap * 3600)::double precision)) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"'); END IF;
  ELSIF OLD.vacation_starts_at IS NOT NULL AND NEW.vacation_starts_at IS NULL THEN
    IF NEW.vacation_year = OLD.vacation_year THEN
      NEW.vacation_days_used := greatest(NEW.vacation_days_used, least(vacation_pool_days(), OLD.vacation_days_used + min_days)); END IF;
    UPDATE freelancer_careers SET last_freeze_end = least(now(), OLD.vacation_ends_at) WHERE company_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
-- „z97”: po cr58_hiring_sync, żeby widzieć ostateczne hiring_mode
DROP TRIGGER IF EXISTS z97_freelancer_company_guard ON public.companies;
CREATE TRIGGER z97_freelancer_company_guard BEFORE INSERT OR UPDATE ON public.companies FOR EACH ROW EXECUTE FUNCTION public.freelancer_company_guard();

-- Zamrożone konto nie lata też dla innych linii ani prywatnie („a_f” > „a_e”: operator_id jest już ustawiony)
CREATE OR REPLACE FUNCTION public.freelancer_freeze_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.operator_id IS NOT NULL AND EXISTS (SELECT 1 FROM companies WHERE user_id = NEW.operator_id AND NOT is_personal AND business_type = 'FREELANCER'
       AND vacation_starts_at IS NOT NULL AND vacation_ends_at > now()) THEN
    RAISE EXCEPTION 'Your account is frozen. End the freeze to fly.'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a_freelancer_freeze_guard ON public.flights;
CREATE TRIGGER a_freelancer_freeze_guard BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.freelancer_freeze_guard();

-- 6) Postęp: licznik przy lądowaniu (bez sumowania JSONB przy odczycie) -----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.freelancer_progress() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE companies SET freelancer_icao = NEW.destination_icao WHERE id = NEW.company_id AND business_type = 'FREELANCER';
  IF FOUND AND NEW.execution_source = 'ACARS_AGENT' THEN
    UPDATE freelancer_careers SET earned = earned + round(coalesce((NEW.settlement ->> 'net')::numeric, 0), 2), flights = flights + 1
     WHERE company_id = NEW.company_id AND converted_at IS NULL;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS zy_freelancer_progress ON public.flights;
CREATE TRIGGER zy_freelancer_progress AFTER UPDATE OF status ON public.flights FOR EACH ROW
  WHEN (NEW.status = 'COMPLETED' AND OLD.status IS DISTINCT FROM 'COMPLETED') EXECUTE FUNCTION public.freelancer_progress();

CREATE OR REPLACE FUNCTION public.freelancer_clawback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE freelancer_careers SET earned = earned + NEW.company_delta, flights = greatest(0, flights - 1)
   WHERE company_id = NEW.company_id AND converted_at IS NULL;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS freelancer_clawback ON public.company_ledger;
CREATE TRIGGER freelancer_clawback AFTER INSERT ON public.company_ledger FOR EACH ROW
  WHEN (NEW.entry_type = 'FLIGHT_CLAWBACK') EXECUTE FUNCTION public.freelancer_clawback();

-- 7) RPC gracza ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.start_freelancer(p_callsign text, p_home text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); p profiles; cs text := trim(coalesce(p_callsign, '')); home text := upper(trim(coalesce(p_home, '')));
  cid uuid; code text; i int := 0; capital numeric := economy_number('freelancer_start_capital');
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT freelancer_on() THEN RAISE EXCEPTION 'The freelancer career is not open yet'; END IF;
  IF cs !~ '^[A-Za-z0-9 _.-]{3,24}$' THEN RAISE EXCEPTION 'Callsign must contain 3–24 letters, digits, spaces, dots or dashes'; END IF;
  IF NOT EXISTS (SELECT 1 FROM airports WHERE icao = home) THEN RAISE EXCEPTION 'Unknown airport'; END IF;
  INSERT INTO profiles(id) VALUES (uid) ON CONFLICT DO NOTHING;
  SELECT * INTO p FROM profiles WHERE id = uid FOR UPDATE;
  IF p.career_role = 'ENTREPRENEUR' OR EXISTS (SELECT 1 FROM companies WHERE user_id = uid AND NOT is_personal) THEN
    RAISE EXCEPTION 'You already run a company'; END IF;
  IF EXISTS (SELECT 1 FROM freelancer_careers WHERE user_id = uid) THEN RAISE EXCEPTION 'The freelancer start is available once per account'; END IF;
  LOOP
    i := i + 1; code := chr(65+floor(random()*26)::int) || chr(65+floor(random()*26)::int) || chr(65+floor(random()*26)::int);
    EXIT WHEN NOT EXISTS (SELECT 1 FROM companies WHERE icao_code = code);
    IF i > 500 THEN RAISE EXCEPTION 'No operator code available'; END IF;
  END LOOP;
  UPDATE profiles SET career_role = 'PILOT_ONLY', callsign = cs, pilot_home_icao = home WHERE id = uid;
  INSERT INTO companies(user_id, name, icao_code, home_base_icao, business_type) VALUES (uid, 'Freelance · ' || cs, code, home, 'FREELANCER') RETURNING id INTO cid;
  INSERT INTO freelancer_careers(user_id, company_id) VALUES (uid, cid);
  PERFORM company_post(cid, 'INITIAL_GRANT', 'COMPANY_CASH', 'SYSTEM_TREASURY', capital, 'Freelancer starting capital', NULL, 'initial_grant:' || cid);
  RETURN cid;
END $$;

-- Zlicza blokady konwersji / nowego startu; wspólne dla statusu i akcji
CREATE OR REPLACE FUNCTION public.freelancer_blocker(p_user uuid, p_company uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM flights WHERE (company_id = p_company OR operator_id = p_user OR pilot_id = p_user) AND status IN ('DISPATCHED','EN_ROUTE','DIVERTED')) THEN 'ACTIVE_FLIGHT'
    WHEN EXISTS (SELECT 1 FROM companies WHERE id = p_company AND vacation_starts_at IS NOT NULL AND vacation_ends_at > now()) THEN 'FROZEN' END $$;

CREATE OR REPLACE FUNCTION public.freelancer_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); k freelancer_careers; c companies; cash numeric; cap numeric; start0 numeric; keep numeric; ready boolean; res jsonb;
  role text; aircraft int; next_restart timestamptz; next_freeze timestamptz;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  start0 := economy_number_or('freelancer_start_capital', 1500); cap := economy_number('starting_capital');
  SELECT * INTO k FROM freelancer_careers WHERE user_id = uid;
  SELECT career_role INTO role FROM profiles WHERE id = uid;
  SELECT * INTO c FROM companies WHERE user_id = uid AND NOT is_personal;
  res := jsonb_build_object('enabled', freelancer_on(), 'start_capital', start0, 'airline_capital', cap,
    'can_start', freelancer_on() AND k.user_id IS NULL AND c.id IS NULL AND role IS DISTINCT FROM 'ENTREPRENEUR',
    'max_tier', economy_number_or('freelancer_max_tier', 3), 'max_lease_weeks', economy_number_or('freelancer_max_lease_weeks', 4),
    'freeze_min_days', economy_number_or('freelancer_freeze_min_days', 3), 'converted_at', k.converted_at, 'conversion', k.conversion, 'active', false);
  IF c.id IS NULL OR c.business_type <> 'FREELANCER' OR k.user_id IS NULL THEN RETURN res; END IF;
  cash := company_balance(c.id);
  ready := k.earned >= economy_number('freelancer_convert_earned') AND k.flights >= economy_number('freelancer_convert_flights');
  keep := round(greatest(cash, 0) * economy_number('freelancer_convert_cash_share'), 2);
  SELECT count(*) INTO aircraft FROM fleet_aircraft WHERE company_id = c.id AND returned_at IS NULL;
  next_restart := k.last_restart_at + make_interval(days => economy_number_or('freelancer_restart_days', 30)::int);
  next_freeze := k.last_freeze_end + make_interval(secs => (economy_number_or('freelancer_freeze_gap_hours', 48) * 3600)::double precision);
  RETURN res || jsonb_build_object('active', true, 'company_id', c.id, 'home_icao', c.home_base_icao, 'last_icao', c.freelancer_icao, 'cash', cash, 'wallet', pilot_balance(uid),
    'earned', k.earned, 'flights', k.flights, 'need_earned', economy_number('freelancer_convert_earned'), 'need_flights', economy_number('freelancer_convert_flights'),
    'ready', ready, 'blocker', CASE WHEN cash < 0 THEN 'ARREARS' ELSE freelancer_blocker(uid, c.id) END,
    'full', jsonb_build_object('company', cap + keep, 'wallet', greatest(cash, 0) - keep),
    'early', jsonb_build_object('company', cap, 'wallet', greatest(0, cash - start0)),
    'restart', jsonb_build_object('available', aircraft = 0 AND cash < economy_number_or('freelancer_restart_max_cash', 200) AND (next_restart IS NULL OR next_restart <= now()) AND freelancer_blocker(uid, c.id) IS NULL,
      'max_cash', economy_number_or('freelancer_restart_max_cash', 200), 'next_at', CASE WHEN next_restart > now() THEN next_restart END),
    'next_freeze_at', CASE WHEN next_freeze > now() THEN next_freeze END);
END $$;

CREATE OR REPLACE FUNCTION public.freelancer_restart() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c companies; k freelancer_careers; cash numeric; capital numeric := economy_number('freelancer_start_capital'); b text; next_at timestamptz;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO c FROM companies WHERE user_id = uid AND NOT is_personal AND business_type = 'FREELANCER' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only freelancers can use the fresh start'; END IF;
  PERFORM process_due_obligations_core();
  SELECT * INTO k FROM freelancer_careers WHERE user_id = uid FOR UPDATE;
  b := freelancer_blocker(uid, c.id);
  IF b = 'ACTIVE_FLIGHT' THEN RAISE EXCEPTION 'Finish or cancel your active flight first'; END IF;
  IF b = 'FROZEN' THEN RAISE EXCEPTION 'End the account freeze first'; END IF;
  IF EXISTS (SELECT 1 FROM fleet_aircraft WHERE company_id = c.id AND returned_at IS NULL) THEN RAISE EXCEPTION 'Return your work aircraft first'; END IF;
  next_at := k.last_restart_at + make_interval(days => economy_number_or('freelancer_restart_days', 30)::int);
  IF next_at > now() THEN RAISE EXCEPTION 'The next fresh start is available from %', to_char(next_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'); END IF;
  cash := company_balance(c.id);
  IF cash >= economy_number_or('freelancer_restart_max_cash', 200) THEN
    RAISE EXCEPTION 'A fresh start needs less than % SC in cash', economy_number_or('freelancer_restart_max_cash', 200); END IF;
  UPDATE freelancer_careers SET restarts = restarts + 1, last_restart_at = now(), earned = 0, flights = 0 WHERE user_id = uid;
  PERFORM company_post(c.id, 'FREELANCER_RESTART', 'COMPANY_CASH', 'SYSTEM_TREASURY', capital - cash, 'Fresh start — freelancer capital restored', NULL,
                       'freelancer_restart:' || c.id || ':' || (k.restarts + 1));
  RETURN jsonb_build_object('balance', capital);
END $$;

-- p_early = świadoma zgoda na gorsze warunki przed progiem; bez niej niedomknięty próg to błąd, a nie cicha gorsza konwersja
CREATE OR REPLACE FUNCTION public.convert_to_airline(p_name text, p_icao text, p_home text, p_early boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c companies; k freelancer_careers; nm text := trim(coalesce(p_name, '')); code text := upper(trim(coalesce(p_icao, '')));
  home text := upper(trim(coalesce(p_home, ''))); cash numeric; capital numeric := economy_number('starting_capital'); to_wallet numeric; target numeric;
  ready boolean; b text; r record; res jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO c FROM companies WHERE user_id = uid AND NOT is_personal AND business_type = 'FREELANCER' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only freelancers can convert to an airline'; END IF;
  SELECT * INTO k FROM freelancer_careers WHERE user_id = uid FOR UPDATE;
  IF NOT FOUND OR k.converted_at IS NOT NULL THEN RAISE EXCEPTION 'The conversion is available once per account'; END IF;
  IF length(nm) < 3 OR length(nm) > 60 THEN RAISE EXCEPTION 'Airline name must contain 3–60 characters'; END IF;
  IF code !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'ICAO code must be exactly 3 letters'; END IF;
  IF EXISTS (SELECT 1 FROM companies WHERE icao_code = code AND id <> c.id) THEN RAISE EXCEPTION 'This ICAO code is already taken'; END IF;
  IF NOT EXISTS (SELECT 1 FROM airports WHERE icao = home) THEN RAISE EXCEPTION 'Unknown airport'; END IF;
  PERFORM process_due_obligations_core();
  b := freelancer_blocker(uid, c.id);
  IF b = 'ACTIVE_FLIGHT' THEN RAISE EXCEPTION 'Finish or cancel your active flight first'; END IF;
  IF b = 'FROZEN' THEN RAISE EXCEPTION 'End the account freeze first'; END IF;
  cash := company_balance(c.id);
  IF cash < 0 THEN RAISE EXCEPTION 'Pay off your debt first'; END IF;
  ready := k.earned >= economy_number('freelancer_convert_earned') AND k.flights >= economy_number('freelancer_convert_flights');
  IF NOT ready AND NOT coalesce(p_early, false) THEN
    RAISE EXCEPTION 'Full conversion needs % SC earned on % own flights', economy_number('freelancer_convert_earned'), economy_number('freelancer_convert_flights'); END IF;
  IF ready THEN
    to_wallet := cash - round(cash * economy_number('freelancer_convert_cash_share'), 2);
    target := capital + cash - to_wallet;
  ELSE
    to_wallet := greatest(0, cash - economy_number('freelancer_start_capital'));
    target := capital;
  END IF;

  PERFORM set_config('smoothsky.career_change', c.id::text, true);
  UPDATE companies SET business_type = 'AIRLINE', name = nm, icao_code = code, home_base_icao = home, freelancer_icao = NULL, next_dividend_at = now() + interval '7 days' WHERE id = c.id;
  PERFORM set_config('smoothsky.career_change', '', true);
  IF to_wallet > 0 THEN
    PERFORM company_post(c.id, 'CAREER_CONVERSION', 'PILOT_WALLET', 'COMPANY_CASH', -to_wallet, 'Career conversion — moved to your pilot wallet', NULL, 'career_conversion:' || c.id || ':wallet');
    PERFORM pilot_post(uid, 'CAREER_CONVERSION', to_wallet, 'Freelancer savings moved to your wallet');
  END IF;
  IF target - (cash - to_wallet) <> 0 THEN
    PERFORM company_post(c.id, 'CAREER_CONVERSION', CASE WHEN target >= cash - to_wallet THEN 'COMPANY_CASH' ELSE 'SYSTEM_TREASURY' END,
      CASE WHEN target >= cash - to_wallet THEN 'SYSTEM_TREASURY' ELSE 'COMPANY_CASH' END, target - (cash - to_wallet),
      'Career conversion — airline starting capital', NULL, 'career_conversion:' || c.id || ':capital');
  END IF;

  -- koniec latania dla innych linii: kontrakt, dostępy, podania, rezerwacje
  FOR r IN DELETE FROM pilot_freelance_access WHERE pilot_id = uid RETURNING company_id LOOP
    INSERT INTO pilot_membership_events(company_id, pilot_id, event, mode, actor_id) VALUES (r.company_id, uid, 'LEFT', 'FREELANCE', uid);
  END LOOP;
  INSERT INTO pilot_membership_events(company_id, pilot_id, event, mode, actor_id)
    SELECT roster_company_id, uid, 'LEFT', 'ROSTER', uid FROM profiles WHERE id = uid AND roster_company_id IS NOT NULL;
  FOR r IN UPDATE pilot_applications SET status = 'WITHDRAWN', decided_at = now() WHERE pilot_id = uid AND status = 'PENDING' RETURNING company_id LOOP
    UPDATE companies SET recruit_pending = greatest(recruit_pending - 1, 0) WHERE id = r.company_id;
  END LOOP;
  UPDATE fleet_aircraft SET reserved_by = NULL, reserved_until = NULL WHERE reserved_by = uid;
  UPDATE profiles SET career_role = 'ENTREPRENEUR', roster_company_id = NULL, roster_joined_at = NULL WHERE id = uid;

  res := jsonb_build_object('company', target, 'wallet', to_wallet, 'full', ready, 'earned', k.earned, 'flights', k.flights);
  UPDATE freelancer_careers SET converted_at = now(), conversion = res WHERE user_id = uid;
  PERFORM leaderboards_mark_stale();
  RETURN res || jsonb_build_object('company_id', c.id);
END $$;

-- 8) Uprawnienia -----------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.start_freelancer(text,text), public.freelancer_status(), public.freelancer_restart(), public.convert_to_airline(text,text,text,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_freelancer(text,text), public.freelancer_status(), public.freelancer_restart(), public.convert_to_airline(text,text,text,boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.freelancer_blocker(uuid,uuid), public.freelancer_on(), public.freelancer_progress(), public.freelancer_clawback(), public.freelancer_fleet_guard(),
  public.freelancer_lease_guard(), public.freelancer_module_guard(), public.freelancer_company_guard(), public.freelancer_freeze_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.freelancer_blocker(uuid,uuid), public.freelancer_on() TO service_role;

COMMIT;

-- Wynik (tylko odczyt): oczekiwane switch=false, patched_functions=36, old_unique_gone=true, freelancers=0
SELECT (SELECT value FROM public.economy_config WHERE key = 'freelancer_enabled') AS switch,
       (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%/*CR97:%') AS patched_functions,
       NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'companies_user_id_key') AS old_unique_gone,
       (SELECT count(*) FROM public.freelancer_careers) AS freelancers;
