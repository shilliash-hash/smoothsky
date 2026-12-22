-- 0195 · CR-100 Scheduled Routes (deklarowane trasy tygodniowe)
-- Ręczna, powtarzalna migracja (DEV → PROD), jedna transakcja. NAJPIERW ta migracja, POTEM frontend.
-- Wymaga: 0139 (CR-55 reputacja), 0146 (CR-60 FLIGHT_CLAWBACK), 0191 (CR-96, wzór wpisu w ledgerze), 0192 (CR-97 freelancer), pg_cron.
--
-- Zasady (decyzje Maćka 2026-12-22, audits/scheduled-routes-warehouse-2026-12-22):
--   * Tylko linie lotnicze (companies.business_type = 'AIRLINE', nie firma prywatna). Freelancer CR-97 nie ma dostępu.
--   * Linia deklaruje parę lotnisk (nieskierowaną) i tygodniowy cel PAX. Pierwsze lotnisko = własne otwarte FBO i ono płaci slot:
--     MAIN 5 tras, każdy SATELLITE 3. Para i numer lotu są unikalne wśród aktywnych tras firmy.
--   * Tydzień = poniedziałek 00:00 – niedziela 24:00 UTC. Nowa trasa startuje od następnego poniedziałku.
--   * Liczą się loty ACARS, NORMAL, z PAX, na tej parze (w obie strony), przypisane do tygodnia chwilą dispatchu (stempel
--     flights.estimate.route_pledge). Bez ferry, misji, Relay / Special Ops. Lot Hub Connection (CR-96) liczy PAX do celu, ale jego
--     przychód nie wchodzi do bonusu (ma już własną premię).
--   * Wynik tygodnia: MET (>= 100 % celu) → reputacja + stawka, seria +1, bonus; NEAR (80–99 %) → 0, seria bez zmian;
--     MISSED (< 80 %) → reputacja − stawka, seria = 0; FROZEN → 0, seria bez zmian. Stawka = 0.5 + 0.1 × min(seria, 5).
--     Limit ±3 pkt na firmę na tydzień. Urlop CR-30 w trakcie tygodnia: niewykonany tydzień liczy się jak FROZEN.
--   * Bonus (anty-sandbagging): 10 % × przychód z pary × min(1, cel / przewiezieni). Osobny wpis ROUTE_PLEDGE_BONUS po oknie
--     PIREP review (48 h po końcu tygodnia), limit SC na firmę na tydzień. Wycena, settlement i zamrożone loty bez zmian.
--   * Zmiana celu, Freeze i Usunięcie działają od następnego tygodnia. Bieżący tydzień można zamrozić (albo usunąć trasę od razu)
--     tylko przed pierwszym lotem w tym tygodniu. Usunięcie kasuje serię, punkty zdobyte wcześniej zostają.
--     4 zamrożone tygodnie z rzędu = trasa kończy się sama, bez kary.
--   * CLAWBACK (CR-60) zdejmuje lot z wyniku; wypłacony bonus jest korygowany osobnym wpisem. Reputacja nie jest przeliczana wstecz.
-- Nie zmienia: istniejących lotów, wycen, rozliczeń, pul PAX, reputacji per lot (reputation_apply), ledgera z przeszłości.
-- WYŁĄCZNIK: route_pledges_enabled (domyślnie false; Admin → Reputation & competition → Scheduled routes).
-- ROLLBACK (najpierw frontend): UPDATE economy_config SET value='false' WHERE key='route_pledges_enabled';
--   SELECT cron.unschedule('smoothsky-route-pledges');  Tabele mogą zostać (nikt ich nie czyta przy wyłączonym przełączniku).
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.company_reputation') IS NULL THEN RAISE EXCEPTION '0195 needs 0139 (CR-55) first'; END IF;
  IF to_regprocedure('public.freelancer_module_guard()') IS NULL THEN RAISE EXCEPTION '0195 needs 0192 (CR-97) first'; END IF;
  IF to_regprocedure('public.act_as(uuid)') IS NULL THEN RAISE EXCEPTION '0195 needs act_as(uuid)'; END IF;
  IF to_regprocedure('public.company_post(uuid,text,text,text,numeric,text,text,text)') IS NULL THEN RAISE EXCEPTION '0195 needs company_post'; END IF;
END $$;

-- 1) Konfiguracja ---------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('route_pledges_enabled',          'false', 'CR-100: Scheduled routes (weekly PAX pledges). Off = no new stamps, no weekly results, no payouts.'),
 ('route_pledge_bonus_pct',         '0.10',  'CR-100: bonus share of route revenue when the weekly target is met (× target / carried).'),
 ('route_pledge_slots_main',        '5',     'CR-100: routes a Main FBO can start.'),
 ('route_pledge_slots_satellite',   '3',     'CR-100: routes each Satellite FBO can start.'),
 ('route_pledge_min_target',        '10',    'CR-100: lowest weekly PAX target.'),
 ('route_pledge_max_target',        '20000', 'CR-100: highest weekly PAX target.'),
 ('route_pledge_min_nm',            '50',    'CR-100: shortest route (great-circle NM).'),
 ('route_pledge_neutral_pct',       '0.80',  'CR-100: share of the target from which a missed week is neutral (no reputation loss, streak kept).'),
 ('route_pledge_rep_base',          '0.5',   'CR-100: reputation stake of a route without a streak (points).'),
 ('route_pledge_rep_step',          '0.1',   'CR-100: extra stake per week of streak.'),
 ('route_pledge_rep_streak_cap',    '5',     'CR-100: streak weeks that still raise the stake.'),
 ('route_pledge_rep_week_cap',      '3',     'CR-100: most reputation points a company can win or lose from routes in one week.'),
 ('route_pledge_bonus_week_cap_sc', '25000', 'CR-100: most bonus SC a company can earn from routes in one week.'),
 ('route_pledge_pay_delay_hours',   '48',    'CR-100: hours after the end of the week before the bonus is paid (PIREP review window).'),
 ('route_pledge_grace_hours',       '24',    'CR-100: hours after the end of the week to wait for counted flights still in the air.'),
 ('route_pledge_max_frozen_weeks',  '4',     'CR-100: frozen weeks in a row after which the route ends by itself (no penalty).')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.route_pledge_config_ok(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN k NOT LIKE 'route\_pledge%' THEN true
    WHEN k = 'route_pledges_enabled' THEN jsonb_typeof(v) = 'boolean'
    WHEN v IS NULL OR jsonb_typeof(v) <> 'number' THEN false
    ELSE CASE k
      WHEN 'route_pledge_bonus_pct'         THEN (v #>> '{}')::numeric BETWEEN 0 AND 0.5
      WHEN 'route_pledge_slots_main'        THEN (v #>> '{}')::numeric BETWEEN 0 AND 20
      WHEN 'route_pledge_slots_satellite'   THEN (v #>> '{}')::numeric BETWEEN 0 AND 20
      WHEN 'route_pledge_min_target'        THEN (v #>> '{}')::numeric BETWEEN 1 AND 1000
      WHEN 'route_pledge_max_target'        THEN (v #>> '{}')::numeric BETWEEN 10 AND 100000
      WHEN 'route_pledge_min_nm'            THEN (v #>> '{}')::numeric BETWEEN 0 AND 1000
      WHEN 'route_pledge_neutral_pct'       THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'route_pledge_rep_base'          THEN (v #>> '{}')::numeric BETWEEN 0 AND 5
      WHEN 'route_pledge_rep_step'          THEN (v #>> '{}')::numeric BETWEEN 0 AND 2
      WHEN 'route_pledge_rep_streak_cap'    THEN (v #>> '{}')::numeric BETWEEN 0 AND 52
      WHEN 'route_pledge_rep_week_cap'      THEN (v #>> '{}')::numeric BETWEEN 0 AND 20
      WHEN 'route_pledge_bonus_week_cap_sc' THEN (v #>> '{}')::numeric BETWEEN 0 AND 10000000
      WHEN 'route_pledge_pay_delay_hours'   THEN (v #>> '{}')::numeric BETWEEN 0 AND 168
      WHEN 'route_pledge_grace_hours'       THEN (v #>> '{}')::numeric BETWEEN 1 AND 72
      WHEN 'route_pledge_max_frozen_weeks'  THEN (v #>> '{}')::numeric BETWEEN 1 AND 52
      ELSE false END
  END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'route_pledge_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT route_pledge_config_bounds CHECK (public.route_pledge_config_ok(key, value));
  END IF;
END $$;

-- 2) Typ wpisu ROUTE_PLEDGE_BONUS (z ŻYWEGO constraintu, wzór 0179/0191) ----------------------------------------------------------
DO $$
DECLARE d text; types text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'company_ledger_entry_type_check' AND conrelid = 'public.company_ledger'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'CR-100: company_ledger_entry_type_check missing'; END IF;
  IF position('ROUTE_PLEDGE_BONUS' IN d) > 0 THEN RETURN; END IF;
  SELECT array_agg(DISTINCT t) INTO types FROM (
    SELECT m[1] AS t FROM regexp_matches(d, '''([A-Z0-9_]+)''', 'g') m
    UNION
    SELECT trim(x) AS t FROM regexp_matches(d, '\{([A-Z0-9_,]+)\}', 'g') b, regexp_split_to_table(b[1], ',') x
  ) s WHERE t <> '';
  IF coalesce(array_length(types, 1), 0) < 5 THEN RAISE EXCEPTION 'CR-100: could not parse the live ledger constraint: %', d; END IF;
  types := types || ARRAY['ROUTE_PLEDGE_BONUS'];
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))', types);
END $$;

-- 3) Tabele (tylko serwer: RLS bez polityk) -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.route_pledges (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL,
  hub_icao      text NOT NULL REFERENCES public.airports(icao),      -- pierwsze lotnisko: własne FBO, płaci slot
  other_icao    text NOT NULL REFERENCES public.airports(icao),
  airport_a     text GENERATED ALWAYS AS (least(hub_icao, other_icao)) STORED,
  airport_b     text GENERATED ALWAYS AS (greatest(hub_icao, other_icao)) STORED,
  flight_number text NOT NULL CHECK (flight_number ~ '^[A-Z][A-Z0-9]{2,7}$'),
  distance_nm   numeric NOT NULL CHECK (distance_nm > 0),
  target_pax    integer NOT NULL CHECK (target_pax > 0),              -- cel bieżącego (ostatnio otwartego) tygodnia
  target_next   integer CHECK (target_next > 0),                      -- zmiana od następnego tygodnia
  freeze_next   boolean NOT NULL DEFAULT false,                       -- stan zamrożenia od następnego tygodnia (trwa do odmrożenia)
  streak        integer NOT NULL DEFAULT 0,
  frozen_run    integer NOT NULL DEFAULT 0,
  starts_week   date NOT NULL,
  ends_after    date,                                                 -- usunięta: ostatni tydzień, który się jeszcze rozlicza
  status        text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ENDED')),
  end_reason    text CHECK (end_reason IN ('DELETED','FROZEN_LIMIT','FBO_CLOSED','NOT_STARTED')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  ended_at      timestamptz,
  CHECK (hub_icao <> other_icao)
);
CREATE UNIQUE INDEX IF NOT EXISTS route_pledges_pair_active ON public.route_pledges (company_id, airport_a, airport_b) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS route_pledges_number_active ON public.route_pledges (company_id, flight_number) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS route_pledges_public ON public.route_pledges (company_id, created_at) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS public.route_pledge_weeks (
  pledge_id     uuid NOT NULL REFERENCES public.route_pledges(id) ON DELETE CASCADE,
  week_start    date NOT NULL,
  company_id    uuid NOT NULL,
  target_pax    integer NOT NULL,                                     -- zamrożony przy otwarciu tygodnia
  frozen        boolean NOT NULL DEFAULT false,
  frozen_reason text,                                                 -- OWNER / VACATION
  pax_done      integer NOT NULL DEFAULT 0,
  revenue_done  numeric NOT NULL DEFAULT 0,                           -- przychód zaliczany do bonusu (bez Hub Connection, bez napiwków)
  flights       integer NOT NULL DEFAULT 0,
  result        text CHECK (result IN ('MET','NEAR','MISSED','FROZEN','VOID')),
  rep_stake     numeric,
  rep_delta     numeric,
  streak_after  integer,
  bonus_status  text NOT NULL DEFAULT 'NONE' CHECK (bonus_status IN ('NONE','PENDING','PAID')),
  bonus_sc      numeric NOT NULL DEFAULT 0,
  settled_at    timestamptz,
  paid_at       timestamptz,
  PRIMARY KEY (pledge_id, week_start)
);
CREATE INDEX IF NOT EXISTS route_pledge_weeks_open ON public.route_pledge_weeks (week_start) WHERE settled_at IS NULL;
CREATE INDEX IF NOT EXISTS route_pledge_weeks_pay ON public.route_pledge_weeks (week_start) WHERE bonus_status = 'PENDING';
CREATE INDEX IF NOT EXISTS route_pledge_weeks_company ON public.route_pledge_weeks (company_id, week_start DESC);

CREATE TABLE IF NOT EXISTS public.route_pledge_flights (
  flight_id      uuid PRIMARY KEY REFERENCES public.flights(id) ON DELETE CASCADE,
  pledge_id      uuid NOT NULL REFERENCES public.route_pledges(id) ON DELETE CASCADE,
  week_start     date NOT NULL,
  pax            integer NOT NULL,
  revenue        numeric NOT NULL,
  bonus_eligible boolean NOT NULL,
  counted        boolean NOT NULL,                                    -- false = tydzień był już rozliczony
  voided         boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS route_pledge_flights_week ON public.route_pledge_flights (pledge_id, week_start);

ALTER TABLE public.route_pledges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.route_pledge_weeks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.route_pledge_flights ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.route_pledges, public.route_pledge_weeks, public.route_pledge_flights FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.route_pledges, public.route_pledge_weeks, public.route_pledge_flights TO service_role;

-- Freelancer CR-97: ten sam strażnik co inne moduły linii
DROP TRIGGER IF EXISTS a97_freelancer_module_guard ON public.route_pledges;
CREATE TRIGGER a97_freelancer_module_guard BEFORE INSERT ON public.route_pledges
  FOR EACH ROW EXECUTE FUNCTION public.freelancer_module_guard('Scheduled routes');

-- 4) Pomocnicze -----------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rp_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT value = 'true'::jsonb FROM economy_config WHERE key = 'route_pledges_enabled'), false) $$;

CREATE OR REPLACE FUNCTION public.rp_week(p_at timestamptz) RETURNS date
LANGUAGE sql IMMUTABLE AS $$ SELECT date_trunc('week', p_at AT TIME ZONE 'UTC')::date $$;   -- poniedziałek (ISO), UTC

CREATE OR REPLACE FUNCTION public.rp_week_end(p_week date) RETURNS timestamptz
LANGUAGE sql IMMUTABLE AS $$ SELECT (p_week + 7)::timestamp AT TIME ZONE 'UTC' $$;

CREATE OR REPLACE FUNCTION public.rp_num(p jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$ SELECT CASE jsonb_typeof(p) WHEN 'number' THEN (p #>> '{}')::numeric
  WHEN 'string' THEN CASE WHEN (p #>> '{}') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (p #>> '{}')::numeric END END $$;

CREATE OR REPLACE FUNCTION public.rp_stake(p_streak integer) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT round(economy_number_or('route_pledge_rep_base', 0.5)
    + economy_number_or('route_pledge_rep_step', 0.1) * least(greatest(coalesce(p_streak, 0), 0), economy_number_or('route_pledge_rep_streak_cap', 5)), 2) $$;

CREATE OR REPLACE FUNCTION public.rp_neutral_floor(p_target integer) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT ceil(p_target * economy_number_or('route_pledge_neutral_pct', 0.8))::int $$;

-- Bonus tygodnia przed limitem firmy: 10 % × przychód × min(1, cel / przewiezieni); 0 bez osiągniętego celu.
CREATE OR REPLACE FUNCTION public.rp_bonus_calc(p_target integer, p_pax integer, p_revenue numeric) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN coalesce(p_pax, 0) >= p_target AND p_target > 0 AND coalesce(p_revenue, 0) > 0
    THEN round(economy_number_or('route_pledge_bonus_pct', 0.10) * p_revenue * least(1, p_target::numeric / p_pax), 2) ELSE 0 END $$;

-- Linia lotnicza gracza (nigdy firma prywatna ani freelancer)
CREATE OR REPLACE FUNCTION public.rp_my_airline() RETURNS companies
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.* FROM companies c WHERE c.user_id = auth.uid() AND NOT c.is_personal AND c.business_type = 'AIRLINE'
   ORDER BY c.created_at LIMIT 1 $$;

-- Otwiera tydzień trasy (raz): zamraża cel i stan zamrożenia, przenosi zmiany „od następnego tygodnia”.
CREATE OR REPLACE FUNCTION public.rp_ensure_week(p_id uuid, p_week date) RETURNS route_pledge_weeks
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p route_pledges%ROWTYPE; w route_pledge_weeks%ROWTYPE; tgt int;
BEGIN
  SELECT * INTO w FROM route_pledge_weeks WHERE pledge_id = p_id AND week_start = p_week;
  IF FOUND THEN RETURN w; END IF;
  SELECT * INTO p FROM route_pledges WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR p.status <> 'ACTIVE' OR p_week < p.starts_week OR (p.ends_after IS NOT NULL AND p_week > p.ends_after)
     OR p_week <> rp_week(now()) THEN RETURN NULL; END IF;                    -- otwiera się tylko bieżący tydzień
  SELECT * INTO w FROM route_pledge_weeks WHERE pledge_id = p_id AND week_start = p_week;   -- równoległe otwarcie
  IF FOUND THEN RETURN w; END IF;
  tgt := coalesce(p.target_next, p.target_pax);
  INSERT INTO route_pledge_weeks (pledge_id, week_start, company_id, target_pax, frozen, frozen_reason)
    VALUES (p.id, p_week, p.company_id, tgt, p.freeze_next, CASE WHEN p.freeze_next THEN 'OWNER' END) RETURNING * INTO w;
  UPDATE route_pledges SET target_pax = tgt, target_next = NULL WHERE id = p.id;
  RETURN w;
END $$;

-- Czy w bieżącym tygodniu trasy był już jakiś lot (rozliczony albo jeszcze w powietrzu)?
CREATE OR REPLACE FUNCTION public.rp_week_started(p_id uuid, p_company uuid, p_week date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM route_pledge_flights WHERE pledge_id = p_id AND week_start = p_week)
      OR EXISTS (SELECT 1 FROM flights f WHERE f.company_id = p_company AND f.created_at >= p_week::timestamp AT TIME ZONE 'UTC'
                   AND f.status IN ('DISPATCHED','EN_ROUTE','DIVERTED','COMPLETED')
                   AND f.estimate -> 'route_pledge' ->> 'pledge_id' = p_id::text) $$;

-- 5) Dispatch: stempel w estimate.route_pledge (BEFORE INSERT, po zz_hub_dev_stamp) -------------------------------------------------
CREATE OR REPLACE FUNCTION public.route_pledge_stamp() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; p route_pledges%ROWTYPE; w route_pledge_weeks%ROWTYPE; wk date := rp_week(now());
BEGIN
  IF NEW.estimate IS NULL OR NEW.estimate ? 'route_pledge' OR NOT rp_on() THEN RETURN NEW; END IF;
  IF coalesce(NEW.estimate->>'ferry', 'false') = 'true' OR NEW.estimate->>'mission_id' IS NOT NULL OR NEW.estimate ? 'coop_leg_id'
     OR NEW.origin_icao = NEW.destination_icao OR coalesce(NEW.passengers, 0) <= 0 THEN RETURN NEW; END IF;
  BEGIN
    SELECT * INTO c FROM companies WHERE id = NEW.company_id;
    IF NOT FOUND OR c.is_personal OR c.business_type <> 'AIRLINE' THEN RETURN NEW; END IF;
    SELECT * INTO p FROM route_pledges WHERE company_id = c.id AND status = 'ACTIVE'
       AND airport_a = least(NEW.origin_icao, NEW.destination_icao) AND airport_b = greatest(NEW.origin_icao, NEW.destination_icao);
    IF NOT FOUND THEN RETURN NEW; END IF;
    w := rp_ensure_week(p.id, wk);
    IF w.pledge_id IS NULL OR w.frozen OR w.settled_at IS NOT NULL THEN RETURN NEW; END IF;
    NEW.estimate := NEW.estimate || jsonb_build_object('route_pledge', jsonb_build_object('pledge_id', p.id, 'week', wk,
      'flight_number', p.flight_number, 'bonus', coalesce(NEW.estimate->'hub_dev'->>'kind', '') <> 'CONNECTION'));
  EXCEPTION WHEN others THEN
    RAISE WARNING 'route_pledge_stamp(%): %', NEW.id, SQLERRM;                 -- trasa nigdy nie blokuje dispatchu
  END;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zzz_route_pledge_stamp ON public.flights;
CREATE TRIGGER zzz_route_pledge_stamp BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.route_pledge_stamp();

-- 6) Lądowanie: lot wchodzi do wyniku tygodnia (raz) ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.route_pledge_count(p_flight uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f flights%ROWTYPE; s jsonb; p route_pledges%ROWTYPE; w route_pledge_weeks%ROWTYPE; rev numeric; elig boolean; n int;
BEGIN
  SELECT * INTO f FROM flights WHERE id = p_flight;
  s := coalesce(f.divert_state->'contract'->'route_pledge', f.estimate->'route_pledge');
  IF jsonb_typeof(s) IS DISTINCT FROM 'object' OR coalesce(f.execution_source, '') <> 'ACARS_AGENT' OR coalesce(f.passengers, 0) <= 0 THEN RETURN; END IF;
  SELECT * INTO p FROM route_pledges WHERE id = (s->>'pledge_id')::uuid;
  IF NOT FOUND OR least(f.origin_icao, f.destination_icao) <> p.airport_a OR greatest(f.origin_icao, f.destination_icao) <> p.airport_b
     OR f.origin_icao = f.destination_icao THEN RETURN; END IF;                -- dywersja poza parę: lot się nie liczy
  SELECT * INTO w FROM route_pledge_weeks WHERE pledge_id = p.id AND week_start = (s->>'week')::date FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  elig := coalesce((s->>'bonus')::boolean, true);
  rev := greatest(coalesce(rp_num(f.settlement->'revenue'), 0) - coalesce(rp_num(f.settlement->'passenger_tip'), 0), 0);
  INSERT INTO route_pledge_flights (flight_id, pledge_id, week_start, pax, revenue, bonus_eligible, counted)
    VALUES (f.id, p.id, w.week_start, f.passengers, rev, elig, w.settled_at IS NULL) ON CONFLICT (flight_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 OR w.settled_at IS NOT NULL THEN RETURN; END IF;
  UPDATE route_pledge_weeks SET pax_done = pax_done + f.passengers, flights = flights + 1,
         revenue_done = revenue_done + CASE WHEN elig THEN rev ELSE 0 END
   WHERE pledge_id = w.pledge_id AND week_start = w.week_start;
END $$;

CREATE OR REPLACE FUNCTION public.route_pledge_flight_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  BEGIN
    PERFORM route_pledge_count(NEW.id);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'route_pledge_flight_status(%): %', NEW.id, SQLERRM;          -- nigdy nie blokuje rozliczenia
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS route_pledge_flight_status ON public.flights;
CREATE TRIGGER route_pledge_flight_status AFTER UPDATE OF status ON public.flights FOR EACH ROW
  WHEN (NEW.status = 'COMPLETED' AND OLD.status IS DISTINCT FROM NEW.status
        AND (NEW.estimate ? 'route_pledge' OR NEW.divert_state->'contract' ? 'route_pledge'))
  EXECUTE FUNCTION public.route_pledge_flight_status();

-- 7) Wpis w ledgerze (osobny od rozliczenia lotu) ------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rp_post(p_company uuid, p_delta numeric, p_desc text, p_ref text, p_key text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE old_claims text; own uuid;
BEGIN
  IF p_delta = 0 OR EXISTS (SELECT 1 FROM company_ledger WHERE idempotency_key = p_key) THEN RETURN; END IF;
  SELECT user_id INTO own FROM companies WHERE id = p_company FOR UPDATE;
  IF own IS NULL THEN RETURN; END IF;
  old_claims := act_as(own);
  PERFORM company_post(p_company, 'ROUTE_PLEDGE_BONUS', CASE WHEN p_delta > 0 THEN 'COMPANY_CASH' ELSE 'ROUTE_BONUS_REVENUE' END,
                       CASE WHEN p_delta > 0 THEN 'ROUTE_BONUS_REVENUE' ELSE 'COMPANY_CASH' END, p_delta, p_desc, p_ref, p_key);
  PERFORM set_config('request.jwt.claims', coalesce(nullif(old_claims, ''), '{}'), true);
END $$;

-- 8) Rozliczenie tygodnia (cron co godzinę; bez skanowania flights poza aktywnymi lotami firmy) ----------------------------------------
CREATE OR REPLACE FUNCTION public.rp_settle_company_week(p_company uuid, p_week date) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; w record; p route_pledges%ROWTYPE; res text; stake numeric; d numeric; total numeric := 0;
  cap numeric := economy_number_or('route_pledge_rep_week_cap', 3); maxf int := economy_number_or('route_pledge_max_frozen_weeks', 4)::int;
  vac boolean; rep_on boolean; n int := 0; wend timestamptz := rp_week_end(p_week);
BEGIN
  SELECT * INTO c FROM companies WHERE id = p_company FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  vac := c.vacation_starts_at IS NOT NULL AND c.vacation_starts_at < wend
         AND coalesce(c.vacation_ends_at, 'infinity'::timestamptz) > p_week::timestamp AT TIME ZONE 'UTC';
  rep_on := coalesce((SELECT value = 'true'::jsonb FROM economy_config WHERE key = 'reputation_enabled'), true);
  FOR w IN SELECT x.* FROM route_pledge_weeks x JOIN route_pledges rp ON rp.id = x.pledge_id
            WHERE x.company_id = p_company AND x.week_start = p_week AND x.settled_at IS NULL
            ORDER BY rp.created_at FOR UPDATE OF x LOOP
    SELECT * INTO p FROM route_pledges WHERE id = w.pledge_id FOR UPDATE;
    stake := rp_stake(p.streak); d := 0;
    res := CASE WHEN w.frozen THEN 'FROZEN'
                WHEN w.pax_done >= w.target_pax THEN 'MET'
                WHEN vac THEN 'FROZEN'
                WHEN w.pax_done >= rp_neutral_floor(w.target_pax) THEN 'NEAR'
                ELSE 'MISSED' END;
    IF res = 'MET' THEN d := stake; ELSIF res = 'MISSED' THEN d := -stake; END IF;
    d := greatest(-cap - total, least(cap - total, d));                       -- limit ±cap na firmę w tygodniu
    IF NOT rep_on THEN d := 0; END IF;
    total := total + d;
    UPDATE route_pledge_weeks SET result = res, rep_stake = stake, rep_delta = d, settled_at = now(),
           frozen_reason = CASE WHEN res = 'FROZEN' AND NOT frozen THEN 'VACATION' ELSE frozen_reason END,
           streak_after = CASE res WHEN 'MET' THEN p.streak + 1 WHEN 'MISSED' THEN 0 ELSE p.streak END,
           bonus_status = CASE WHEN res = 'MET' AND revenue_done > 0 THEN 'PENDING' ELSE 'NONE' END
     WHERE pledge_id = w.pledge_id AND week_start = w.week_start;
    UPDATE route_pledges SET
      streak     = CASE res WHEN 'MET' THEN streak + 1 WHEN 'MISSED' THEN 0 ELSE streak END,
      frozen_run = CASE WHEN res = 'FROZEN' THEN frozen_run + 1 ELSE 0 END
     WHERE id = p.id RETURNING * INTO p;
    -- koniec trasy: usunięta, zbyt długo zamrożona albo jej FBO jest zamknięte
    IF p.status = 'ACTIVE' AND (p.ends_after IS NOT NULL AND p.ends_after <= p_week) THEN
      UPDATE route_pledges SET status = 'ENDED', end_reason = 'DELETED', streak = 0, ended_at = now() WHERE id = p.id;
    ELSIF p.status = 'ACTIVE' AND p.frozen_run >= maxf THEN
      UPDATE route_pledges SET status = 'ENDED', end_reason = 'FROZEN_LIMIT', ended_at = now() WHERE id = p.id;
    ELSIF p.status = 'ACTIVE' AND NOT EXISTS (SELECT 1 FROM company_fobs f WHERE f.company_id = p.company_id AND f.airport_icao = p.hub_icao AND f.closed_at IS NULL) THEN
      UPDATE route_pledges SET status = 'ENDED', end_reason = 'FBO_CLOSED', ended_at = now() WHERE id = p.id;
    END IF;
    n := n + 1;
  END LOOP;
  IF total <> 0 THEN
    UPDATE company_reputation SET score = least(100, greatest(0, score + total)), updated_at = now() WHERE company_id = p_company;
  END IF;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.rp_pay_week(p_pledge uuid, p_week date) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE w route_pledge_weeks%ROWTYPE; p route_pledges%ROWTYPE; amt numeric; used numeric;
  cap numeric := economy_number_or('route_pledge_bonus_week_cap_sc', 25000);
BEGIN
  SELECT * INTO w FROM route_pledge_weeks WHERE pledge_id = p_pledge AND week_start = p_week FOR UPDATE;
  IF NOT FOUND OR w.bonus_status <> 'PENDING' THEN RETURN 0; END IF;
  SELECT * INTO p FROM route_pledges WHERE id = p_pledge;
  PERFORM 1 FROM companies WHERE id = w.company_id FOR UPDATE;               -- limit firmy liczony pod blokadą
  SELECT coalesce(sum(bonus_sc), 0) INTO used FROM route_pledge_weeks WHERE company_id = w.company_id AND week_start = p_week AND bonus_status = 'PAID';
  amt := greatest(0, least(rp_bonus_calc(w.target_pax, w.pax_done, w.revenue_done), cap - used));
  UPDATE route_pledge_weeks SET bonus_status = 'PAID', bonus_sc = amt, paid_at = now() WHERE pledge_id = w.pledge_id AND week_start = w.week_start;
  PERFORM rp_post(w.company_id, amt, 'Scheduled route bonus – ' || p.flight_number || ' ' || p.airport_a || '–' || p.airport_b
    || ' · week of ' || to_char(p_week, 'DD Mon') || ' · ' || w.pax_done || '/' || w.target_pax || ' PAX',
    p.id::text, 'routepledge:' || p.id || ':' || p_week);
  RETURN amt;
END $$;

CREATE OR REPLACE FUNCTION public.route_pledges_tick() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cur date := rp_week(now()); r record; opened int := 0; settled int := 0; paid int := 0;
  grace interval := make_interval(hours => economy_number_or('route_pledge_grace_hours', 24)::int);
  delay interval := make_interval(hours => economy_number_or('route_pledge_pay_delay_hours', 48)::int);
BEGIN
  IF NOT rp_on() THEN RETURN jsonb_build_object('enabled', false); END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('route_pledges_tick')) THEN RETURN jsonb_build_object('busy', true); END IF;
  -- a) otwórz bieżący tydzień każdej aktywnej trasy (zamraża cel i stan Freeze)
  FOR r IN SELECT p.id FROM route_pledges p WHERE p.status = 'ACTIVE' AND p.starts_week <= cur AND (p.ends_after IS NULL OR p.ends_after >= cur)
              AND NOT EXISTS (SELECT 1 FROM route_pledge_weeks w WHERE w.pledge_id = p.id AND w.week_start = cur) LOOP
    PERFORM rp_ensure_week(r.id, cur); opened := opened + 1;
  END LOOP;
  -- b) rozlicz zakończone tygodnie: gdy nie ma już zaliczanych lotów w powietrzu albo minął czas oczekiwania
  FOR r IN SELECT DISTINCT w.company_id, w.week_start FROM route_pledge_weeks w
            WHERE w.settled_at IS NULL AND w.week_start < cur
              AND (rp_week_end(w.week_start) + grace <= now()
                   OR NOT EXISTS (SELECT 1 FROM flights f WHERE f.company_id = w.company_id AND f.status IN ('DISPATCHED','EN_ROUTE','DIVERTED')
                                    AND f.estimate -> 'route_pledge' ->> 'week' = w.week_start::text))
            ORDER BY w.week_start LOOP
    settled := settled + rp_settle_company_week(r.company_id, r.week_start);
  END LOOP;
  -- c) trasy usunięte, których ostatni tydzień minął bez otwartego wiersza (np. przy wyłączonym systemie)
  UPDATE route_pledges p SET status = 'ENDED', end_reason = 'DELETED', streak = 0, ended_at = now()
   WHERE p.status = 'ACTIVE' AND p.ends_after IS NOT NULL AND p.ends_after < cur
     AND NOT EXISTS (SELECT 1 FROM route_pledge_weeks w WHERE w.pledge_id = p.id AND w.settled_at IS NULL);
  -- d) wypłaty po oknie PIREP review
  FOR r IN SELECT w.pledge_id, w.week_start FROM route_pledge_weeks w
            WHERE w.bonus_status = 'PENDING' AND rp_week_end(w.week_start) + delay <= now() ORDER BY w.week_start, w.settled_at LOOP
    PERFORM rp_pay_week(r.pledge_id, r.week_start); paid := paid + 1;
  END LOOP;
  RETURN jsonb_build_object('opened', opened, 'settled', settled, 'paid', paid);
END $$;

-- 9) CLAWBACK (CR-60): lot wypada z wyniku; wypłacony bonus korygowany osobnym wpisem --------------------------------------------------
CREATE OR REPLACE FUNCTION public.route_pledge_clawback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE fid uuid; x route_pledge_flights%ROWTYPE; w route_pledge_weeks%ROWTYPE; p route_pledges%ROWTYPE; should numeric;
BEGIN
  BEGIN
    fid := substring(NEW.idempotency_key FROM '^flight:([0-9a-fA-F-]{36}):CLAWBACK$')::uuid;
    IF fid IS NULL THEN RETURN NULL; END IF;
    SELECT * INTO x FROM route_pledge_flights WHERE flight_id = fid AND NOT voided FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE route_pledge_flights SET voided = true WHERE flight_id = fid;
    IF NOT x.counted THEN RETURN NULL; END IF;
    SELECT * INTO w FROM route_pledge_weeks WHERE pledge_id = x.pledge_id AND week_start = x.week_start FOR UPDATE;
    UPDATE route_pledge_weeks SET pax_done = greatest(0, pax_done - x.pax), flights = greatest(0, flights - 1),
           revenue_done = greatest(0, revenue_done - CASE WHEN x.bonus_eligible THEN x.revenue ELSE 0 END)
     WHERE pledge_id = w.pledge_id AND week_start = w.week_start RETURNING * INTO w;
    IF w.bonus_status = 'PAID' AND w.bonus_sc > 0 THEN
      should := least(w.bonus_sc, rp_bonus_calc(w.target_pax, w.pax_done, w.revenue_done));
      IF should < w.bonus_sc THEN
        SELECT * INTO p FROM route_pledges WHERE id = w.pledge_id;
        UPDATE route_pledge_weeks SET bonus_sc = should WHERE pledge_id = w.pledge_id AND week_start = w.week_start;
        PERFORM rp_post(w.company_id, should - w.bonus_sc, 'Scheduled route bonus corrected (PIREP review) – ' || p.flight_number,
          fid::text, 'routepledge:' || fid || ':CLAWBACK');
      END IF;
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'route_pledge_clawback: %', SQLERRM;
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS route_pledge_clawback ON public.company_ledger;
CREATE TRIGGER route_pledge_clawback AFTER INSERT ON public.company_ledger
  FOR EACH ROW WHEN (NEW.entry_type = 'FLIGHT_CLAWBACK') EXECUTE FUNCTION public.route_pledge_clawback();

-- 10) RPC gracza ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.route_pledge_create(p_from text, p_to text, p_flight_number text, p_target integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; b company_fobs%ROWTYPE; o airports%ROWTYPE; d airports%ROWTYPE; used int; slots int; nm numeric; id_ uuid;
  fr text := upper(trim(coalesce(p_from, ''))); dst text := upper(trim(coalesce(p_to, ''))); num text := upper(trim(coalesce(p_flight_number, '')));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  IF NOT rp_on() THEN RAISE EXCEPTION 'Scheduled routes are not open yet'; END IF;
  c := rp_my_airline();
  IF c.id IS NULL THEN RAISE EXCEPTION 'Scheduled routes need an airline. Freelancers cannot publish routes.'; END IF;
  PERFORM 1 FROM companies WHERE id = c.id FOR UPDATE;                         -- sloty liczone pod blokadą firmy
  SELECT * INTO b FROM company_fobs WHERE company_id = c.id AND airport_icao = fr AND closed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'The first airport must be one of your open FBOs'; END IF;
  IF b.decommission_requested_at IS NOT NULL THEN RAISE EXCEPTION 'This FBO is closing: it cannot start new routes'; END IF;
  slots := economy_number_or(CASE WHEN b.base_type = 'MAIN' THEN 'route_pledge_slots_main' ELSE 'route_pledge_slots_satellite' END,
                             CASE WHEN b.base_type = 'MAIN' THEN 5 ELSE 3 END)::int;
  SELECT count(*) INTO used FROM route_pledges WHERE company_id = c.id AND hub_icao = fr AND status = 'ACTIVE';
  IF used >= slots THEN RAISE EXCEPTION '% has no free route slot (% of % used)', fr, used, slots; END IF;
  SELECT * INTO o FROM airports WHERE icao = fr;
  SELECT * INTO d FROM airports WHERE icao = dst;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown destination airport %', dst; END IF;
  IF dst = fr THEN RAISE EXCEPTION 'Pick two different airports'; END IF;
  nm := round(airport_distance_nm(o.lat, o.lon, d.lat, d.lon)::numeric, 1);
  IF nm < economy_number_or('route_pledge_min_nm', 50) THEN
    RAISE EXCEPTION 'Route too short: % NM (minimum % NM)', round(nm), economy_number_or('route_pledge_min_nm', 50); END IF;
  IF p_target IS NULL OR p_target < economy_number_or('route_pledge_min_target', 10) OR p_target > economy_number_or('route_pledge_max_target', 20000) THEN
    RAISE EXCEPTION 'Weekly target must be between % and % PAX', economy_number_or('route_pledge_min_target', 10), economy_number_or('route_pledge_max_target', 20000); END IF;
  IF num !~ '^[A-Z][A-Z0-9]{2,7}$' THEN
    RAISE EXCEPTION 'Flight number must contain 3–8 letters or digits and start with a letter'; END IF;
  IF EXISTS (SELECT 1 FROM route_pledges WHERE company_id = c.id AND status = 'ACTIVE' AND airport_a = least(fr, dst) AND airport_b = greatest(fr, dst)) THEN
    RAISE EXCEPTION 'You already fly % – % as a scheduled route', fr, dst; END IF;
  IF EXISTS (SELECT 1 FROM route_pledges WHERE company_id = c.id AND status = 'ACTIVE' AND flight_number = num) THEN
    RAISE EXCEPTION 'Flight number % is already used by another scheduled route', num; END IF;
  INSERT INTO route_pledges (company_id, user_id, hub_icao, other_icao, flight_number, distance_nm, target_pax, starts_week)
    VALUES (c.id, c.user_id, fr, dst, num, nm, p_target, rp_week(now()) + 7) RETURNING id INTO id_;
  RETURN id_;
END $$;

-- p_action: target | freeze | unfreeze | freeze_now | delete | restore
CREATE OR REPLACE FUNCTION public.route_pledge_update(p_id uuid, p_action text, p_target integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; p route_pledges%ROWTYPE; w route_pledge_weeks%ROWTYPE; cur date := rp_week(now()); started boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  IF NOT rp_on() THEN RAISE EXCEPTION 'Scheduled routes are switched off'; END IF;
  c := rp_my_airline();
  SELECT * INTO p FROM route_pledges WHERE id = p_id AND company_id = c.id AND status = 'ACTIVE' FOR UPDATE;
  IF c.id IS NULL OR NOT FOUND THEN RAISE EXCEPTION 'Scheduled route not found'; END IF;
  IF p.ends_after IS NOT NULL AND p_action NOT IN ('restore') THEN RAISE EXCEPTION 'This route ends after this week. Restore it first.'; END IF;
  IF p.starts_week <= cur THEN w := rp_ensure_week(p.id, cur); END IF;
  CASE p_action
  WHEN 'target' THEN
    IF p_target IS NULL OR p_target < economy_number_or('route_pledge_min_target', 10) OR p_target > economy_number_or('route_pledge_max_target', 20000) THEN
      RAISE EXCEPTION 'Weekly target must be between % and % PAX', economy_number_or('route_pledge_min_target', 10), economy_number_or('route_pledge_max_target', 20000); END IF;
    IF p.starts_week > cur THEN UPDATE route_pledges SET target_pax = p_target, target_next = NULL WHERE id = p.id;   -- jeszcze nie ruszyła
    ELSE UPDATE route_pledges SET target_next = nullif(p_target, w.target_pax) WHERE id = p.id; END IF;
  WHEN 'freeze' THEN UPDATE route_pledges SET freeze_next = true WHERE id = p.id;
  WHEN 'unfreeze' THEN UPDATE route_pledges SET freeze_next = false WHERE id = p.id;
  WHEN 'freeze_now' THEN
    IF w.pledge_id IS NULL THEN RAISE EXCEPTION 'This route has not started yet'; END IF;
    IF w.frozen THEN RETURN jsonb_build_object('ok', true); END IF;
    IF rp_week_started(p.id, p.company_id, cur) THEN RAISE EXCEPTION 'This week already has a flight on the route: freeze from next week instead'; END IF;
    UPDATE route_pledge_weeks SET frozen = true, frozen_reason = 'OWNER' WHERE pledge_id = p.id AND week_start = cur;
  WHEN 'delete' THEN
    started := w.pledge_id IS NOT NULL AND NOT w.frozen AND rp_week_started(p.id, p.company_id, cur);
    IF p.starts_week > cur OR NOT started THEN                              -- nic w tym tygodniu: koniec od razu, slot wolny
      IF w.pledge_id IS NOT NULL THEN
        UPDATE route_pledge_weeks SET result = 'VOID', rep_delta = 0, settled_at = now(), streak_after = 0 WHERE pledge_id = p.id AND week_start = cur;
      END IF;
      UPDATE route_pledges SET status = 'ENDED', end_reason = CASE WHEN p.starts_week > cur THEN 'NOT_STARTED' ELSE 'DELETED' END,
             streak = 0, ended_at = now() WHERE id = p.id;
      RETURN jsonb_build_object('ok', true, 'ended', true);
    END IF;
    UPDATE route_pledges SET ends_after = cur WHERE id = p.id;              -- ten tydzień rozlicza się normalnie
  WHEN 'restore' THEN
    IF p.ends_after IS NULL THEN RETURN jsonb_build_object('ok', true); END IF;
    UPDATE route_pledges SET ends_after = NULL WHERE id = p.id;
  ELSE RAISE EXCEPTION 'Unknown action %', p_action;
  END CASE;
  RETURN jsonb_build_object('ok', true, 'ended', false);
END $$;

-- Jeden odczyt dla /bases, Dashboard, Debrief i tablicy lotów (cache 10 min w przeglądarce, odświeżane po lądowaniu, bez pollingu).
CREATE OR REPLACE FUNCTION public.my_route_pledges() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; cur date := rp_week(now()); r record; routes jsonb; hubs jsonb; rules jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  rules := jsonb_build_object(
    'bonus_pct', economy_number_or('route_pledge_bonus_pct', 0.10), 'slots_main', economy_number_or('route_pledge_slots_main', 5),
    'slots_satellite', economy_number_or('route_pledge_slots_satellite', 3), 'min_target', economy_number_or('route_pledge_min_target', 10),
    'max_target', economy_number_or('route_pledge_max_target', 20000), 'min_nm', economy_number_or('route_pledge_min_nm', 50),
    'neutral_pct', economy_number_or('route_pledge_neutral_pct', 0.8), 'rep_base', economy_number_or('route_pledge_rep_base', 0.5),
    'rep_step', economy_number_or('route_pledge_rep_step', 0.1), 'rep_streak_cap', economy_number_or('route_pledge_rep_streak_cap', 5),
    'rep_week_cap', economy_number_or('route_pledge_rep_week_cap', 3), 'bonus_week_cap_sc', economy_number_or('route_pledge_bonus_week_cap_sc', 25000),
    'pay_delay_hours', economy_number_or('route_pledge_pay_delay_hours', 48), 'max_frozen_weeks', economy_number_or('route_pledge_max_frozen_weeks', 4));
  c := rp_my_airline();
  IF c.id IS NULL OR NOT rp_on() THEN
    RETURN jsonb_build_object('enabled', rp_on(), 'eligible', c.id IS NOT NULL, 'week_start', cur, 'week_end', rp_week_end(cur), 'rules', rules,
                              'hubs', '[]'::jsonb, 'routes', '[]'::jsonb, 'server_time', floor(extract(epoch FROM clock_timestamp()) * 1000));
  END IF;
  FOR r IN SELECT id FROM route_pledges WHERE company_id = c.id AND status = 'ACTIVE' AND starts_week <= cur LOOP
    PERFORM rp_ensure_week(r.id, cur);
  END LOOP;
  SELECT coalesce(jsonb_agg(jsonb_build_object('icao', f.airport_icao, 'base_type', f.base_type,
           'slots', CASE WHEN f.base_type = 'MAIN' THEN economy_number_or('route_pledge_slots_main', 5) ELSE economy_number_or('route_pledge_slots_satellite', 3) END,
           'used', (SELECT count(*) FROM route_pledges p WHERE p.company_id = c.id AND p.hub_icao = f.airport_icao AND p.status = 'ACTIVE'),
           'closing', f.decommission_requested_at IS NOT NULL) ORDER BY f.base_type, f.airport_icao), '[]'::jsonb)
    INTO hubs FROM company_fobs f WHERE f.company_id = c.id AND f.closed_at IS NULL;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'hub_icao', p.hub_icao, 'other_icao', p.other_icao, 'flight_number', p.flight_number, 'distance_nm', round(p.distance_nm),
      'target_pax', p.target_pax, 'target_next', p.target_next, 'freeze_next', p.freeze_next, 'streak', p.streak, 'stake', rp_stake(p.streak),
      'starts_week', p.starts_week, 'ends_after', p.ends_after, 'created_at', p.created_at,
      'week', CASE WHEN w.pledge_id IS NOT NULL THEN jsonb_build_object('target', w.target_pax, 'frozen', w.frozen, 'pax', w.pax_done,
                'flights', w.flights, 'revenue', w.revenue_done, 'neutral_floor', rp_neutral_floor(w.target_pax),
                'bonus_now', rp_bonus_calc(w.target_pax, w.pax_done, w.revenue_done),
                'can_freeze_now', NOT w.frozen AND NOT rp_week_started(p.id, p.company_id, cur)) END,
      'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('week', h.week_start, 'result', h.result, 'pax', h.pax_done, 'target', h.target_pax,
                     'rep_delta', h.rep_delta, 'bonus_status', h.bonus_status, 'bonus_sc', h.bonus_sc) ORDER BY h.week_start DESC), '[]'::jsonb)
                    FROM (SELECT * FROM route_pledge_weeks h WHERE h.pledge_id = p.id AND h.settled_at IS NOT NULL ORDER BY h.week_start DESC LIMIT 6) h)
    ) ORDER BY p.created_at), '[]'::jsonb) INTO routes
    FROM route_pledges p LEFT JOIN route_pledge_weeks w ON w.pledge_id = p.id AND w.week_start = cur
   WHERE p.company_id = c.id AND p.status = 'ACTIVE';
  RETURN jsonb_build_object('enabled', true, 'eligible', true, 'week_start', cur, 'week_end', rp_week_end(cur), 'rules', rules,
    'hubs', hubs, 'routes', routes,
    'last_week', (SELECT coalesce(jsonb_agg(jsonb_build_object('flight_number', p.flight_number, 'result', w.result, 'rep_delta', w.rep_delta,
                    'bonus_status', w.bonus_status, 'bonus_sc', w.bonus_sc)), '[]'::jsonb)
                    FROM route_pledge_weeks w JOIN route_pledges p ON p.id = w.pledge_id WHERE w.company_id = c.id AND w.week_start = cur - 7),
    'server_time', floor(extract(epoch FROM clock_timestamp()) * 1000));
END $$;

-- Dossier (publiczny): tylko numer, para, seria i stan tygodnia. Bez celów PAX i liczb (CR-55 D7).
CREATE OR REPLACE FUNCTION public.company_routes_public(p_icao text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN NOT rp_on() THEN '[]'::jsonb ELSE coalesce((
    SELECT jsonb_agg(jsonb_build_object('flight_number', p.flight_number, 'hub_icao', p.hub_icao, 'other_icao', p.other_icao,
             'streak', p.streak, 'since', p.starts_week, 'started', p.starts_week <= rp_week(now()),
             'frozen', coalesce(w.frozen, false), 'ending', p.ends_after IS NOT NULL) ORDER BY p.streak DESC, p.created_at)
      FROM companies c JOIN route_pledges p ON p.company_id = c.id AND p.status = 'ACTIVE'
      LEFT JOIN route_pledge_weeks w ON w.pledge_id = p.id AND w.week_start = rp_week(now())
     WHERE c.icao_code = upper(p_icao) AND NOT c.is_personal AND c.business_type = 'AIRLINE'), '[]'::jsonb) END $$;

-- 11) Uprawnienia ----------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.rp_on(), public.rp_week(timestamptz), public.rp_week_end(date), public.rp_num(jsonb), public.rp_stake(integer),
  public.rp_neutral_floor(integer), public.rp_bonus_calc(integer,integer,numeric), public.rp_my_airline(), public.rp_ensure_week(uuid,date),
  public.rp_week_started(uuid,uuid,date), public.route_pledge_stamp(), public.route_pledge_count(uuid), public.route_pledge_flight_status(),
  public.rp_post(uuid,numeric,text,text,text), public.rp_settle_company_week(uuid,date), public.rp_pay_week(uuid,date), public.route_pledges_tick(),
  public.route_pledge_clawback(), public.route_pledge_create(text,text,text,integer), public.route_pledge_update(uuid,text,integer),
  public.my_route_pledges(), public.company_routes_public(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.route_pledge_create(text,text,text,integer), public.route_pledge_update(uuid,text,integer),
  public.my_route_pledges(), public.company_routes_public(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.route_pledges_tick() TO service_role;

-- 12) Cron: co godzinę (otwarcie tygodnia, rozliczenie po niedzieli, wypłata po 48 h). Powtórne uruchomienie nie dubluje zadania.
DO $$ BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'smoothsky-route-pledges';
  PERFORM cron.schedule('smoothsky-route-pledges', '7 * * * *', 'SELECT public.route_pledges_tick()');
END $$;

COMMIT;
NOTIFY pgrst, 'reload schema';

-- Kontrola (tylko odczyt)
SELECT key, value FROM public.economy_config WHERE key LIKE 'route_pledge%' ORDER BY key;
SELECT jobname, schedule FROM cron.job WHERE jobname = 'smoothsky-route-pledges';
