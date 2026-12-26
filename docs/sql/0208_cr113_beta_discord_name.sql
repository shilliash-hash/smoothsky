-- 0208 — CR-113: nick z Discorda przy prośbie o dostęp do bety.
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). Wymaga: 0157, 0158, 0182, 0184, 0185.
-- Uruchom PRZED wypchnięciem frontendu (nowy Worker wysyła p_discord; stary działa dalej, bo parametr ma wartość domyślną).
--
-- Decyzja (Maciek, 2026-12-26): akceptacja tylko dla osób, które weszły na Discord i się odezwały. Nick pozwala połączyć prośbę z osobą.
-- Baza niczego nie sprawdza na Discordzie; decyzję podejmuje admin. Zero wpływu na company_ledger, loty, floty i wyceny.
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.beta_request_submit(text,text,text,text,text,bytea)') IS NULL
     AND to_regprocedure('public.beta_request_submit(text,text,text,text,text,bytea,text)') IS NULL THEN RAISE EXCEPTION '0208 needs 0185'; END IF;
END $$;

ALTER TABLE public.beta_access ADD COLUMN IF NOT EXISTS discord_name text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'beta_access_cr113_discord') THEN
    ALTER TABLE public.beta_access ADD CONSTRAINT beta_access_cr113_discord CHECK (discord_name IS NULL OR length(discord_name) <= 40);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS beta_access_discord_idx ON public.beta_access (lower(discord_name)) WHERE discord_name IS NOT NULL;

-- 1. Publiczny zapis prośby: treść z 0185 + p_discord i flaga DISCORD_DUP. Stara sygnatura znika (inaczej wywołanie byłoby niejednoznaczne).
DROP FUNCTION IF EXISTS public.beta_request_submit(text, text, text, text, text, bytea);
CREATE OR REPLACE FUNCTION public.beta_request_submit(p_email text, p_sim text, p_heard text, p_ref text, p_message text, p_ip_hash bytea, p_discord text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_canon text; v_domain text; v_flags text[] := '{}'; v_cap int; v_ipl int; r public.beta_access;
  v_sim text := nullif(btrim(coalesce(p_sim, '')), '');
  v_disc text := nullif(btrim(ltrim(btrim(coalesce(p_discord, '')), '@')), ''); /*CR113*/
BEGIN
  IF NOT coalesce((SELECT value = 'true'::jsonb FROM public.site_settings WHERE key = 'beta_requests_enabled'), false) THEN RETURN 'off'; END IF;
  IF length(v_email) > 254 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' THEN RETURN 'invalid'; END IF;
  IF v_sim IS NOT NULL AND v_sim NOT IN ('MSFS2020','MSFS2024','XPLANE12','OTHER') THEN RETURN 'invalid'; END IF;
  IF length(v_disc) > 40 THEN RETURN 'invalid'; END IF;
  v_canon := public.beta_canonical_email(v_email); v_domain := split_part(v_email, '@', 2);

  PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(encode(p_ip_hash, 'hex'), v_email), 90));

  SELECT * INTO r FROM public.beta_access WHERE email = v_email::citext FOR UPDATE;
  IF FOUND THEN
    -- istniejący adres: nigdy nie zmienia statusu; PENDING może odświeżyć odpowiedzi (nie częściej niż co 10 min)
    IF r.last_request_at > now() - interval '10 minutes' THEN RETURN 'ok'; END IF;
    UPDATE public.beta_access SET request_count = least(request_count + 1, 1000), last_request_at = now(),
      sim_platform = CASE WHEN r.status = 'PENDING' THEN coalesce(v_sim, sim_platform) ELSE sim_platform END,
      discord_name = CASE WHEN r.status = 'PENDING' THEN coalesce(v_disc, discord_name) ELSE discord_name END,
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
  IF v_disc IS NOT NULL AND EXISTS (SELECT 1 FROM public.beta_access WHERE lower(discord_name) = lower(v_disc)) THEN v_flags := array_append(v_flags, 'DISCORD_DUP'); END IF;
  IF EXISTS (SELECT 1 FROM public.account_deletions WHERE email_hmac IS NOT NULL AND email_hmac = public.legal_email_hmac(v_email)) THEN v_flags := array_append(v_flags, 'RECENTLY_DELETED'); END IF;

  IF EXISTS (SELECT 1 FROM public.beta_disposable_domains WHERE domain = v_domain::citext) THEN
    INSERT INTO public.beta_access(email, status, note, decided_at, source, sim_platform, ip_hash, risk_flags, discord_name)
    VALUES (v_email::citext, 'REJECTED', 'auto: disposable domain', now(), 'FORM', v_sim, p_ip_hash, v_flags, v_disc);
    RETURN 'ok';
  END IF;

  INSERT INTO public.beta_access(email, status, source, sim_platform, heard_from, ref_slug, message, ip_hash, risk_flags, discord_name)
  VALUES (v_email::citext, 'PENDING', 'FORM', v_sim, left(nullif(btrim(coalesce(p_heard, '')), ''), 200),
          left(nullif(btrim(coalesce(p_ref, '')), ''), 40), left(nullif(btrim(coalesce(p_message, '')), ''), 500), p_ip_hash, v_flags, v_disc);
  RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION public.beta_request_submit(text, text, text, text, text, bytea, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.beta_request_submit(text, text, text, text, text, bytea, text) TO service_role;

-- 2. Lista admina: treść z 0185 + discord_name.
CREATE OR REPLACE FUNCTION public.admin_beta_list(p_status text DEFAULT 'APPROVED', p_after_created timestamptz DEFAULT NULL,
                                                  p_after_email text DEFAULT NULL, p_limit int DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_lim int := least(greatest(coalesce(p_limit, 50), 1), 100); v_rows jsonb; v_counts jsonb := NULL; v_limits jsonb := NULL; v_today int;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('PENDING','APPROVED','REJECTED') THEN RAISE EXCEPTION 'Unknown status'; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at, r.email), '[]'::jsonb) INTO v_rows FROM (
    SELECT email::text AS email, status, note, created_at, decided_at, invited_at, source, sim_platform, heard_from, ref_slug,
           left(message, 200) AS message, risk_flags, request_count, discord_name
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

-- 3. Polityka Prywatności: poprawka redakcyjna, bez ponownej akceptacji (LEGAL_VERSIONS.privacy = '2026-12-27' w tym samym deployu).
INSERT INTO public.legal_versions(doc, version, effective_at, requires_acceptance, summary)
VALUES ('privacy', '2026-12-27', now(), false, 'Beta access requests also store your Discord name. The Cloudflare Turnstile bot check now also protects the sign-in page.')
ON CONFLICT (doc, version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
-- Test:     SELECT to_regprocedure('public.beta_request_submit(text,text,text,text,text,bytea,text)') IS NOT NULL AS ok;
-- Rollback: DROP FUNCTION public.beta_request_submit(text,text,text,text,text,bytea,text); potem funkcje z sekcji 4 i 5 pliku 0185. Kolumna może zostać.
