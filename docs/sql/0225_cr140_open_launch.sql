-- 0225 — CR-140: start dla wszystkich, konta nadal zatwierdza admin (kolejka „Join SmoothSky").
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). Wymaga: 0157, 0182, 0184, 0185, 0208.
-- Uruchom w dniu startu PRZED wypchnięciem frontendu (LEGAL_VERSIONS.privacy = '2027-01-02' musi istnieć w bazie).
-- 1. hook_before_user_created: ta sama logika co w 0185, zmienia się tylko tekst odmowy (bez „closed beta").
-- 2. Polityka Prywatności: nowa wersja redakcyjna, bez ponownej akceptacji.
-- 3. Zatrzymuje się z błędem, jeśli otwarte zapisy są włączone (open_signups = true omija ręczne zatwierdzanie).
-- Nie zmienia: listy dostępu, limitów, kont, company_ledger, lotów, wycen.
BEGIN;
DO $$ BEGIN
  IF to_regprocedure('public.hook_before_user_created(jsonb)') IS NULL OR to_regclass('public.site_settings') IS NULL THEN RAISE EXCEPTION '0225 needs 0185'; END IF;
  IF to_regprocedure('public.beta_request_submit(text,text,text,text,text,bytea,text)') IS NULL THEN RAISE EXCEPTION '0225 needs 0208'; END IF;
  IF to_regclass('public.legal_versions') IS NULL THEN RAISE EXCEPTION '0225 needs 0182'; END IF;
  IF EXISTS (SELECT 1 FROM public.beta_settings WHERE key = 'open_signups' AND (value)::text = 'true') THEN
    RAISE EXCEPTION 'open_signups = true: anyone could register without approval. Set it to false first.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.hook_before_user_created(event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_email text := lower(btrim(coalesce(event #>> '{user,email}', '')));
  v_open  boolean; v_form boolean;
BEGIN
  SELECT (value)::text = 'true' INTO v_open FROM public.beta_settings WHERE key = 'open_signups';
  IF coalesce(v_open, false) THEN RETURN '{}'::jsonb; END IF;
  IF v_email <> '' AND EXISTS (SELECT 1 FROM public.beta_access WHERE email = v_email::citext AND status = 'APPROVED') THEN
    RETURN '{}'::jsonb;
  END IF;
  SELECT (value) = 'true'::jsonb INTO v_form FROM public.site_settings WHERE key = 'beta_requests_enabled';
  RETURN jsonb_build_object('error', jsonb_build_object(
    'message', CASE WHEN coalesce(v_form, false)
      THEN 'This e-mail address has no invitation yet. Join the queue at smoothsky.net/request-access, then sign up here with the same address when your invitation arrives.'
      ELSE 'This e-mail address has no invitation yet. Ask on our Discord and sign up with the address that was approved.' END,
    'http_code', 403));
END $$;
REVOKE ALL ON FUNCTION public.hook_before_user_created(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hook_before_user_created(jsonb) TO supabase_auth_admin;

INSERT INTO public.legal_versions(doc, version, effective_at, requires_acceptance, summary)
VALUES ('privacy', '2027-01-02', now(), false, 'SmoothSky is open to everyone; accounts are still approved by hand. The access list is kept while accounts are approved this way. No new data is collected.')
ON CONFLICT (doc, version) DO NOTHING;
COMMIT;

-- Wynik do sprawdzenia: open_signups = false (albo brak), formularz = true, mail_limit 40, privacy = 2027-01-02.
SELECT (SELECT value::text FROM public.beta_settings WHERE key = 'open_signups')          AS open_signups,
       (SELECT value::text FROM public.site_settings WHERE key = 'beta_requests_enabled') AS join_form_on,
       public.beta_setting_int('daily_approval_cap', 40)                                  AS daily_approval_cap,
       (SELECT version FROM public.legal_versions WHERE doc = 'privacy' ORDER BY effective_at DESC LIMIT 1) AS privacy_version,
       (SELECT count(*) FROM public.beta_access WHERE status = 'PENDING')                 AS waiting,
       (SELECT value::text FROM public.economy_config WHERE key = 'alliances_enabled')    AS alliances;
-- Rollback: uruchom sekcję 6 pliku 0185 (stary tekst). Wiersz w legal_versions może zostać.
