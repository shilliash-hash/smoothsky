-- 0184 — CR-88: site_settings (ustawienia serwisu poza regułami gry) + przełącznik widoczności linku do donacji.
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). Wymaga: public.is_admin().
--
-- Decyzje:
--   * osobna tabela, NIE economy_config: to nie jest reguła gry, a landing page czyta ją anonimowo (tylko whitelista kluczy),
--   * adres Ko-fi zostaje w kodzie (src/lib/support.ts): przejęte konto admina nie podmieni linku; panel steruje tylko widocznością,
--   * zero wpływu na company_ledger, odznaki Supporter, wyceny i rozliczone loty; przyznane odznaki zostają przy OFF.
-- Rollback: DROP FUNCTION public.admin_set_site_setting(text, jsonb), public.admin_site_settings(), public.site_public_settings();
--           DROP TABLE public.site_settings;   (front przy błędzie odczytu chowa link: fail-closed)
BEGIN;

CREATE TABLE IF NOT EXISTS public.site_settings (
  key        text PRIMARY KEY CHECK (key IN ('donations_enabled')),
  value      jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
ALTER TABLE public.site_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.site_settings FROM PUBLIC, anon, authenticated;   -- bez polityk: tylko RPC

INSERT INTO public.site_settings(key, value) VALUES ('donations_enabled', 'true'::jsonb)   -- stan jak dziś (link widoczny)
ON CONFLICT (key) DO NOTHING;

-- Publiczny odczyt (landing page, gracze). Zwraca WYŁĄCZNIE whitelistę kluczy.
CREATE OR REPLACE FUNCTION public.site_public_settings()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'donations_enabled',
    coalesce((SELECT (value) = 'true'::jsonb FROM public.site_settings WHERE key = 'donations_enabled'), false))
$$;
REVOKE ALL ON FUNCTION public.site_public_settings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_public_settings() TO anon, authenticated;

-- Odczyt dla admina (wartości + kto/kiedy zmienił).
CREATE OR REPLACE FUNCTION public.admin_site_settings()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  RETURN coalesce((SELECT jsonb_object_agg(key, jsonb_build_object('value', value, 'updated_at', updated_at, 'updated_by', updated_by))
                   FROM public.site_settings), '{}'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.admin_site_settings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_site_settings() TO authenticated;

-- Zapis (atomowy upsert; whitelista kluczy + typ boolean).
CREATE OR REPLACE FUNCTION public.admin_set_site_setting(p_key text, p_value jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  IF p_key IS DISTINCT FROM 'donations_enabled' THEN RAISE EXCEPTION 'Unknown site setting' USING ERRCODE = '22023'; END IF;
  IF jsonb_typeof(p_value) IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Value must be true or false' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.site_settings(key, value, updated_at, updated_by) VALUES (p_key, p_value, now(), auth.uid())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = auth.uid();
  RETURN jsonb_build_object('key', p_key, 'value', p_value);
END $$;
REVOKE ALL ON FUNCTION public.admin_set_site_setting(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_site_setting(text, jsonb) TO authenticated;

COMMIT;
-- Test: SELECT public.site_public_settings();   → {"donations_enabled": true}
-- OFF:  zaloguj się jako admin w aplikacji i użyj Admin → Site & system → Donations (albo w SQL: UPDATE public.site_settings SET value='false'::jsonb WHERE key='donations_enabled';)
