-- 0228 — CR-144: „Last active” na liście graczy w adminie.
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). Wymaga: 0212 (admin_players_page).
-- Uruchom PRZED wypchnięciem frontendu (obecny frontend działa z nią dalej). Po 0228 NIE uruchamiaj ponownie 0212:
--   przywróciłaby drugą wersję funkcji i lista graczy zwracałaby błąd niejednoznaczności.
--
-- TYLKO ODCZYT istniejących danych, więc działa wstecz: bez nowej tabeli, kolumny, triggera, crona i zapisu przy akcjach graczy.
--   action_at  = ostatnia akcja w grze: dispatch lotu wykonywanego przez gracza, klient ACARS połączony jego kluczem
--                albo płatna decyzja w firmie (wynajem, leasing, zakup, przegląd, type rating, FBO, HQ, magazyn).
--   active_at  = późniejsza z dat: action_at albo ostatnia obecność w serwisie (logowanie lub odświeżenie sesji, dokładność ok. 1 h).
--                To odpowiada regulaminowi: „sign in, use SmoothSky or fly”.
-- Księga: liczą się tylko typy wpisów wynikające z kliknięcia gracza. Raty leasingu, koszty FBO, koncesje, dywidendy, bonusy
--   i zwroty powstają same albo przez innych graczy, więc porzucona linia nie wygląda na aktywną.
-- NIE zmienia: company_ledger, lotów, wycen, kont ani firm.
-- Rollback: DROP FUNCTION public.admin_players_page(text,text,text,timestamptz,uuid,int,text);
--           DROP FUNCTION public.admin_player_activity(uuid); potem uruchom ponownie 0212.
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.admin_players_page(text,text,text,timestamptz,uuid,integer)') IS NULL
     AND to_regprocedure('public.admin_players_page(text,text,text,timestamptz,uuid,integer,text)') IS NULL THEN
    RAISE EXCEPTION '0228 needs 0212 (admin_players_page)';
  END IF;
  IF NOT has_table_privilege('auth.sessions', 'SELECT') THEN RAISE EXCEPTION '0228: no read access to auth.sessions'; END IF;
END $$;

-- Pomocnicza, tylko dla admin_players_page: nikt nie może jej wywołać przez API.
CREATE OR REPLACE FUNCTION public.admin_player_activity(p_user uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_at timestamptz; v_what text; v_seen timestamptz;
BEGIN
  SELECT x.at, x.what INTO v_at, v_what FROM (
    (SELECT f.created_at AS at, 'DISPATCH' AS what FROM public.flights f
      WHERE f.pilot_id = p_user ORDER BY f.created_at DESC LIMIT 1)
    UNION ALL
    -- loty własnej firmy, ale tylko te, które wykonywał sam gracz (nie zatrudnieni piloci)
    SELECT o.created_at, 'DISPATCH' FROM public.companies c CROSS JOIN LATERAL (
      SELECT f.created_at FROM public.flights f
       WHERE f.company_id = c.id AND coalesce(f.operator_id, f.pilot_id, p_user) = p_user
       ORDER BY f.created_at DESC LIMIT 1) o
     WHERE c.user_id = p_user
    UNION ALL
    SELECT p.acars_last_seen, 'ACARS' FROM public.profiles p WHERE p.id = p_user
    UNION ALL
    SELECT o.created_at, o.entry_type FROM public.companies c CROSS JOIN LATERAL (
      SELECT l.created_at, l.entry_type FROM public.company_ledger l
       WHERE l.company_id = c.id AND l.entry_type IN ('LEASE_DEPOSIT','SPOT_RENTAL','LEASE_TERMINATION_FEE','AIRCRAFT_PURCHASE',
             'USED_AIRCRAFT_PURCHASE','AIRCRAFT_RETROFIT','MAINTENANCE','FOB_SETUP','FOB_MODULE','FOB_MODULE_UPGRADE','FOB_COMMERCIAL',
             'HQ_RELOCATION','WAREHOUSE_FACTORY_FEE','TYPE_RATING')
       ORDER BY l.id DESC LIMIT 1) o
     WHERE c.user_id = p_user
  ) x WHERE x.at IS NOT NULL ORDER BY x.at DESC LIMIT 1;

  -- refreshed_at w Supabase jest bez strefy, zapisane w UTC
  SELECT greatest(u.last_sign_in_at,
                  (SELECT max(greatest(s.created_at, s.updated_at, s.refreshed_at AT TIME ZONE 'UTC')) FROM auth.sessions s WHERE s.user_id = u.id))
    INTO v_seen FROM auth.users u WHERE u.id = p_user;

  RETURN jsonb_build_object('action_at', v_at, 'action', v_what, 'active_at', greatest(v_at, v_seen));
END $$;
REVOKE ALL ON FUNCTION public.admin_player_activity(uuid) FROM PUBLIC, anon, authenticated;

-- Nowy parametr p_sort zmienia sygnaturę. Stara wersja musi zniknąć, bo dwie naraz byłyby dla API niejednoznaczne.
-- Obecny frontend (6 parametrów) działa dalej dzięki wartości domyślnej.
DROP FUNCTION IF EXISTS public.admin_players_page(text, text, text, timestamptz, uuid, int);
CREATE OR REPLACE FUNCTION public.admin_players_page(
  p_view text DEFAULT 'ACTIVE', p_type text DEFAULT NULL, p_search text DEFAULT NULL,
  p_after_at timestamptz DEFAULT NULL, p_after_id uuid DEFAULT NULL, p_limit int DEFAULT 50, p_sort text DEFAULT 'JOINED')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_q   text := nullif(lower(btrim(coalesce(p_search, ''))), '');
  v_lim int  := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_sort text := CASE WHEN p_view = 'DELETED' THEN 'JOINED' ELSE coalesce(p_sort, 'JOINED') END;  -- usunięte konta nie mają aktywności
  v_sign int;
  v_res jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  IF p_view IS NULL OR p_view NOT IN ('ACTIVE', 'DELETED') THEN RAISE EXCEPTION 'Bad view'; END IF;
  IF p_type IS NOT NULL AND p_type NOT IN ('AIRLINE', 'FREELANCER', 'CONTRACT', 'NONE') THEN RAISE EXCEPTION 'Bad account type'; END IF;

  IF v_sort NOT IN ('JOINED', 'RECENT', 'IDLE') THEN RAISE EXCEPTION 'Bad sort'; END IF;
  v_sign := CASE WHEN v_sort = 'IDLE' THEN -1 ELSE 1 END;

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
  ), keyed AS MATERIALIZED (
    -- aktywność dla wszystkich pasujących kont liczymy tylko przy sortowaniu po niej; domyślna lista liczy ją dla 50 zwracanych wierszy
    SELECT h.*, CASE WHEN v_sort = 'JOINED' THEN h.joined_at
                     ELSE coalesce((public.admin_player_activity(h.id)->>'active_at')::timestamptz, h.joined_at) END AS sort_at
      FROM hit h
     WHERE h.deleted = (p_view = 'DELETED') AND (p_type IS NULL OR h.account_type = p_type)
  ), page AS (
    SELECT k.*, v_sign * extract(epoch FROM k.sort_at) AS k_at FROM keyed k
     WHERE p_after_at IS NULL OR p_after_id IS NULL
        OR (v_sign * extract(epoch FROM k.sort_at), k.id) < (v_sign * extract(epoch FROM p_after_at), p_after_id)
     ORDER BY k_at DESC, k.id DESC
     LIMIT v_lim + 1
  ), shown AS MATERIALIZED (
    SELECT p.*, CASE WHEN p.deleted THEN NULL ELSE public.admin_player_activity(p.id) END AS act
      FROM (SELECT * FROM page ORDER BY k_at DESC, id DESC LIMIT v_lim) p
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
        'deleted_at', CASE WHEN s.deleted THEN s.deleted_at END, 'auth_pending', s.auth_pending, 'deletion_due', s.deletion_due,
        'sort_at', s.sort_at, 'last_active_at', s.act->>'active_at', 'last_action_at', s.act->>'action_at', 'last_action', s.act->>'action'
      ) ORDER BY s.k_at DESC, s.id DESC) FROM shown s), '[]'::jsonb),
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
REVOKE ALL ON FUNCTION public.admin_players_page(text, text, text, timestamptz, uuid, int, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_players_page(text, text, text, timestamptz, uuid, int, text) TO authenticated;

COMMIT;

-- Wynik (tylko odczyt): podsumowanie aktywności kont (bez usuniętych) oraz function_ok = true, players_can_call_helper = false, pilot_index = true.
-- Ostatnia obecność w serwisie lub akcja w grze: ile kont w ciągu 24 h, 7 i 30 dni, oraz ile nie wykonało jeszcze żadnej akcji.
WITH a AS (
  SELECT (x.j->>'active_at')::timestamptz AS active_at, (x.j->>'action_at')::timestamptz AS action_at
    FROM auth.users u LEFT JOIN public.account_deletions d ON d.user_id = u.id
    CROSS JOIN LATERAL (SELECT public.admin_player_activity(u.id) AS j OFFSET 0) x
   WHERE u.deleted_at IS NULL AND d.status IS DISTINCT FROM 'DONE')
SELECT count(*) AS accounts,
       count(*) FILTER (WHERE active_at > now() - interval '24 hours') AS active_24h,
       count(*) FILTER (WHERE active_at > now() - interval '7 days')   AS active_7d,
       count(*) FILTER (WHERE active_at > now() - interval '30 days')  AS active_30d,
       count(*) FILTER (WHERE action_at > now() - interval '7 days')   AS played_7d,
       count(*) FILTER (WHERE action_at IS NULL)                       AS no_action_yet,
       to_regprocedure('public.admin_players_page(text,text,text,timestamptz,uuid,integer,text)') IS NOT NULL AS function_ok,
       has_function_privilege('authenticated', 'public.admin_player_activity(uuid)', 'EXECUTE')             AS players_can_call_helper,
       -- false = lista działa, ale sortowanie po aktywności będzie wolne przy tysiącach kont (daj znać, dołożymy indeks)
       EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute t ON t.attrelid = i.indrelid AND t.attnum = i.indkey[0]
                WHERE i.indrelid = 'public.flights'::regclass AND t.attname = 'pilot_id' AND i.indpred IS NULL)  AS pilot_index
  FROM a;
