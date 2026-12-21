-- 0185 — CR-90: publiczne prośby o dostęp do bety (kolejka PENDING z formularza, antyspam, limity dzienne).
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). Wymaga: 0157, 0158 (beta_access, beta_settings, hook), 0182 (legal_email_hmac,
-- account_deletions), 0184 (site_settings), public.is_admin().
--
-- Decyzje (Maciek, 2026-12-21): "prośba przed kontem" — konto powstaje dopiero po akceptacji admina; hook before_user_created z 0157 zostaje
-- jedyną bramką do konta (logika bez zmian, nowy tekst odmowy). Formularz jest za przełącznikiem site_settings.beta_requests_enabled
-- (seed false = zero zmian dla graczy po uruchomieniu migracji). Ręczne zaproszenia admina za przełącznikiem beta_admin_invites_enabled (seed true).
-- Zero wpływu na company_ledger, loty, floty, wyceny i rozliczone loty.
-- Publiczny zapis: WYŁĄCZNIE beta_request_submit, GRANT tylko dla service_role (wywołuje go Worker po weryfikacji Turnstile).
-- Rollback: wyłącz przełącznik beta_requests_enabled (instant); pełny: patrz koniec pliku.
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.beta_access') IS NULL OR to_regclass('public.beta_settings') IS NULL THEN RAISE EXCEPTION '0185 needs 0157'; END IF;
  IF to_regprocedure('public.admin_beta_decide(text,text,text)') IS NULL THEN RAISE EXCEPTION '0185 needs 0158'; END IF;
  IF to_regclass('public.site_settings') IS NULL THEN RAISE EXCEPTION '0185 needs 0184'; END IF;
  IF to_regclass('public.account_deletions') IS NULL OR to_regprocedure('public.legal_email_hmac(text)') IS NULL THEN RAISE EXCEPTION '0185 needs 0182'; END IF;
  IF to_regprocedure('public.is_admin()') IS NULL THEN RAISE EXCEPTION '0185 needs public.is_admin()'; END IF;
END $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Kolumny kolejki. Istniejące wiersze = source 'ADMIN' (nic się nie zmienia w ich zachowaniu).
ALTER TABLE public.beta_access
  ADD COLUMN IF NOT EXISTS source          text        NOT NULL DEFAULT 'ADMIN',
  ADD COLUMN IF NOT EXISTS email_canonical citext,
  ADD COLUMN IF NOT EXISTS sim_platform    text,
  ADD COLUMN IF NOT EXISTS heard_from      text,
  ADD COLUMN IF NOT EXISTS ref_slug        text,
  ADD COLUMN IF NOT EXISTS message         text,
  ADD COLUMN IF NOT EXISTS ip_hash         bytea,
  ADD COLUMN IF NOT EXISTS request_count   integer     NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS last_request_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS risk_flags      text[]      NOT NULL DEFAULT '{}';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'beta_access_cr90_checks') THEN
    ALTER TABLE public.beta_access ADD CONSTRAINT beta_access_cr90_checks CHECK (
      source IN ('ADMIN','FORM')
      AND (sim_platform IS NULL OR sim_platform IN ('MSFS2020','MSFS2024','XPLANE12','OTHER'))
      AND (heard_from IS NULL OR length(heard_from) <= 200)
      AND (ref_slug IS NULL OR length(ref_slug) <= 40)
      AND (message IS NULL OR length(message) <= 500));
  END IF;
END $$;

-- Kanoniczny e-mail: małe litery, bez +tagu; gmail.com / googlemail.com: bez kropek i jedna domena.
CREATE OR REPLACE FUNCTION public.beta_canonical_email(p_email text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE v text := lower(btrim(coalesce(p_email, ''))); l text; d text;
BEGIN
  IF position('@' IN v) = 0 THEN RETURN v; END IF;
  l := split_part(v, '@', 1); d := split_part(v, '@', 2);
  l := split_part(l, '+', 1);
  IF d IN ('gmail.com', 'googlemail.com') THEN l := replace(l, '.', ''); d := 'gmail.com'; END IF;
  RETURN l || '@' || d;
END $$;

CREATE OR REPLACE FUNCTION public.beta_access_canonical_trg()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.email_canonical := public.beta_canonical_email(NEW.email::text)::citext; RETURN NEW; END $$;
DROP TRIGGER IF EXISTS beta_access_canonical ON public.beta_access;
CREATE TRIGGER beta_access_canonical BEFORE INSERT OR UPDATE OF email ON public.beta_access
  FOR EACH ROW EXECUTE FUNCTION public.beta_access_canonical_trg();
UPDATE public.beta_access SET email_canonical = public.beta_canonical_email(email::text)::citext WHERE email_canonical IS NULL;

CREATE INDEX IF NOT EXISTS beta_access_canonical_idx ON public.beta_access (email_canonical);
CREATE INDEX IF NOT EXISTS beta_access_ip_idx ON public.beta_access (ip_hash, last_request_at) WHERE ip_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS beta_access_decided_idx ON public.beta_access (decided_at) WHERE status = 'APPROVED' AND decided_by IS NOT NULL;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Domeny jednorazowe (lista startowa; admin dopisuje przez SQL Editor).
CREATE TABLE IF NOT EXISTS public.beta_disposable_domains (domain citext PRIMARY KEY);
ALTER TABLE public.beta_disposable_domains ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.beta_disposable_domains FROM PUBLIC, anon, authenticated;
INSERT INTO public.beta_disposable_domains(domain) VALUES
 ('mailinator.com'),('guerrillamail.com'),('guerrillamail.net'),('guerrillamail.org'),('guerrillamailblock.com'),('sharklasers.com'),
 ('grr.la'),('10minutemail.com'),('10minutemail.net'),('temp-mail.org'),('tempmail.com'),('tempmail.net'),('temp-mail.io'),
 ('throwawaymail.com'),('yopmail.com'),('yopmail.net'),('yopmail.fr'),('trashmail.com'),('trashmail.net'),('trashmail.de'),
 ('getnada.com'),('nada.email'),('maildrop.cc'),('dispostable.com'),('fakeinbox.com'),('mailnesia.com'),('mintemail.com'),
 ('spamgourmet.com'),('mytemp.email'),('emailondeck.com'),('burnermail.io'),('discard.email'),('tempr.email'),('moakt.com'),
 ('mohmal.com'),('tmail.ws'),('tmpmail.org'),('tmpmail.net'),('inboxkitten.com'),('mail.tm'),('1secmail.com'),('1secmail.net'),
 ('1secmail.org'),('anonbox.net'),('spambox.us'),('mailcatch.com'),('mailforspam.com'),('trbvm.com'),('emailfake.com'),('fakemail.net')
ON CONFLICT (domain) DO NOTHING;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Limity (beta_settings, liczby) i przełączniki (site_settings, boolean).
INSERT INTO public.beta_settings(key, value) VALUES
  ('pending_cap', '2000'::jsonb), ('ip_daily_limit', '3'::jsonb), ('daily_approval_cap', '40'::jsonb)
ON CONFLICT (key) DO NOTHING;

DO $$ DECLARE c text; BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.site_settings'::regclass AND contype = 'c' LOOP
    EXECUTE format('ALTER TABLE public.site_settings DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE public.site_settings ADD CONSTRAINT site_settings_key_check /*CR90:keys*/
  CHECK (key IN ('donations_enabled', 'beta_requests_enabled', 'beta_admin_invites_enabled'));
INSERT INTO public.site_settings(key, value) VALUES ('beta_requests_enabled', 'false'::jsonb), ('beta_admin_invites_enabled', 'true'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Publiczny odczyt: whitelista (beta_admin_invites_enabled jest tylko dla admina).
CREATE OR REPLACE FUNCTION public.site_public_settings()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'donations_enabled',     coalesce((SELECT (value) = 'true'::jsonb FROM public.site_settings WHERE key = 'donations_enabled'), false),
    'beta_requests_enabled', coalesce((SELECT (value) = 'true'::jsonb FROM public.site_settings WHERE key = 'beta_requests_enabled'), false))
$$;
REVOKE ALL ON FUNCTION public.site_public_settings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_public_settings() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_site_setting(p_key text, p_value jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  IF p_key IS NULL OR p_key NOT IN ('donations_enabled', 'beta_requests_enabled', 'beta_admin_invites_enabled') THEN RAISE EXCEPTION 'Unknown site setting' USING ERRCODE = '22023'; END IF;
  IF jsonb_typeof(p_value) IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Value must be true or false' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.site_settings(key, value, updated_at, updated_by) VALUES (p_key, p_value, now(), auth.uid())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = auth.uid();
  RETURN jsonb_build_object('key', p_key, 'value', p_value);
END $$;
REVOKE ALL ON FUNCTION public.admin_set_site_setting(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_site_setting(text, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_beta_setting_set(p_key text, p_value int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_value IS NULL OR p_value < 0 THEN RAISE EXCEPTION 'Invalid value' USING ERRCODE = '22023'; END IF;
  IF p_key = 'pending_cap' AND p_value <= 100000 THEN NULL;
  ELSIF p_key = 'ip_daily_limit' AND p_value BETWEEN 1 AND 50 THEN NULL;
  ELSIF p_key = 'daily_approval_cap' AND p_value <= 1000 THEN NULL;
  ELSE RAISE EXCEPTION 'Unknown setting or value out of range' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.beta_settings(key, value) VALUES (p_key, to_jsonb(p_value)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  RETURN jsonb_build_object('key', p_key, 'value', p_value);
END $$;
REVOKE ALL ON FUNCTION public.admin_beta_setting_set(text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_beta_setting_set(text, int) TO authenticated;

CREATE OR REPLACE FUNCTION public.beta_setting_int(p_key text, p_default int)
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT (value #>> '{}')::int FROM public.beta_settings WHERE key = p_key AND jsonb_typeof(value) = 'number'), p_default)
$$;
REVOKE ALL ON FUNCTION public.beta_setting_int(text, int) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. Publiczny zapis prośby. TYLKO service_role. Zawsze ten sam wynik 'ok' (bez enumeracji adresów); kody 'off' / 'limited' / 'queue_full' /
--    'invalid' nie zależą od tego, czy adres istnieje. APPROVED / REJECTED nigdy nie wracają do PENDING.
CREATE OR REPLACE FUNCTION public.beta_request_submit(p_email text, p_sim text, p_heard text, p_ref text, p_message text, p_ip_hash bytea)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_canon text; v_domain text; v_flags text[] := '{}'; v_cap int; v_ipl int; r public.beta_access;
  v_sim text := nullif(btrim(coalesce(p_sim, '')), '');
BEGIN
  IF NOT coalesce((SELECT value = 'true'::jsonb FROM public.site_settings WHERE key = 'beta_requests_enabled'), false) THEN RETURN 'off'; END IF;
  IF length(v_email) > 254 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' THEN RETURN 'invalid'; END IF;
  IF v_sim IS NOT NULL AND v_sim NOT IN ('MSFS2020','MSFS2024','XPLANE12','OTHER') THEN RETURN 'invalid'; END IF;
  v_canon := public.beta_canonical_email(v_email); v_domain := split_part(v_email, '@', 2);

  PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(encode(p_ip_hash, 'hex'), v_email), 90));

  SELECT * INTO r FROM public.beta_access WHERE email = v_email::citext FOR UPDATE;
  IF FOUND THEN
    -- istniejący adres: nigdy nie zmienia statusu; PENDING może odświeżyć odpowiedzi (nie częściej niż co 10 min)
    IF r.last_request_at > now() - interval '10 minutes' THEN RETURN 'ok'; END IF;
    UPDATE public.beta_access SET request_count = least(request_count + 1, 1000), last_request_at = now(),
      sim_platform = CASE WHEN r.status = 'PENDING' THEN coalesce(v_sim, sim_platform) ELSE sim_platform END,
      heard_from   = CASE WHEN r.status = 'PENDING' THEN coalesce(left(nullif(btrim(coalesce(p_heard, '')), ''), 200), heard_from) ELSE heard_from END,
      message      = CASE WHEN r.status = 'PENDING' THEN coalesce(left(nullif(btrim(coalesce(p_message, '')), ''), 500), message) ELSE message END
    WHERE email = v_email::citext;
    RETURN 'ok';
  END IF;

  v_ipl := public.beta_setting_int('ip_daily_limit', 3);
  IF p_ip_hash IS NOT NULL AND (SELECT count(*) FROM public.beta_access WHERE ip_hash = p_ip_hash AND created_at > now() - interval '24 hours') >= v_ipl THEN
    RETURN 'limited';
  END IF;
  v_cap := public.beta_setting_int('pending_cap', 2000);
  IF (SELECT count(*) FROM public.beta_access WHERE status = 'PENDING') >= v_cap THEN RETURN 'queue_full'; END IF;

  IF EXISTS (SELECT 1 FROM public.beta_access WHERE email_canonical = v_canon::citext) THEN v_flags := array_append(v_flags, 'CANONICAL_DUP'); END IF;
  IF p_ip_hash IS NOT NULL AND EXISTS (SELECT 1 FROM public.beta_access WHERE ip_hash = p_ip_hash AND created_at > now() - interval '30 days') THEN v_flags := array_append(v_flags, 'IP_SEEN_30D'); END IF;
  IF EXISTS (SELECT 1 FROM public.account_deletions WHERE email_hmac IS NOT NULL AND email_hmac = public.legal_email_hmac(v_email)) THEN v_flags := array_append(v_flags, 'RECENTLY_DELETED'); END IF;

  IF EXISTS (SELECT 1 FROM public.beta_disposable_domains WHERE domain = v_domain::citext) THEN
    INSERT INTO public.beta_access(email, status, note, decided_at, source, sim_platform, ip_hash, risk_flags)
    VALUES (v_email::citext, 'REJECTED', 'auto: disposable domain', now(), 'FORM', v_sim, p_ip_hash, v_flags);
    RETURN 'ok';
  END IF;

  INSERT INTO public.beta_access(email, status, source, sim_platform, heard_from, ref_slug, message, ip_hash, risk_flags)
  VALUES (v_email::citext, 'PENDING', 'FORM', v_sim, left(nullif(btrim(coalesce(p_heard, '')), ''), 200),
          left(nullif(btrim(coalesce(p_ref, '')), ''), 40), left(nullif(btrim(coalesce(p_message, '')), ''), 500), p_ip_hash, v_flags);
  RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION public.beta_request_submit(text, text, text, text, text, bytea) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.beta_request_submit(text, text, text, text, text, bytea) TO service_role;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. Admin: lista (keyset bez zmian; nowe kolumny, wiadomość skrócona do 200 znaków; liczniki i limity tylko na pierwszej stronie).
CREATE OR REPLACE FUNCTION public.admin_beta_list(p_status text DEFAULT 'APPROVED', p_after_created timestamptz DEFAULT NULL,
                                                  p_after_email text DEFAULT NULL, p_limit int DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_lim int := least(greatest(coalesce(p_limit, 50), 1), 100); v_rows jsonb; v_counts jsonb := NULL; v_limits jsonb := NULL; v_today int;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('PENDING','APPROVED','REJECTED') THEN RAISE EXCEPTION 'Unknown status'; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at, r.email), '[]'::jsonb) INTO v_rows FROM (
    SELECT email::text AS email, status, note, created_at, decided_at, invited_at, source, sim_platform, heard_from, ref_slug,
           left(message, 200) AS message, risk_flags, request_count
    FROM public.beta_access
    WHERE status = p_status
      AND (p_after_created IS NULL OR (created_at, email::text) > (p_after_created, coalesce(p_after_email, '')))
    ORDER BY created_at, email LIMIT v_lim) r;
  IF p_after_created IS NULL THEN
    SELECT jsonb_build_object(
      'pending',  count(*) FILTER (WHERE status = 'PENDING'),
      'approved', count(*) FILTER (WHERE status = 'APPROVED'),
      'rejected', count(*) FILTER (WHERE status = 'REJECTED')) INTO v_counts FROM public.beta_access;
    SELECT count(*) INTO v_today FROM public.beta_access
      WHERE status = 'APPROVED' AND decided_by IS NOT NULL AND decided_at >= date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc';
    v_limits := jsonb_build_object('pending_cap', public.beta_setting_int('pending_cap', 2000), 'ip_daily_limit', public.beta_setting_int('ip_daily_limit', 3),
                                   'daily_approval_cap', public.beta_setting_int('daily_approval_cap', 40), 'approved_today', v_today);
  END IF;
  RETURN jsonb_build_object('rows', v_rows, 'counts', v_counts, 'limits', v_limits);
END $$;
REVOKE ALL ON FUNCTION public.admin_beta_list(text, timestamptz, text, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_beta_list(text, timestamptz, text, int) TO authenticated;

-- Sygnały na klik (nie na liście): ten sam kanoniczny e-mail, ten sam skrót IP z 30 dni, istniejące konto.
CREATE OR REPLACE FUNCTION public.admin_beta_signals(p_email text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_email text := lower(btrim(coalesce(p_email, ''))); r public.beta_access; v_same jsonb; v_ip jsonb; v_acc jsonb;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  SELECT * INTO r FROM public.beta_access WHERE email = v_email::citext;
  IF NOT FOUND THEN RETURN jsonb_build_object('found', false); END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('email', email::text, 'status', status, 'created_at', created_at) ORDER BY created_at), '[]'::jsonb) INTO v_same
    FROM (SELECT * FROM public.beta_access WHERE email_canonical = r.email_canonical AND email <> r.email ORDER BY created_at LIMIT 10) s;
  IF r.ip_hash IS NULL THEN v_ip := '[]'::jsonb; ELSE
    SELECT coalesce(jsonb_agg(jsonb_build_object('email', email::text, 'status', status, 'created_at', created_at) ORDER BY created_at), '[]'::jsonb) INTO v_ip
      FROM (SELECT * FROM public.beta_access WHERE ip_hash = r.ip_hash AND email <> r.email AND created_at > now() - interval '30 days' ORDER BY created_at LIMIT 10) s;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', u.id, 'company', c.name)), '[]'::jsonb) INTO v_acc
    FROM auth.users u LEFT JOIN public.companies c ON c.user_id = u.id AND c.is_personal = false
    WHERE lower(u.email) = v_email;
  RETURN jsonb_build_object('found', true, 'message', r.message, 'same_canonical', v_same, 'same_ip_30d', v_ip, 'accounts', v_acc,
                            'recently_deleted', public.admin_email_recently_deleted(v_email));
END $$;
REVOKE ALL ON FUNCTION public.admin_beta_signals(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_beta_signals(text) TO authenticated;

-- Zatwierdź następne N (bez flag, najstarsze pierwsze) w granicach dziennego limitu (dzień UTC; 1 akceptacja = 2 maile: zaproszenie + potwierdzenie).
CREATE OR REPLACE FUNCTION public.admin_beta_approve_next(p_n int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_cap int; v_today int; v_take int; v_emails text[];
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_n IS NULL OR p_n < 1 OR p_n > 50 THEN RAISE EXCEPTION 'N must be 1..50' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('beta_approve_next', 90));
  v_cap := public.beta_setting_int('daily_approval_cap', 40);
  SELECT count(*) INTO v_today FROM public.beta_access
    WHERE status = 'APPROVED' AND decided_by IS NOT NULL AND decided_at >= date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc';
  v_take := least(p_n, greatest(v_cap - v_today, 0));
  IF v_take = 0 THEN RETURN jsonb_build_object('emails', '[]'::jsonb, 'approved_today', v_today, 'daily_approval_cap', v_cap); END IF;
  WITH pick AS (
    SELECT email FROM public.beta_access WHERE status = 'PENDING' AND risk_flags = '{}' ORDER BY created_at, email LIMIT v_take FOR UPDATE SKIP LOCKED),
  upd AS (
    UPDATE public.beta_access b SET status = 'APPROVED', decided_at = now(), decided_by = auth.uid()
    FROM pick WHERE b.email = pick.email RETURNING b.email::text AS e)
  SELECT array_agg(e) INTO v_emails FROM upd;
  RETURN jsonb_build_object('emails', to_jsonb(coalesce(v_emails, '{}'::text[])), 'approved_today', v_today + coalesce(cardinality(v_emails), 0), 'daily_approval_cap', v_cap);
END $$;
REVOKE ALL ON FUNCTION public.admin_beta_approve_next(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_beta_approve_next(int) TO authenticated;

-- Jedno wywołanie po wysyłce maili (Worker ma limit podzapytań): oznacza zaproszenia jako wysłane.
CREATE OR REPLACE FUNCTION public.admin_beta_mark_invited_many(p_emails text[])
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n int;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF cardinality(p_emails) > 50 THEN RAISE EXCEPTION 'At most 50 addresses' USING ERRCODE = '22023'; END IF;
  UPDATE public.beta_access SET invited_at = now()
   WHERE email = ANY (SELECT lower(btrim(x))::citext FROM unnest(p_emails) x) AND status = 'APPROVED';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.admin_beta_mark_invited_many(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_beta_mark_invited_many(text[]) TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. Hook: ta sama logika co w 0157, nowy tekst odmowy (link do formularza, gdy włączony).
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
      THEN 'SmoothSky is in closed beta. Request access at smoothsky.net/request-access and sign up with the e-mail address that gets approved.'
      ELSE 'SmoothSky is in closed beta. Ask for access on our Discord and use the e-mail address that was approved.' END,
    'http_code', 403));
END $$;
REVOKE ALL ON FUNCTION public.hook_before_user_created(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hook_before_user_created(jsonb) TO supabase_auth_admin;

-- ---------------------------------------------------------------------------------------------------------------------
-- 7. Retencja (RODO): skrót IP po 30 dniach; PENDING/REJECTED z formularza po 180 dniach. APPROVED nigdy nie jest usuwane.
CREATE OR REPLACE FUNCTION public.beta_purge()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.beta_access SET ip_hash = NULL WHERE ip_hash IS NOT NULL AND created_at < now() - interval '30 days';
  DELETE FROM public.beta_access WHERE source = 'FORM' AND status IN ('PENDING', 'REJECTED') AND created_at < now() - interval '180 days';
END $$;
REVOKE ALL ON FUNCTION public.beta_purge() FROM PUBLIC, anon, authenticated;
DO $$ BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'smoothsky-beta-purge';
    PERFORM cron.schedule('smoothsky-beta-purge', '20 3 * * *', 'SELECT public.beta_purge()');
  END IF;
END $$;

-- 8. Wersja Polityki Prywatności (poprawka redakcyjna: bez ponownej akceptacji). Zmień LEGAL_VERSIONS.privacy w kodzie w tym samym deployu.
INSERT INTO public.legal_versions(doc, version, effective_at, requires_acceptance, summary)
VALUES ('privacy', '2026-12-21', now(), false, 'Beta access requests: e-mail, answers and a hashed IP address are kept for the request (IP hash 30 days, rejected or unanswered requests 180 days). Cloudflare Turnstile checks the form.')
ON CONFLICT (doc, version) DO NOTHING;

COMMIT;
-- Test:  SELECT public.site_public_settings();  → {"donations_enabled": true, "beta_requests_enabled": false}
-- Rollback (pełny): przywróć hook z 0157 i admin_beta_list z 0158, DROP FUNCTION beta_request_submit, admin_beta_mark_invited_many, admin_beta_signals, admin_beta_approve_next,
--   admin_beta_setting_set, beta_setting_int, beta_purge, beta_canonical_email; cron.unschedule('smoothsky-beta-purge'); kolumny i tabele można zostawić.
