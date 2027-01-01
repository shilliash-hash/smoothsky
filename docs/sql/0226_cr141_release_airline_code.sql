-- 0226 — CR-141: usunięte konto zwalnia kod ICAO linii + nowa wersja regulaminu (nieaktywne konta, naruszenia).
-- Ręczna, powtarzalna migracja (Supabase SQL Editor, jedna transakcja). Wymaga: 0182, 0225.
-- Uruchom PO 0225 i PRZED wypchnięciem frontendu (LEGAL_VERSIONS.terms = '2027-01-02').
-- Problem: companies.icao_code jest UNIQUE, a account_deletion_execute (0182) zostawia kod na zamkniętej firmie na zawsze.
-- 1. CHECK kodu: aktywna firma 3 lub 4 litery (4 od 0227); zamknięta (closed_at) może mieć kod zastępczy „X" + 8 znaków hex.
-- 2. Trigger: gdy firma dostaje closed_at (ustawia to wyłącznie usunięcie konta), jej kod zmienia się na zastępczy.
-- 3. Jednorazowo to samo dla firm już zamkniętych.
-- 4. Regulamin 2027-01-02: istotna zmiana, wymaga akceptacji. Polityka prywatności 2027-01-02: uzupełniony opis zmian.
-- Nie zmienia: company_ledger, lotów i ich numerów (np. ABC101 zostaje w historii), wycen, trofeów, żadnej aktywnej firmy.
-- Nie usuwa żadnych kont: automatu dla nieaktywnych jeszcze nie ma.
BEGIN;
DO $$
DECLARE r record;
BEGIN
  IF to_regclass('public.legal_versions') IS NULL OR to_regprocedure('public.account_deletion_execute(uuid)') IS NULL THEN RAISE EXCEPTION '0226 needs 0182'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.legal_versions WHERE doc = 'privacy' AND version = '2027-01-02') THEN RAISE EXCEPTION '0226 needs 0225'; END IF;
  FOR r IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'public.companies'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%icao_code%~%' LOOP
    EXECUTE format('ALTER TABLE public.companies DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;
ALTER TABLE public.companies ADD CONSTRAINT companies_icao_code_check
  CHECK (icao_code ~ '^[A-Z]{3,4}$' OR (closed_at IS NOT NULL AND icao_code ~ '^X[0-9A-F]{8}$'));

CREATE OR REPLACE FUNCTION public.cr141_release_code() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.icao_code ~ '^[A-Z]{3,4}$' THEN NEW.icao_code := 'X' || upper(left(md5('cr141:' || NEW.id::text), 8)); END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cr141_release_code() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS cr141_release_code ON public.companies;
CREATE TRIGGER cr141_release_code BEFORE UPDATE OF closed_at ON public.companies
  FOR EACH ROW WHEN (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL) EXECUTE FUNCTION public.cr141_release_code();

UPDATE public.companies SET icao_code = 'X' || upper(left(md5('cr141:' || id::text), 8))
 WHERE closed_at IS NOT NULL AND icao_code ~ '^[A-Z]{3,4}$';

INSERT INTO public.legal_versions(doc, version, effective_at, requires_acceptance, summary)
VALUES ('terms', '2027-01-02', now(), true,
  'Accounts not used for 6 months may be deleted after a 30-day e-mail notice. The fair play rules also cover our Discord server. Serious abuse can end an account at once. For accounts created before 2 January 2027 these changes apply from 17 January 2027.')
ON CONFLICT (doc, version) DO NOTHING;
UPDATE public.legal_versions
   SET summary = 'SmoothSky is open to everyone; accounts are still approved by hand. Accounts not used for 6 months may be deleted after a 30-day e-mail notice. No new data is collected.'
 WHERE doc = 'privacy' AND version = '2027-01-02';
COMMIT;

-- Wynik do sprawdzenia: stare_kody = 0, terms_version = 2027-01-02.
SELECT count(*) FILTER (WHERE closed_at IS NOT NULL)                                   AS zamkniete_firmy,
       count(*) FILTER (WHERE closed_at IS NOT NULL AND icao_code ~ '^[A-Z]{3,4}$')      AS stare_kody,
       count(*) FILTER (WHERE closed_at IS NULL)                                       AS aktywne_firmy,
       (SELECT version FROM public.legal_versions WHERE doc = 'terms' ORDER BY effective_at DESC LIMIT 1) AS terms_version
  FROM public.companies;
-- Rollback triggera: DROP TRIGGER cr141_release_code ON public.companies; (zwolnionych kodów nie przywracamy, mogą być już zajęte)
