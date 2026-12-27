-- 0212 — CR-117: lista graczy w adminie: usunięte konta osobno, filtr typu konta, stronicowanie w bazie.
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). Wymaga: 0182 (account_deletions), 0192 (companies.business_type).
-- Uruchom PRZED wypchnięciem frontendu (stary frontend działa dalej: admin_players() i admin_company_supporters() zostają).
--
-- Problem: admin_players() zwraca wszystkie konta naraz, razem z usuniętymi (CR-86 anonimizuje, a Auth robi soft-delete, więc wiersz
--   w auth.users zostaje), i liczy saldo oraz flotę każdej firmy przy każdym otwarciu i zapisie w adminie.
-- Zmiana: jedna funkcja tylko do odczytu, 50 wierszy na stronę (keyset: data założenia, id); saldo i flota tylko dla zwracanych wierszy.
-- NIE zmienia: company_ledger, lotów, wycen, kont ani firm. Nic nie jest kasowane ani przenoszone, to wyłącznie widok.
--
-- Typ konta: AIRLINE = firma business_type AIRLINE; FREELANCER = firma FREELANCER;
--   CONTRACT = kariera PILOT_ONLY bez własnej firmy (prywatny hangar się nie liczy); NONE = kariera jeszcze niewybrana.
-- Usunięte: tombstone DONE albo soft-delete w auth.users (ta sama reguła co leaderboard_user_hidden z 0187).
-- Rollback: DROP FUNCTION public.admin_players_page(text,text,text,timestamptz,uuid,int);
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.account_deletions') IS NULL THEN RAISE EXCEPTION '0212 needs 0182 (account_deletions)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'business_type') THEN
    RAISE EXCEPTION '0212 needs 0192 (companies.business_type)';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.admin_players_page(
  p_view text DEFAULT 'ACTIVE', p_type text DEFAULT NULL, p_search text DEFAULT NULL,
  p_after_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL, p_limit int DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_q   text := nullif(lower(btrim(coalesce(p_search, ''))), '');
  v_lim int  := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_res jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  IF p_view IS NULL OR p_view NOT IN ('ACTIVE', 'DELETED') THEN RAISE EXCEPTION 'Bad view'; END IF;
  IF p_type IS NOT NULL AND p_type NOT IN ('AIRLINE', 'FREELANCER', 'CONTRACT', 'NONE') THEN RAISE EXCEPTION 'Bad account type'; END IF;

  WITH base AS MATERIALIZED (
    SELECT u.id, coalesce(u.created_at, 'epoch'::timestamptz) AS joined_at, u.email::text AS email,
           coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', split_part(u.email, '@', 1)) AS username,
           p.callsign, p.roster_company_id,
           c.id AS company_id, c.name AS company_name, c.icao_code, coalesce(c.is_supporter, false) AS is_supporter,
           CASE WHEN c.business_type = 'FREELANCER' THEN 'FREELANCER'
                WHEN c.id IS NOT NULL THEN 'AIRLINE'
                WHEN p.career_role = 'PILOT_ONLY' THEN 'CONTRACT'
                ELSE 'NONE' END AS account_type,
           (coalesce(d.status = 'DONE', false) OR u.deleted_at IS NOT NULL) AS deleted,
           coalesce(d.status = 'DONE', false) AND u.deleted_at IS NULL AS auth_pending,
           coalesce(d.executed_at, u.deleted_at) AS deleted_at,
           CASE WHEN d.status = 'SCHEDULED' THEN d.scheduled_for END AS deletion_due
      FROM auth.users u
      LEFT JOIN public.profiles p ON p.id = u.id
      LEFT JOIN public.companies c ON c.user_id = u.id AND NOT c.is_personal
      LEFT JOIN public.account_deletions d ON d.user_id = u.id
  ), hit AS MATERIALIZED (
    SELECT * FROM base b
     WHERE v_q IS NULL
        OR position(v_q IN lower(concat_ws(' ', b.username, b.email, b.callsign, b.company_name, b.icao_code, b.id::text))) > 0
  ), page AS (
    SELECT * FROM hit h
     WHERE h.deleted = (p_view = 'DELETED')
       AND (p_type IS NULL OR h.account_type = p_type)
       AND (p_after_at IS NULL OR p_after_id IS NULL OR (h.joined_at, h.id) < (p_after_at, p_after_id))
     ORDER BY h.joined_at DESC, h.id DESC
     LIMIT v_lim + 1
  ), shown AS (
    SELECT * FROM page ORDER BY joined_at DESC, id DESC LIMIT v_lim
  )
  SELECT jsonb_build_object(
    'rows', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'user_id', s.id, 'joined_at', s.joined_at, 'account_type', s.account_type,
        -- usunięte konto: e-mail i nazwa to już tylko losowy skrót z Auth, więc ich nie wysyłamy
        'username', CASE WHEN s.deleted THEN NULL ELSE s.username END,
        'email',    CASE WHEN s.deleted THEN NULL ELSE s.email END,
        'callsign', CASE WHEN s.deleted THEN NULL ELSE s.callsign END,
        'company_id', s.company_id, 'company_name', s.company_name, 'icao_code', s.icao_code, 'is_supporter', s.is_supporter,
        'roster_company', (SELECT r.name || ' · ' || r.icao_code FROM public.companies r WHERE r.id = s.roster_company_id),
        'balance', coalesce((SELECT l.balance_after FROM public.company_ledger l WHERE l.company_id = s.company_id ORDER BY l.id DESC LIMIT 1), 0),
        'fleet_count', (SELECT count(*) FROM public.fleet_aircraft f WHERE f.company_id = s.company_id AND f.returned_at IS NULL),
        'deleted_at', CASE WHEN s.deleted THEN s.deleted_at END, 'auth_pending', s.auth_pending, 'deletion_due', s.deletion_due
      ) ORDER BY s.joined_at DESC, s.id DESC) FROM shown s), '[]'::jsonb),
    'has_more', (SELECT count(*) FROM page) > v_lim,
    -- liczniki przy przyciskach; uwzględniają wyszukiwanie, więc widać, w której zakładce jest trafienie
    'counts', (SELECT jsonb_build_object(
        'ACTIVE',  count(*) FILTER (WHERE NOT deleted),
        'DELETED', count(*) FILTER (WHERE deleted),
        'types', jsonb_build_object(
          'AIRLINE',    count(*) FILTER (WHERE account_type = 'AIRLINE'    AND deleted = (p_view = 'DELETED')),
          'FREELANCER', count(*) FILTER (WHERE account_type = 'FREELANCER' AND deleted = (p_view = 'DELETED')),
          'CONTRACT',   count(*) FILTER (WHERE account_type = 'CONTRACT'   AND deleted = (p_view = 'DELETED')),
          'NONE',       count(*) FILTER (WHERE account_type = 'NONE'       AND deleted = (p_view = 'DELETED'))))
      FROM hit)
  ) INTO v_res;
  RETURN v_res;
END $$;
REVOKE ALL ON FUNCTION public.admin_players_page(text, text, text, timestamptz, uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_players_page(text, text, text, timestamptz, uuid, int) TO authenticated;

COMMIT;

-- Wynik (tylko odczyt): ile kont trafi do której zakładki. Suma = liczba wierszy w auth.users.
SELECT count(*) FILTER (WHERE coalesce(d.status = 'DONE', false) OR u.deleted_at IS NOT NULL)              AS deleted,
       count(*) FILTER (WHERE NOT (coalesce(d.status = 'DONE', false) OR u.deleted_at IS NOT NULL))        AS active,
       to_regprocedure('public.admin_players_page(text,text,text,timestamptz,uuid,integer)') IS NOT NULL   AS function_ok
  FROM auth.users u LEFT JOIN public.account_deletions d ON d.user_id = u.id;
