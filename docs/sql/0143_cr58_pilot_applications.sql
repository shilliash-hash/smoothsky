-- 0143 · CR-58 Pilot Applications & Approval (rekrutacja pilotów przez podania)
-- Ręczna, powtarzalna migracja (PROD). Jedna transakcja: jeśli którakolwiek kotwica nie pasuje, nic się nie zmienia.
-- Kolejność wdrożenia: ten plik na PROD → frontend na GitHub main. Wymaga: 0024/0025/0034 (kariera pilota), 0105 (CR-30),
-- 0128 (flight_career_facts).
--
-- Decyzje Maćka (2026-12-12):
--   * jeden tryb rekrutacji `companies.hiring_mode` = closed / approval (domyślny) / open, wspólny dla Roster i Freelance;
--   * przy wdrożeniu freelancerzy aktywni w ostatnich 30 dniach dostają dostęp (PROD: 0 osób, kod bezpieczny dla zera);
--   * pilot klika „Apply” przy obu formach i widzi odpowiedź w /profile; właściciel akceptuje z kartą kariery kandydata;
--   * właściciel widzi listę swoich pilotów i może zwolnić (z blokadą ponownego podania, którą może zdjąć).
--
-- Zakres:
--   * companies.hiring_mode + companies.recruit_pending (licznik kropki właściciela, przychodzi w istniejącym companyQuery);
--     is_hiring zostaje i jest synchronizowany triggerem (stary set_company_hiring nadal działa).
--   * profiles.recruit_unseen (licznik kropki pilota, przychodzi w istniejącym ensure_my_profile).
--   * Tabele serwerowe (RLS bez polityk, odczyt/zapis wyłącznie przez RPC SECURITY DEFINER):
--     pilot_applications, pilot_freelance_access, pilot_company_bans, pilot_membership_events (audyt).
--   * RPC: apply_to_airline, withdraw_application, decide_application, company_applications, applicant_career_card,
--     company_pilots, dismiss_pilot, lift_pilot_ban, leave_freelance, mark_recruitment_seen, set_company_recruitment.
--   * Zmienione: pilot_mode_for (FREELANCE tylko z dostępem albo w trybie open, bez blokady), join_roster (= podanie Roster),
--     leave_roster (+ wpis audytu), hiring_companies (+ tryb i status mojego podania), my_pilot_profile (+ podania i dostęp).
--   * pilot_operations (łatki kotwicowe /*CR58:…*/): skan floty tylko linii, do których pilot ma dostęp (zamiast całej
--     floty świata), wartość udziałów z JEDNEGO wywołania leaderboard_totals() zamiast jednego na każdy udział.
--   * Indeksy: fleet_aircraft(company_id) aktywnych maszyn, pilot_ledger(user_id, id DESC).
-- Nie zmienia: company_ledger, sald, rozliczeń, zamrożonych wycen (flights.pilot_mode / pilot_commission_pct są zamrażane
-- przy dispatchu, więc zwolnienie nie dotyka trwających lotów), ACARS, CR-55.
--
-- Rollback (gdyby był potrzebny; najpierw zapisz pg_get_functiondef zmienianych funkcji sprzed 0143):
--   DROP FUNCTION IF EXISTS public.apply_to_airline(uuid,text,text), public.withdraw_application(uuid),
--     public.decide_application(uuid,boolean,text), public.company_applications(timestamptz,uuid),
--     public.applicant_career_card(uuid,timestamptz,uuid), public.company_pilots(), public.dismiss_pilot(uuid,text,boolean),
--     public.lift_pilot_ban(uuid), public.leave_freelance(uuid), public.mark_recruitment_seen(),
--     public.set_company_recruitment(text,numeric,numeric), public.pilot_company_scope(uuid), public.cr58_career_summary(uuid),
--     public.cr58_expire_company(uuid), public.cr58_company_hiring_sync();
--   + przywrócenie pilot_mode_for / join_roster / leave_roster / hiring_companies / my_pilot_profile / pilot_operations.
--   Tabele i kolumny mogą zostać (nic ich nie czyta po przywróceniu funkcji).

BEGIN;

DO $pre$ BEGIN
  IF to_regclass('public.flight_career_facts') IS NULL THEN RAISE EXCEPTION '0143 needs 0128 (flight_career_facts) first'; END IF;
  IF to_regprocedure('public.assert_aircraft_company_open(uuid)') IS NULL THEN RAISE EXCEPTION '0143 needs 0105 (CR-30) first'; END IF;
  IF to_regprocedure('public.pilot_mode_for(uuid,uuid)') IS NULL THEN RAISE EXCEPTION '0143 needs pilot careers (0025) first'; END IF;
END $pre$;

-- 1) Kolumny -------------------------------------------------------------------------------------------------------------
DO $cols$
DECLARE first_run boolean := NOT EXISTS (SELECT 1 FROM information_schema.columns
  WHERE table_schema='public' AND table_name='companies' AND column_name='hiring_mode');
BEGIN
  IF first_run THEN
    ALTER TABLE public.companies ADD COLUMN hiring_mode text NOT NULL DEFAULT 'approval'
      CONSTRAINT companies_hiring_mode_check CHECK (hiring_mode IN ('closed','approval','open'));
    -- Dzisiejszy wybór właściciela zostaje: rekrutująca linia → approval, nierekrutująca → closed.
    UPDATE public.companies SET hiring_mode = CASE WHEN is_hiring THEN 'approval' ELSE 'closed' END;
  END IF;
END $cols$;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS recruit_pending integer NOT NULL DEFAULT 0;
ALTER TABLE public.profiles  ADD COLUMN IF NOT EXISTS recruit_unseen  integer NOT NULL DEFAULT 0;
DO $chk$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='companies_recruit_pending_check') THEN
    ALTER TABLE public.companies ADD CONSTRAINT companies_recruit_pending_check CHECK (recruit_pending >= 0); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='profiles_recruit_unseen_check') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT profiles_recruit_unseen_check CHECK (recruit_unseen >= 0); END IF;
END $chk$;

-- is_hiring <-> hiring_mode (stary klient i stare funkcje dalej widzą is_hiring)
CREATE OR REPLACE FUNCTION public.cr58_company_hiring_sync() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_hiring AND NEW.hiring_mode = 'closed' THEN NEW.hiring_mode := 'approval'; END IF;
    NEW.is_hiring := NEW.hiring_mode <> 'closed';
  ELSIF NEW.hiring_mode IS DISTINCT FROM OLD.hiring_mode THEN
    NEW.is_hiring := NEW.hiring_mode <> 'closed';
  ELSIF NEW.is_hiring IS DISTINCT FROM OLD.is_hiring THEN
    NEW.hiring_mode := CASE WHEN NEW.is_hiring THEN 'approval' ELSE 'closed' END;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cr58_company_hiring_sync() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS companies_cr58_hiring_sync ON public.companies;
CREATE TRIGGER companies_cr58_hiring_sync BEFORE INSERT OR UPDATE OF hiring_mode, is_hiring ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.cr58_company_hiring_sync();

-- 2) Tabele serwerowe ----------------------------------------------------------------------------------------------------
DO $tables$
DECLARE first_run boolean := to_regclass('public.pilot_freelance_access') IS NULL;
BEGIN
  CREATE TABLE IF NOT EXISTS public.pilot_applications (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pilot_id       uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    requested_mode text NOT NULL CHECK (requested_mode IN ('ROSTER','FREELANCE')),
    message        text CHECK (char_length(message) <= 280),
    status         text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','REJECTED','WITHDRAWN','EXPIRED')),
    owner_reply    text CHECK (char_length(owner_reply) <= 280),
    created_at     timestamptz NOT NULL DEFAULT now(),
    decided_at     timestamptz,
    decided_by     uuid
  );
  CREATE UNIQUE INDEX IF NOT EXISTS pilot_applications_one_pending ON public.pilot_applications (pilot_id, company_id) WHERE status = 'PENDING';
  CREATE INDEX IF NOT EXISTS pilot_applications_company_pending ON public.pilot_applications (company_id, created_at DESC, id DESC) WHERE status = 'PENDING';
  CREATE INDEX IF NOT EXISTS pilot_applications_pilot ON public.pilot_applications (pilot_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS public.pilot_freelance_access (
    pilot_id       uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    application_id uuid REFERENCES public.pilot_applications(id) ON DELETE SET NULL,
    granted_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (pilot_id, company_id)
  );
  CREATE INDEX IF NOT EXISTS pilot_freelance_access_company ON public.pilot_freelance_access (company_id, granted_at DESC);

  CREATE TABLE IF NOT EXISTS public.pilot_company_bans (
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    pilot_id   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    banned_at  timestamptz NOT NULL DEFAULT now(),
    reason     text CHECK (char_length(reason) <= 280),
    PRIMARY KEY (company_id, pilot_id)
  );
  CREATE INDEX IF NOT EXISTS pilot_company_bans_pilot ON public.pilot_company_bans (pilot_id);

  CREATE TABLE IF NOT EXISTS public.pilot_membership_events (
    id         bigserial PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    pilot_id   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    event      text NOT NULL CHECK (event IN ('JOINED','LEFT','DISMISSED','BAN_LIFTED','GRANDFATHERED')),
    mode       text CHECK (mode IN ('ROSTER','FREELANCE')),
    reason     text CHECK (char_length(reason) <= 280),
    actor_id   uuid,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS pilot_membership_events_pilot ON public.pilot_membership_events (pilot_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS pilot_membership_events_company ON public.pilot_membership_events (company_id, pilot_id, created_at DESC);

  -- Decyzja Maćka: freelancerzy aktywni w ostatnich 30 dniach zachowują dostęp. Tylko przy pierwszym uruchomieniu,
  -- żeby ponowne uruchomienie 0143 nie przywróciło dostępu zwolnionym pilotom.
  IF first_run THEN
    WITH g AS (
      SELECT DISTINCT f.pilot_id, f.company_id
      FROM public.flights f
      JOIN public.companies c ON c.id = f.company_id AND NOT c.is_personal AND c.user_id <> f.pilot_id
      JOIN public.profiles p ON p.id = f.pilot_id AND p.career_role = 'PILOT_ONLY'
      WHERE f.pilot_mode = 'FREELANCE' AND f.created_at > now() - interval '30 days'),
    ins AS (INSERT INTO public.pilot_freelance_access (pilot_id, company_id) SELECT pilot_id, company_id FROM g
            ON CONFLICT DO NOTHING RETURNING pilot_id, company_id)
    INSERT INTO public.pilot_membership_events (company_id, pilot_id, event, mode)
    SELECT company_id, pilot_id, 'GRANDFATHERED', 'FREELANCE' FROM ins;
  END IF;
END $tables$;

ALTER TABLE public.pilot_applications      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pilot_freelance_access  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pilot_company_bans      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pilot_membership_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pilot_applications, public.pilot_freelance_access, public.pilot_company_bans, public.pilot_membership_events
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.pilot_membership_events_id_seq FROM PUBLIC, anon, authenticated;

-- Indeksy pod gorące ścieżki pilota (małe tabele, zwykły CREATE INDEX wystarcza)
CREATE INDEX IF NOT EXISTS fleet_aircraft_company_active ON public.fleet_aircraft (company_id) WHERE returned_at IS NULL;
CREATE INDEX IF NOT EXISTS pilot_ledger_user_id_desc ON public.pilot_ledger (user_id, id DESC);

-- 3) Uprawnienia do floty ------------------------------------------------------------------------------------------------
DO $mode$
DECLARE d text := pg_get_functiondef('public.pilot_mode_for(uuid,uuid)'::regprocedure);
BEGIN
  IF position('/*CR58:mode*/' IN d) = 0 AND position('p.roster_company_id IS NULL AND c.is_hiring THEN ''FREELANCE''' IN d) = 0 THEN
    RAISE EXCEPTION 'CR58: pilot_mode_for differs from the 0025 baseline — check PROD definition before applying';
  END IF;
END $mode$;

CREATE OR REPLACE FUNCTION public.pilot_mode_for(p_user uuid, p_aircraft uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
SELECT CASE WHEN c.is_personal AND c.user_id=p_user THEN 'PERSONAL'
 WHEN NOT c.is_personal AND c.user_id<>p_user AND c.id=p.roster_company_id THEN 'ROSTER'
 WHEN NOT c.is_personal AND c.user_id<>p_user AND p.roster_company_id IS NULL /*CR58:mode*/
  AND NOT EXISTS (SELECT 1 FROM pilot_company_bans b WHERE b.company_id=c.id AND b.pilot_id=p_user)
  AND (c.hiring_mode='open' OR EXISTS (SELECT 1 FROM pilot_freelance_access g WHERE g.pilot_id=p_user AND g.company_id=c.id))
  THEN 'FREELANCE' END
FROM fleet_aircraft a JOIN companies c ON c.id=a.company_id JOIN profiles p ON p.id=p_user
WHERE a.id=p_aircraft AND a.returned_at IS NULL AND p.career_role='PILOT_ONLY' $$;

-- Linie, których floty pilot może w ogóle zobaczyć (zawężenie skanu w pilot_operations; pilot_mode_for nadal rozstrzyga)
CREATE OR REPLACE FUNCTION public.pilot_company_scope(p_user uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(array_agg(DISTINCT x.id), '{}') FROM (
    SELECT c.id FROM companies c WHERE c.user_id = p_user AND c.is_personal
    UNION ALL SELECT p.roster_company_id FROM profiles p WHERE p.id = p_user AND p.career_role = 'PILOT_ONLY' AND p.roster_company_id IS NOT NULL
    UNION ALL SELECT g.company_id FROM pilot_freelance_access g JOIN profiles p ON p.id = g.pilot_id
      WHERE g.pilot_id = p_user AND p.career_role = 'PILOT_ONLY' AND p.roster_company_id IS NULL
    UNION ALL SELECT c.id FROM companies c JOIN profiles p ON p.id = p_user AND p.career_role = 'PILOT_ONLY' AND p.roster_company_id IS NULL
      WHERE c.hiring_mode = 'open' AND NOT c.is_personal AND c.user_id <> p_user) x $$;
REVOKE ALL ON FUNCTION public.pilot_company_scope(uuid) FROM PUBLIC, anon, authenticated;

-- 4) Pomocnicze -----------------------------------------------------------------------------------------------------------
-- Wygasza podania starsze niż 14 dni w danej linii i odtwarza dokładny licznik kropki (samonaprawa licznika).
CREATE OR REPLACE FUNCTION public.cr58_expire_company(p_company uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE pilot_applications SET status = 'EXPIRED', decided_at = now()
   WHERE company_id = p_company AND status = 'PENDING' AND created_at < now() - interval '14 days';
  UPDATE companies c SET recruit_pending = (SELECT count(*) FROM pilot_applications a WHERE a.company_id = c.id AND a.status = 'PENDING')
   WHERE c.id = p_company;
END $$;
REVOKE ALL ON FUNCTION public.cr58_expire_company(uuid) FROM PUBLIC, anon, authenticated;

-- Agregaty kariery (te same reguły co get_my_pilot_career z 0128), bez kwot i rozliczeń.
CREATE OR REPLACE FUNCTION public.cr58_career_summary(p_pilot uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH facts AS (SELECT x.* FROM flight_career_facts x WHERE x.operator_id = p_pilot)
  SELECT jsonb_build_object(
    'flights', (SELECT count(*) FROM facts),
    'acars_flights', (SELECT count(*) FROM facts WHERE is_acars),
    'hours', (SELECT round(coalesce(sum(minutes), 0) / 60.0, 1) FROM facts),
    'distance_nm', (SELECT coalesce(sum(distance_nm), 0) FROM facts),
    'avg_vs', (SELECT round(avg(landing_vs_abs)) FROM facts),
    'best_vs', (SELECT min(landing_vs_abs) FROM facts),
    'grades', (SELECT jsonb_build_object(
        'butter', count(*) FILTER (WHERE landing_grade = 'BUTTER'),
        'smooth', count(*) FILTER (WHERE landing_grade = 'SMOOTH'),
        'normal', count(*) FILTER (WHERE landing_grade = 'NORMAL'),
        'hard',   count(*) FILTER (WHERE landing_grade = 'HARD')) FROM facts),
    'last_flight_at', (SELECT max(completed_at) FROM facts)) $$;
REVOKE ALL ON FUNCTION public.cr58_career_summary(uuid) FROM PUBLIC, anon, authenticated;

-- 5) Pilot: podanie, wycofanie, wyjście -----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_to_airline(p_company uuid, p_mode text, p_message text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); p profiles; c companies; msg text; app_id uuid; r record; cooldown timestamptz;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('ROSTER','FREELANCE') THEN RAISE EXCEPTION 'Choose Roster or Freelance'; END IF;
  msg := nullif(btrim(regexp_replace(coalesce(p_message, ''), '[[:cntrl:][:space:]]+', ' ', 'g')), '');
  IF char_length(msg) > 280 THEN RAISE EXCEPTION 'Message is limited to 280 characters'; END IF;
  SELECT * INTO p FROM profiles WHERE id = uid FOR UPDATE;
  IF NOT FOUND OR p.career_role IS DISTINCT FROM 'PILOT_ONLY' THEN RAISE EXCEPTION 'Only Pilot Only careers can apply to airlines'; END IF;
  SELECT * INTO c FROM companies WHERE id = p_company FOR UPDATE;
  IF NOT FOUND OR c.is_personal OR c.user_id = uid THEN RAISE EXCEPTION 'Airline not found'; END IF;
  IF c.hiring_mode = 'closed' THEN RAISE EXCEPTION 'This airline is not recruiting'; END IF;
  IF EXISTS (SELECT 1 FROM pilot_company_bans WHERE company_id = c.id AND pilot_id = uid) THEN
    RAISE EXCEPTION 'This airline is not accepting your applications'; END IF;
  IF p.roster_company_id IS NOT NULL THEN
    RAISE EXCEPTION '%', CASE WHEN p_mode = 'ROSTER' THEN 'End your current contract first' ELSE 'Roster pilots cannot fly freelance' END; END IF;
  IF p_mode = 'FREELANCE' THEN
    IF EXISTS (SELECT 1 FROM pilot_freelance_access WHERE pilot_id = uid AND company_id = c.id) THEN RAISE EXCEPTION 'You already fly freelance for this airline'; END IF;
    IF c.hiring_mode = 'open' THEN RAISE EXCEPTION 'This airline is open: fly freelance without applying'; END IF;
  END IF;

  -- Własne przeterminowane podania → EXPIRED (zwalnia limit i unikalność); liczniki tych linii odtwarzane.
  FOR r IN UPDATE pilot_applications SET status = 'EXPIRED', decided_at = now()
           WHERE pilot_id = uid AND status = 'PENDING' AND created_at < now() - interval '14 days' RETURNING company_id LOOP
    UPDATE companies SET recruit_pending = greatest(recruit_pending - 1, 0) WHERE id = r.company_id;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pilot_applications WHERE pilot_id = uid AND company_id = c.id AND status = 'PENDING') THEN
    RAISE EXCEPTION 'You already have a pending application with this airline'; END IF;
  IF (SELECT count(*) FROM pilot_applications WHERE pilot_id = uid AND status = 'PENDING') >= 3 THEN
    RAISE EXCEPTION 'You can have at most 3 pending applications'; END IF;
  SELECT max(decided_at) + interval '7 days' INTO cooldown FROM pilot_applications
   WHERE pilot_id = uid AND company_id = c.id AND status = 'REJECTED';
  IF cooldown > now() THEN RAISE EXCEPTION 'You can apply to this airline again after % UTC', to_char(cooldown AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI'); END IF;

  IF c.hiring_mode = 'open' THEN   -- tylko ROSTER (FREELANCE odrzucone wyżej): od razu przyjęte, ten sam ślad audytu
    INSERT INTO pilot_applications (pilot_id, company_id, requested_mode, message, status, decided_at)
    VALUES (uid, c.id, 'ROSTER', msg, 'ACCEPTED', now()) RETURNING id INTO app_id;
    UPDATE profiles SET roster_company_id = c.id, roster_joined_at = now() WHERE id = uid;
    FOR r IN UPDATE pilot_applications SET status = 'WITHDRAWN', decided_at = now()
             WHERE pilot_id = uid AND status = 'PENDING' AND requested_mode = 'ROSTER' RETURNING company_id LOOP
      UPDATE companies SET recruit_pending = greatest(recruit_pending - 1, 0) WHERE id = r.company_id;
    END LOOP;
    INSERT INTO pilot_membership_events (company_id, pilot_id, event, mode, actor_id) VALUES (c.id, uid, 'JOINED', 'ROSTER', uid);
    RETURN jsonb_build_object('id', app_id, 'status', 'ACCEPTED');
  END IF;

  INSERT INTO pilot_applications (pilot_id, company_id, requested_mode, message)
  VALUES (uid, c.id, p_mode, msg) RETURNING id INTO app_id;
  UPDATE companies SET recruit_pending = recruit_pending + 1 WHERE id = c.id;
  RETURN jsonb_build_object('id', app_id, 'status', 'PENDING');
END $$;

CREATE OR REPLACE FUNCTION public.withdraw_application(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); a pilot_applications;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO a FROM pilot_applications WHERE id = p_id AND pilot_id = uid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Application not found'; END IF;
  IF a.status <> 'PENDING' THEN RAISE EXCEPTION 'Only a pending application can be withdrawn'; END IF;
  PERFORM 1 FROM companies WHERE id = a.company_id FOR UPDATE;
  UPDATE pilot_applications SET status = 'WITHDRAWN', decided_at = now() WHERE id = a.id;
  UPDATE companies SET recruit_pending = greatest(recruit_pending - 1, 0) WHERE id = a.company_id;
END $$;

CREATE OR REPLACE FUNCTION public.leave_freelance(p_company uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid();
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  DELETE FROM pilot_freelance_access WHERE pilot_id = uid AND company_id = p_company;
  IF NOT FOUND THEN RAISE EXCEPTION 'You do not fly freelance for this airline'; END IF;
  UPDATE fleet_aircraft SET reserved_by = NULL, reserved_until = NULL WHERE reserved_by = uid AND company_id = p_company;
  INSERT INTO pilot_membership_events (company_id, pilot_id, event, mode, actor_id) VALUES (p_company, uid, 'LEFT', 'FREELANCE', uid);
END $$;

DO $leave$
DECLARE d text := pg_get_functiondef('public.leave_roster()'::regprocedure);
BEGIN
  IF position('/*CR58:leave*/' IN d) = 0 AND position('UPDATE profiles SET roster_company_id=NULL, roster_joined_at=NULL WHERE id=auth.uid()' IN d) = 0 THEN
    RAISE EXCEPTION 'CR58: leave_roster differs from the 0024 baseline';
  END IF;
END $leave$;
CREATE OR REPLACE FUNCTION public.leave_roster() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); cid uuid; /*CR58:leave*/
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT roster_company_id INTO cid FROM profiles WHERE id = uid FOR UPDATE;
  UPDATE profiles SET roster_company_id=NULL, roster_joined_at=NULL WHERE id=auth.uid();
  IF cid IS NOT NULL THEN
    UPDATE fleet_aircraft SET reserved_by = NULL, reserved_until = NULL WHERE reserved_by = uid AND company_id = cid;
    INSERT INTO pilot_membership_events (company_id, pilot_id, event, mode, actor_id) VALUES (cid, uid, 'LEFT', 'ROSTER', uid);
  END IF;
END $$;

-- Stary klient: „Sign contract” = podanie Roster (w trybie approval nie wpuszcza już bez zgody właściciela).
DO $join$
DECLARE d text := pg_get_functiondef('public.join_roster(uuid)'::regprocedure);
BEGIN
  IF position('/*CR58:join*/' IN d) = 0 AND position('UPDATE profiles SET roster_company_id=p_company' IN d) = 0 THEN
    RAISE EXCEPTION 'CR58: join_roster differs from the 0024 baseline';
  END IF;
END $join$;
CREATE OR REPLACE FUNCTION public.join_roster(p_company uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN PERFORM public.apply_to_airline(p_company, 'ROSTER', NULL); /*CR58:join*/ END $$;

CREATE OR REPLACE FUNCTION public.mark_recruitment_seen() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE profiles SET recruit_unseen = 0 WHERE id = auth.uid() AND recruit_unseen <> 0 $$;

-- 6) Właściciel -----------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_company_recruitment(p_mode text, p_roster numeric, p_freelance numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('closed','approval','open') THEN RAISE EXCEPTION 'Unknown recruitment mode'; END IF;
  PERFORM public.set_company_hiring(p_mode <> 'closed', p_roster, p_freelance);   -- walidacja prowizji i właściciela jak dziś
  UPDATE companies SET hiring_mode = p_mode WHERE user_id = auth.uid() AND NOT is_personal;
END $$;

CREATE OR REPLACE FUNCTION public.decide_application(p_id uuid, p_accept boolean, p_reply text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); a pilot_applications; c companies; p profiles; reply text; r record;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_accept IS NULL THEN RAISE EXCEPTION 'Accept or reject'; END IF;
  reply := nullif(btrim(regexp_replace(coalesce(p_reply, ''), '[[:cntrl:][:space:]]+', ' ', 'g')), '');
  IF char_length(reply) > 280 THEN RAISE EXCEPTION 'Reply is limited to 280 characters'; END IF;
  SELECT * INTO a FROM pilot_applications WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Application not found'; END IF;
  -- Kolejność blokad jak w apply_to_airline: profil pilota → linia → podanie.
  SELECT * INTO p FROM profiles WHERE id = a.pilot_id FOR UPDATE;
  SELECT * INTO c FROM companies WHERE id = a.company_id AND user_id = uid AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Application not found'; END IF;
  SELECT * INTO a FROM pilot_applications WHERE id = p_id FOR UPDATE;
  IF a.status <> 'PENDING' THEN RAISE EXCEPTION 'This application was already %', lower(a.status); END IF;

  UPDATE companies SET recruit_pending = greatest(recruit_pending - 1, 0) WHERE id = c.id;
  IF a.created_at < now() - interval '14 days' THEN
    UPDATE pilot_applications SET status = 'EXPIRED', decided_at = now() WHERE id = a.id;
    RETURN jsonb_build_object('status', 'EXPIRED');
  END IF;
  IF NOT p_accept THEN
    UPDATE pilot_applications SET status = 'REJECTED', owner_reply = reply, decided_at = now(), decided_by = uid WHERE id = a.id;
    UPDATE profiles SET recruit_unseen = recruit_unseen + 1 WHERE id = a.pilot_id;
    RETURN jsonb_build_object('status', 'REJECTED');
  END IF;
  -- Kandydat zdążył zmienić karierę albo podpisać kontrakt gdzie indziej → podanie nieaktualne (nie błąd, licznik już zdjęty).
  IF p.career_role IS DISTINCT FROM 'PILOT_ONLY' OR p.roster_company_id IS NOT NULL THEN
    UPDATE pilot_applications SET status = 'WITHDRAWN', decided_at = now() WHERE id = a.id;
    RETURN jsonb_build_object('status', 'WITHDRAWN', 'reason', 'pilot_unavailable');
  END IF;

  UPDATE pilot_applications SET status = 'ACCEPTED', owner_reply = reply, decided_at = now(), decided_by = uid WHERE id = a.id;
  DELETE FROM pilot_company_bans WHERE company_id = c.id AND pilot_id = a.pilot_id;   -- akceptacja zdejmuje blokadę
  IF a.requested_mode = 'ROSTER' THEN
    UPDATE profiles SET roster_company_id = c.id, roster_joined_at = now() WHERE id = a.pilot_id;
    FOR r IN UPDATE pilot_applications SET status = 'WITHDRAWN', decided_at = now()
             WHERE pilot_id = a.pilot_id AND status = 'PENDING' AND requested_mode = 'ROSTER' RETURNING company_id LOOP
      UPDATE companies SET recruit_pending = greatest(recruit_pending - 1, 0) WHERE id = r.company_id;
    END LOOP;
  ELSE
    INSERT INTO pilot_freelance_access (pilot_id, company_id, application_id) VALUES (a.pilot_id, c.id, a.id) ON CONFLICT DO NOTHING;
  END IF;
  UPDATE profiles SET recruit_unseen = recruit_unseen + 1 WHERE id = a.pilot_id;
  INSERT INTO pilot_membership_events (company_id, pilot_id, event, mode, actor_id) VALUES (c.id, a.pilot_id, 'JOINED', a.requested_mode, uid);
  RETURN jsonb_build_object('status', 'ACCEPTED');
END $$;

-- Lista podań: keyset po (created_at, id), 20 na stronę, wąska projekcja (bez JSONB lotów).
CREATE OR REPLACE FUNCTION public.company_applications(p_before_ts timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); cid uuid; rows jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT id INTO cid FROM companies WHERE user_id = uid AND NOT is_personal;
  IF cid IS NULL THEN RETURN jsonb_build_object('items', '[]'::jsonb, 'next', NULL); END IF;
  IF p_before_ts IS NULL THEN PERFORM cr58_expire_company(cid); END IF;   -- pierwsza strona: wygaś stare + odtwórz licznik
  SELECT coalesce(jsonb_agg(x ORDER BY (x->>'created_at')::timestamptz DESC, x->>'id' DESC), '[]') INTO rows FROM (
    SELECT jsonb_build_object('id', a.id, 'pilot_id', a.pilot_id, 'callsign', p.callsign, 'home_icao', p.pilot_home_icao,
      'mode', a.requested_mode, 'message', a.message, 'created_at', a.created_at,
      'type_ratings', to_jsonb(p.type_ratings),
      'hours', s.hours, 'flights', s.flights, 'graded', s.graded, 'butter_smooth', s.bs, 'hard', s.hard,
      'previously_dismissed', EXISTS (SELECT 1 FROM pilot_membership_events e WHERE e.company_id = cid AND e.pilot_id = a.pilot_id AND e.event = 'DISMISSED')) x
    FROM pilot_applications a
    JOIN profiles p ON p.id = a.pilot_id
    CROSS JOIN LATERAL (SELECT round(coalesce(sum(f.minutes), 0) / 60.0, 1) hours, count(*) flights,
        count(f.landing_grade) graded, count(*) FILTER (WHERE f.landing_grade IN ('BUTTER','SMOOTH')) bs,
        count(*) FILTER (WHERE f.landing_grade = 'HARD') hard
      FROM flight_career_facts f WHERE f.operator_id = a.pilot_id) s
    WHERE a.company_id = cid AND a.status = 'PENDING' AND a.created_at >= now() - interval '14 days'
      AND (p_before_ts IS NULL OR (a.created_at, a.id) < (p_before_ts, p_before_id))
    ORDER BY a.created_at DESC, a.id DESC LIMIT 20) q;
  RETURN jsonb_build_object('items', rows,
    'next', CASE WHEN jsonb_array_length(rows) = 20 THEN jsonb_build_object('ts', rows->19->>'created_at', 'id', rows->19->>'id') END);
END $$;

-- Pełna karta kandydata/pilota: tylko dla właściciela linii, do której pilot złożył aktywne podanie albo w której lata.
-- Ostatnie loty keyset po (completed_at, flight_id), 20 na stronę. Bez kwot, bez settlementu.
CREATE OR REPLACE FUNCTION public.applicant_career_card(p_pilot uuid, p_before_ts timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); cid uuid; p profiles; recent jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT id INTO cid FROM companies WHERE user_id = uid AND NOT is_personal;
  SELECT * INTO p FROM profiles WHERE id = p_pilot;
  IF cid IS NULL OR NOT FOUND OR NOT (
       EXISTS (SELECT 1 FROM pilot_applications a WHERE a.company_id = cid AND a.pilot_id = p_pilot AND a.status = 'PENDING')
    OR coalesce(p.roster_company_id = cid, false)
    OR EXISTS (SELECT 1 FROM pilot_freelance_access g WHERE g.company_id = cid AND g.pilot_id = p_pilot)) THEN
    RAISE EXCEPTION 'Pilot not found';
  END IF;
  SELECT coalesce(jsonb_agg(x ORDER BY (x->>'completed_at')::timestamptz DESC, x->>'flight_id' DESC), '[]') INTO recent FROM (
    SELECT jsonb_build_object('flight_id', f.flight_id, 'completed_at', f.completed_at, 'flight_number', f.flight_number,
      'origin', f.origin_icao, 'destination', f.dest_icao, 'aircraft_type', f.aircraft_type_id, 'minutes', f.minutes,
      'distance_nm', f.distance_nm, 'acars', f.is_acars, 'landing_vs', f.landing_vs_abs, 'grade', f.landing_grade,
      'airline', co.icao_code) x
    FROM flight_career_facts f LEFT JOIN companies co ON co.id = f.company_id
    WHERE f.operator_id = p_pilot AND (p_before_ts IS NULL OR (f.completed_at, f.flight_id) < (p_before_ts, p_before_id))
    ORDER BY f.completed_at DESC, f.flight_id DESC LIMIT 20) q;
  RETURN jsonb_build_object(
    'pilot_id', p.id, 'callsign', p.callsign, 'home_icao', p.pilot_home_icao, 'type_ratings', to_jsonb(p.type_ratings),
    'since', p.created_at,
    'summary', CASE WHEN p_before_ts IS NULL THEN cr58_career_summary(p.id) END,
    'history_with_us', CASE WHEN p_before_ts IS NULL THEN coalesce((SELECT jsonb_agg(jsonb_build_object('event', e.event, 'mode', e.mode, 'at', e.created_at) ORDER BY e.created_at DESC)
        FROM (SELECT * FROM pilot_membership_events e WHERE e.company_id = cid AND e.pilot_id = p.id ORDER BY e.created_at DESC LIMIT 10) e), '[]') END,
    'recent', recent,
    'next', CASE WHEN jsonb_array_length(recent) = 20 THEN jsonb_build_object('ts', recent->19->>'completed_at', 'id', recent->19->>'flight_id') END);
END $$;

-- Piloci linii (Roster z profiles, Freelance z dostępów) + zablokowani. Małe zbiory; twardy limit 200 na grupę.
CREATE OR REPLACE FUNCTION public.company_pilots() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); cid uuid;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT id INTO cid FROM companies WHERE user_id = uid AND NOT is_personal;
  IF cid IS NULL THEN RETURN jsonb_build_object('pilots', '[]'::jsonb, 'banned', '[]'::jsonb); END IF;
  RETURN jsonb_build_object(
    'pilots', coalesce((SELECT jsonb_agg(x ORDER BY x->>'since' DESC) FROM (
      SELECT jsonb_build_object('pilot_id', m.pid, 'callsign', p.callsign, 'home_icao', p.pilot_home_icao, 'mode', m.mode, 'since', m.since,
        'flights_with_us', (SELECT count(*) FROM flight_career_facts f WHERE f.operator_id = m.pid AND f.company_id = cid),
        'hard_with_us', (SELECT count(*) FROM flight_career_facts f WHERE f.operator_id = m.pid AND f.company_id = cid AND f.landing_grade = 'HARD')) x
      FROM (SELECT p2.id pid, 'ROSTER'::text mode, p2.roster_joined_at since FROM profiles p2 WHERE p2.roster_company_id = cid AND p2.career_role = 'PILOT_ONLY'
            UNION ALL
            SELECT g.pilot_id, 'FREELANCE', g.granted_at FROM pilot_freelance_access g JOIN profiles p3 ON p3.id = g.pilot_id AND p3.career_role = 'PILOT_ONLY'
            WHERE g.company_id = cid
            ORDER BY 3 DESC LIMIT 200) m
      JOIN profiles p ON p.id = m.pid) q), '[]'),
    'banned', coalesce((SELECT jsonb_agg(jsonb_build_object('pilot_id', b.pilot_id, 'callsign', p.callsign, 'banned_at', b.banned_at, 'reason', b.reason) ORDER BY b.banned_at DESC)
      FROM (SELECT * FROM pilot_company_bans WHERE company_id = cid ORDER BY banned_at DESC LIMIT 200) b JOIN profiles p ON p.id = b.pilot_id), '[]'));
END $$;

CREATE OR REPLACE FUNCTION public.dismiss_pilot(p_pilot uuid, p_reason text DEFAULT NULL, p_ban boolean DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); cid uuid; p profiles; reason text; dismissed text[] := '{}'; r record;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  reason := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:][:space:]]+', ' ', 'g')), '');
  IF char_length(reason) > 280 THEN RAISE EXCEPTION 'Reason is limited to 280 characters'; END IF;
  SELECT * INTO p FROM profiles WHERE id = p_pilot FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pilot not found'; END IF;
  SELECT id INTO cid FROM companies WHERE user_id = uid AND NOT is_personal FOR UPDATE;
  IF cid IS NULL OR p_pilot = uid THEN RAISE EXCEPTION 'Pilot not found'; END IF;
  IF p.roster_company_id = cid THEN
    UPDATE profiles SET roster_company_id = NULL, roster_joined_at = NULL WHERE id = p_pilot;
    dismissed := dismissed || 'ROSTER'::text;
  END IF;
  DELETE FROM pilot_freelance_access WHERE pilot_id = p_pilot AND company_id = cid;
  IF FOUND THEN dismissed := dismissed || 'FREELANCE'::text; END IF;
  IF cardinality(dismissed) = 0 AND NOT coalesce(p_ban, false) THEN RAISE EXCEPTION 'Pilot not found'; END IF;
  -- Nowe dispatche i rezerwacje zablokowane; trwające loty kończą się na zamrożonych warunkach (flights.pilot_mode/pct).
  UPDATE fleet_aircraft SET reserved_by = NULL, reserved_until = NULL WHERE reserved_by = p_pilot AND company_id = cid;
  FOR r IN UPDATE pilot_applications SET status = 'REJECTED', decided_at = now(), decided_by = uid
           WHERE pilot_id = p_pilot AND company_id = cid AND status = 'PENDING' RETURNING id LOOP
    UPDATE companies SET recruit_pending = greatest(recruit_pending - 1, 0) WHERE id = cid;
  END LOOP;
  IF coalesce(p_ban, false) THEN
    INSERT INTO pilot_company_bans (company_id, pilot_id, reason) VALUES (cid, p_pilot, reason)
    ON CONFLICT (company_id, pilot_id) DO UPDATE SET reason = EXCLUDED.reason, banned_at = now();
  END IF;
  INSERT INTO pilot_membership_events (company_id, pilot_id, event, mode, reason, actor_id)
  SELECT cid, p_pilot, 'DISMISSED', m, reason, uid FROM unnest(CASE WHEN cardinality(dismissed) = 0 THEN ARRAY[NULL::text] ELSE dismissed END) m;
  UPDATE profiles SET recruit_unseen = recruit_unseen + 1 WHERE id = p_pilot;
  RETURN jsonb_build_object('dismissed', to_jsonb(dismissed), 'banned', coalesce(p_ban, false));
END $$;

CREATE OR REPLACE FUNCTION public.lift_pilot_ban(p_pilot uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); cid uuid;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT id INTO cid FROM companies WHERE user_id = uid AND NOT is_personal;
  DELETE FROM pilot_company_bans WHERE company_id = cid AND pilot_id = p_pilot;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pilot not found'; END IF;
  INSERT INTO pilot_membership_events (company_id, pilot_id, event, actor_id) VALUES (cid, p_pilot, 'BAN_LIFTED', uid);
END $$;

-- 7) Listy dla pilota ------------------------------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.hiring_companies();
CREATE FUNCTION public.hiring_companies() RETURNS TABLE(company_id uuid, name text, icao_code text, home_base_icao text,
  roster_commission_pct numeric, freelance_commission_pct numeric, fleet_count bigint, hiring_mode text,
  my_application_id uuid, my_application_status text, my_application_mode text, flying_freelance boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
SELECT c.id, c.name, c.icao_code, c.home_base_icao, c.roster_commission_pct, c.freelance_commission_pct,
  (SELECT count(*) FROM fleet_aircraft f WHERE f.company_id = c.id AND f.returned_at IS NULL),
  c.hiring_mode, a.id, a.status, a.requested_mode,
  EXISTS (SELECT 1 FROM pilot_freelance_access g WHERE g.pilot_id = auth.uid() AND g.company_id = c.id)
FROM companies c
LEFT JOIN LATERAL (SELECT x.id, CASE WHEN x.status = 'PENDING' AND x.created_at < now() - interval '14 days' THEN 'EXPIRED' ELSE x.status END status,
    x.requested_mode FROM pilot_applications x
  WHERE x.pilot_id = auth.uid() AND x.company_id = c.id ORDER BY x.created_at DESC LIMIT 1) a ON true
WHERE auth.uid() IS NOT NULL AND NOT c.is_personal AND c.user_id <> auth.uid()
  AND (c.hiring_mode <> 'closed' OR EXISTS (SELECT 1 FROM pilot_freelance_access g WHERE g.pilot_id = auth.uid() AND g.company_id = c.id))
  AND NOT EXISTS (SELECT 1 FROM pilot_company_bans b WHERE b.company_id = c.id AND b.pilot_id = auth.uid())
ORDER BY c.name
LIMIT 200 $$;

DO $prof$
DECLARE d text := pg_get_functiondef('public.my_pilot_profile()'::regprocedure); anchor text := '''prices'',jsonb_build_object(';
BEGIN
  IF position('/*CR58:profile*/' IN d) = 0 THEN
    IF position(anchor IN d) = 0 THEN RAISE EXCEPTION 'CR58: my_pilot_profile anchor missing'; END IF;
    d := replace(d, anchor,
      '''recruit_unseen'',p.recruit_unseen,'
   || '''applications'',coalesce((SELECT jsonb_agg(jsonb_build_object(''id'',a.id,''company_id'',a.company_id,''company_name'',c.name,''icao_code'',c.icao_code,'
   || '''mode'',a.requested_mode,''status'',CASE WHEN a.status=''PENDING'' AND a.created_at<now()-interval ''14 days'' THEN ''EXPIRED'' ELSE a.status END,'
   || '''owner_reply'',a.owner_reply,''created_at'',a.created_at,''decided_at'',a.decided_at) ORDER BY a.created_at DESC)'
   || ' FROM (SELECT * FROM pilot_applications x WHERE x.pilot_id=p.id AND (x.status=''PENDING'' OR x.decided_at>now()-interval ''30 days'') ORDER BY x.created_at DESC LIMIT 10) a'
   || ' JOIN companies c ON c.id=a.company_id),''[]''::jsonb),'
   || '''freelance'',coalesce((SELECT jsonb_agg(jsonb_build_object(''company_id'',c.id,''name'',c.name,''icao_code'',c.icao_code,''commission_pct'',c.freelance_commission_pct,''since'',g.granted_at) ORDER BY c.name)'
   || ' FROM pilot_freelance_access g JOIN companies c ON c.id=g.company_id WHERE g.pilot_id=p.id),''[]''::jsonb),'
   || '''dismissals'',coalesce((SELECT jsonb_agg(jsonb_build_object(''company_name'',c.name,''icao_code'',c.icao_code,''mode'',e.mode,''reason'',e.reason,''at'',e.created_at) ORDER BY e.created_at DESC)'
   || ' FROM (SELECT * FROM pilot_membership_events x WHERE x.pilot_id=p.id AND x.event=''DISMISSED'' AND x.created_at>now()-interval ''30 days'' ORDER BY x.created_at DESC LIMIT 5) e'
   || ' JOIN companies c ON c.id=e.company_id),''[]''::jsonb), /*CR58:profile*/ ' || anchor);
    EXECUTE d;
  END IF;
END $prof$;

-- 8) pilot_operations: zawężony skan floty + jedna wycena udziałów ----------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr58_patch(p_fn text, p_marker text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*CR58:' || p_marker || '*/' IN d) > 0 THEN RETURN; END IF;
  IF position(p_old IN d) = 0 THEN RAISE EXCEPTION 'CR58: anchor % not found in %', p_marker, p_fn; END IF;
  IF position(p_old IN substr(d, position(p_old IN d) + length(p_old))) > 0 THEN
    RAISE EXCEPTION 'CR58: anchor % is not unique in %', p_marker, p_fn; END IF;
  EXECUTE replace(d, p_old, p_new || '/*CR58:' || p_marker || '*/');
END $$;

-- 8a) Skan tylko flot linii z dostępu pilota (było: cała flota świata + 2× pilot_mode_for na maszynę).
--     Kotwica 0105 („WHERE a.returned_at IS NULL AND pilot_mode_for(uid,a.id) IS NOT NULL”) zostaje nietknięta.
SELECT pg_temp.cr58_patch('public.pilot_operations()', 'scope',
  'FROM fleet_aircraft a JOIN companies c ON c.id=a.company_id JOIN aircraft_types t ON t.id=a.aircraft_type_id',
  'FROM fleet_aircraft a JOIN companies c ON c.id=a.company_id AND a.company_id = ANY(pilot_company_scope(uid)) JOIN aircraft_types t ON t.id=a.aircraft_type_id');

-- 8b) Wartość udziałów: leaderboard_totals() raz (i tylko gdy są udziały) zamiast company_net_worth() na każdy udział.
--     company_net_worth(x) = coalesce(net_worth z leaderboard_totals() dla x, 0) → wynik identyczny.
SELECT pg_temp.cr58_patch('public.pilot_operations()', 'stakes_value',
  '''current_value'',round(greatest(company_net_worth(c.id),0)*s.pct/100,2)',
  '''current_value'',round(greatest(coalesce(nw.net_worth,0),0)*s.pct/100,2)');
SELECT pg_temp.cr58_patch('public.pilot_operations()', 'stakes_join',
  'FROM company_stakes s JOIN companies c ON c.id=s.company_id WHERE s.holder_id=uid AND s.sold_at IS NULL)',
  'FROM company_stakes s JOIN companies c ON c.id=s.company_id'
  || ' LEFT JOIN (SELECT l.company_id, l.net_worth FROM leaderboard_totals() l'
  || ' WHERE EXISTS (SELECT 1 FROM company_stakes z WHERE z.holder_id=uid AND z.sold_at IS NULL)) nw ON nw.company_id=c.id'
  || ' WHERE s.holder_id=uid AND s.sold_at IS NULL)');

-- 9) Uprawnienia -----------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.apply_to_airline(uuid,text,text), public.withdraw_application(uuid), public.leave_freelance(uuid),
  public.leave_roster(), public.join_roster(uuid), public.mark_recruitment_seen(), public.set_company_recruitment(text,numeric,numeric),
  public.decide_application(uuid,boolean,text), public.company_applications(timestamptz,uuid),
  public.applicant_career_card(uuid,timestamptz,uuid), public.company_pilots(), public.dismiss_pilot(uuid,text,boolean),
  public.lift_pilot_ban(uuid), public.hiring_companies() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_to_airline(uuid,text,text), public.withdraw_application(uuid), public.leave_freelance(uuid),
  public.leave_roster(), public.join_roster(uuid), public.mark_recruitment_seen(), public.set_company_recruitment(text,numeric,numeric),
  public.decide_application(uuid,boolean,text), public.company_applications(timestamptz,uuid),
  public.applicant_career_card(uuid,timestamptz,uuid), public.company_pilots(), public.dismiss_pilot(uuid,text,boolean),
  public.lift_pilot_ban(uuid), public.hiring_companies() TO authenticated;

COMMIT;

-- Post-check (odkomentuj i uruchom po wdrożeniu; tylko odczyt):
-- SELECT hiring_mode, is_hiring, count(*) FROM public.companies WHERE NOT is_personal GROUP BY 1, 2;   -- approval↔true, closed↔false
-- SELECT count(*) FROM public.pilot_freelance_access;                                                  -- = freelancerzy z 30 dni (PROD: 0)
-- SELECT proname, position('/*CR58:' IN prosrc) > 0 AS patched FROM pg_proc
--  WHERE pronamespace = 'public'::regnamespace AND proname IN ('pilot_mode_for','pilot_operations','my_pilot_profile','join_roster','leave_roster');
-- SELECT has_table_privilege('authenticated','public.pilot_applications','SELECT');                    -- false
-- SELECT has_function_privilege('anon','public.apply_to_airline(uuid,text,text)','EXECUTE');           -- false
