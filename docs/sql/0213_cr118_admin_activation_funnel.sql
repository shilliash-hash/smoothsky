-- 0213 — CR-118: lejek aktywacji nowych kont w adminie (etap 1 lekkiej analityki bety).
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). Wymaga: 0128 (flight_career_facts), 0157 (beta_access),
-- 0182 (account_deletions), 0192 (companies.business_type).
-- Uruchom PRZED wypchnięciem frontendu.
--
-- Jedna funkcja TYLKO DO ODCZYTU: rejestracja -> kariera (linia, freelancer albo pilot) -> pierwszy dispatch -> ACARS połączony
--   -> 1. PIREP -> 2. PIREP, dla kont założonych w ostatnich 7 i 30 dniach oraz od początku.
-- Źródła: istniejące dane, więc działa wstecz. Nie ma nowej tabeli, triggera, crona ani zapisu; gracze niczego nie zauważą.
-- Zwraca same liczby (kilka wierszy), bez danych pojedynczych graczy.
--
-- Definicje:
--   * konta: bez usuniętych (ta sama reguła co 0187 i 0212) i bez administratorów;
--   * krok liczy się tylko wtedy, gdy zaliczone są wszystkie wcześniejsze, więc słupki nigdy nie rosną;
--   * dispatch: lot wykonywany przez gracza (własna firma, prywatny hangar albo cudza linia), także później anulowany;
--   * ACARS połączony: profiles.acars_last_seen (klient choć raz użył klucza gracza);
--   * PIREP: rozliczony lot ACARS z flight_career_facts; symulacja webowa się nie liczy;
--   * czas = mediana od rejestracji; dla kont, które doszły do danego kroku.
-- NIE zmienia: company_ledger, lotów, wycen, kont ani firm.
-- Rollback: DROP FUNCTION public.admin_activation_funnel();
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.flight_career_facts') IS NULL THEN RAISE EXCEPTION '0213 needs 0128 (flight_career_facts)'; END IF;
  IF to_regclass('public.beta_access') IS NULL THEN RAISE EXCEPTION '0213 needs 0157 (beta_access)'; END IF;
  IF to_regclass('public.account_deletions') IS NULL THEN RAISE EXCEPTION '0213 needs 0182 (account_deletions)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'business_type') THEN
    RAISE EXCEPTION '0213 needs 0192 (companies.business_type)';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.admin_activation_funnel()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_res jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;

  WITH acc AS MATERIALIZED (
    SELECT u.id, u.created_at AS joined_at,
           p.career_role IS NOT NULL OR EXISTS (SELECT 1 FROM public.companies c WHERE c.user_id = u.id AND NOT c.is_personal) AS career,
           p.acars_last_seen IS NOT NULL AS acars
      FROM auth.users u
      LEFT JOIN public.profiles p ON p.id = u.id
      LEFT JOIN public.account_deletions d ON d.user_id = u.id
     WHERE u.created_at IS NOT NULL AND u.deleted_at IS NULL AND d.status IS DISTINCT FROM 'DONE'
       AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = u.id AND r.role = 'admin')
  ), facts AS MATERIALIZED (
    SELECT a.*, x.first_dispatch, pr.at[1] AS pirep1, pr.at[2] AS pirep2
      FROM acc a
      -- dwa odczyty po indeksach: flights_company_created (własne firmy) i flights_pilot_idx (loty dla innych)
      LEFT JOIN LATERAL (
        SELECT least(
          (SELECT min(f.created_at) FROM public.companies c JOIN public.flights f ON f.company_id = c.id
            WHERE c.user_id = a.id AND coalesce(f.operator_id, f.pilot_id, a.id) = a.id),
          (SELECT min(f.created_at) FROM public.flights f WHERE f.pilot_id = a.id)) AS first_dispatch
      ) x ON true
      LEFT JOIN LATERAL (
        SELECT array_agg(t.completed_at ORDER BY t.completed_at) AS at
          FROM (SELECT k.completed_at FROM public.flight_career_facts k
                 WHERE k.operator_id = a.id AND k.is_acars ORDER BY k.completed_at LIMIT 2) t
      ) pr ON true
  ), steps AS MATERIALIZED (
    SELECT f.*,
           f.career AS s2,
           f.career AND f.first_dispatch IS NOT NULL AS s3,
           f.career AND f.first_dispatch IS NOT NULL AND f.acars AS s4,
           f.career AND f.first_dispatch IS NOT NULL AND f.acars AND f.pirep1 IS NOT NULL AS s5,
           f.career AND f.first_dispatch IS NOT NULL AND f.acars AND f.pirep2 IS NOT NULL AS s6
      FROM facts f
  ), win(ord, days) AS (VALUES (1, 7), (2, 30), (3, NULL::int)),
  agg AS (
    SELECT w.ord, w.days, count(s.id) AS n1,
           count(*) FILTER (WHERE s.s2) AS n2, count(*) FILTER (WHERE s.s3) AS n3, count(*) FILTER (WHERE s.s4) AS n4,
           count(*) FILTER (WHERE s.s5) AS n5, count(*) FILTER (WHERE s.s6) AS n6,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM s.first_dispatch - s.joined_at) / 3600) FILTER (WHERE s.s3) AS h3,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM s.pirep1 - s.joined_at) / 3600) FILTER (WHERE s.s5) AS h5,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM s.pirep2 - s.joined_at) / 3600) FILTER (WHERE s.s6) AS h6,
           count(*) FILTER (WHERE s.joined_at > now() - interval '48 hours') AS fresh
      FROM win w LEFT JOIN steps s ON w.days IS NULL OR s.joined_at > now() - make_interval(days => w.days)
     GROUP BY w.ord, w.days
  )
  SELECT jsonb_build_object(
    'generated_at', now(),
    -- zaproszeni (APPROVED), którzy nie założyli jeszcze konta; to krok przed rejestracją, bez podziału na okresy
    'invited_no_account', (SELECT count(*) FROM public.beta_access b
        WHERE b.status = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE lower(u.email::text) = lower(b.email::text))),
    'windows', (SELECT jsonb_agg(jsonb_build_object(
        'days', a.days, 'fresh_48h', a.fresh,
        'steps', jsonb_build_array(
          jsonb_build_object('id', 'registered', 'accounts', a.n1, 'median_hours', NULL),
          jsonb_build_object('id', 'career',     'accounts', a.n2, 'median_hours', NULL),
          jsonb_build_object('id', 'dispatch',   'accounts', a.n3, 'median_hours', round(a.h3::numeric, 1)),
          jsonb_build_object('id', 'acars',      'accounts', a.n4, 'median_hours', NULL),
          jsonb_build_object('id', 'pirep1',     'accounts', a.n5, 'median_hours', round(a.h5::numeric, 1)),
          jsonb_build_object('id', 'pirep2',     'accounts', a.n6, 'median_hours', round(a.h6::numeric, 1)))
      ) ORDER BY a.ord) FROM agg a)
  ) INTO v_res;
  RETURN v_res;
END $$;
REVOKE ALL ON FUNCTION public.admin_activation_funnel() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_activation_funnel() TO authenticated;

COMMIT;

-- Wynik (tylko odczyt): oczekiwane true, true, false.
SELECT to_regprocedure('public.admin_activation_funnel()') IS NOT NULL                                   AS function_ok,
       has_function_privilege('authenticated', 'public.admin_activation_funnel()', 'EXECUTE')            AS signed_in_can_call,
       has_function_privilege('anon', 'public.admin_activation_funnel()', 'EXECUTE')                     AS anon_can_call;
