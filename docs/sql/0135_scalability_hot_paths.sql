-- 0135 · Skalowalność: zastąpienie zbędnych skanów pełnej historii (audyt 2026-12-11)
-- Ręczna, powtarzalna migracja (DEV → PROD). Jedna transakcja: jeśli którakolwiek kotwica nie pasuje, nic się nie zmienia.
-- Indeksy (ledger po reference, tablica „recent” Dashboardu) i usunięcie zduplikowanego indeksu są w OSOBNYM pliku
-- 0135b_scalability_indexes_concurrently.sql (CREATE INDEX CONCURRENTLY nie może działać w transakcji).
-- Kolejność: 0135 → 0135b (dowolny moment później; 0135 działa poprawnie także bez 0135b, tylko wolniej).
--
-- Zakres:
--   3) Ranking firm i pilotów: wynik liczony najwyżej raz na 15 min do tabel snapshot (leniwie, bez crona, bez czekania
--      na cudzy refresh), zamiast pełnego skanu flights + detoastu settlement + całego ledgera przy każdym wejściu
--      i globalnego locka. Treść leaderboard_totals() NIE jest zmieniana (te same liczby, z łatką CR-48), ranking pilotów
--      liczony tym samym zapytaniem co dotąd (sprawdzane kotwicą). Tygodniowy snapshot pozycji bez zmian w logice.
--   4) aircraft_finance: wpisy ledgera samolotu wyszukiwane przez reference = ANY(...) (indeks z 0135b zamiast skanu
--      całego ledgera firmy). Wynik identyczny.
--   5) Dossier (get_public_company_profile): 20 ostatnich lotów z indeksu keyset 0113 + loty aktywne, zamiast sortowania
--      wszystkich lotów linii.
--   6) get_live_radar_flights: kolumna route_waypoints zwraca NULL (front od 0113 bierze trasę z get_live_radar_route);
--      polityki RLS z (select auth.uid()) (liczone raz na zapytanie); pg_cron sprząta cron.job_run_details > 14 dni.
-- Nie zmienia: rozliczonych lotów, zamrożonych wycen, ledgera, salda, ACARS, ekonomii, uprawnień (te same polityki, ta sama treść).
BEGIN;

-- 0) Pomocnik łatek kotwicowych (wzorzec z 0127/0128) --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.s135_patch(p_fn text, p_marker text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*S135:' || p_marker || '*/' IN d) > 0 THEN RETURN; END IF;
  IF position(p_old IN d) = 0 THEN RAISE EXCEPTION 'S135: anchor % not found in %', p_marker, p_fn; END IF;
  IF position(p_old IN substr(d, position(p_old IN d) + length(p_old))) > 0 THEN
    RAISE EXCEPTION 'S135: anchor % is not unique in %', p_marker, p_fn; END IF;
  EXECUTE replace(d, p_old, p_new || '/*S135:' || p_marker || '*/');
END $$;

-- 1) Tabele snapshot rankingu (tylko serwer: RLS bez polityk, brak grantów dla anon/authenticated) -------------------------
CREATE TABLE IF NOT EXISTS public.leaderboard_totals_snapshot (
  company_id   uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  net_worth    numeric NOT NULL,
  flight_count bigint  NOT NULL,
  flight_hours numeric NOT NULL,
  passengers   bigint  NOT NULL
);
CREATE TABLE IF NOT EXISTS public.pilot_leaderboard_snapshot (
  user_id      uuid PRIMARY KEY,
  pilot_name   text,
  career_role  text,
  flight_hours numeric,
  flight_count bigint,
  earned       numeric
);
CREATE TABLE IF NOT EXISTS public.leaderboard_snapshot_state (
  id           boolean PRIMARY KEY DEFAULT true CHECK (id),
  refreshed_at timestamptz
);
INSERT INTO public.leaderboard_snapshot_state (id, refreshed_at) VALUES (true, NULL) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.leaderboard_totals_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pilot_leaderboard_snapshot  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leaderboard_snapshot_state  ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.leaderboard_totals_snapshot, public.pilot_leaderboard_snapshot, public.leaderboard_snapshot_state FROM anon, authenticated;
GRANT ALL ON public.leaderboard_totals_snapshot, public.pilot_leaderboard_snapshot, public.leaderboard_snapshot_state TO service_role;

INSERT INTO public.economy_config(key, value, description) VALUES
 ('leaderboard_snapshot_minutes', '15', 'Scalability 0135: company and pilot leaderboards are recomputed at most this often (minutes)')
ON CONFLICT (key) DO NOTHING;

-- 2) Kotwica: ranking pilotów na PROD musi być tym samym zapytaniem, które kopiujemy do refreshu ---------------------------
DO $$
DECLARE d text := pg_get_functiondef('public.get_pilot_leaderboard()'::regprocedure);
BEGIN
  IF position('/*S135:pilots*/' IN d) = 0 AND (
       position('LEFT JOIN flights f ON f.status=''COMPLETED'' AND (f.pilot_id=p.id OR (f.pilot_id IS NULL AND f.company_id=c.id))' IN d) = 0
    OR position('FILTER (WHERE f.pilot_mode IS NULL OR f.pilot_mode=''PERSONAL'')' IN d) = 0
    OR position('l.entry_type IN (''FLIGHT_COMMISSION'',''DIVIDEND'')' IN d) = 0) THEN
    RAISE EXCEPTION 'S135: get_pilot_leaderboard() differs from the repo version (0025) - send me pg_get_functiondef before running 0135';
  END IF;
END $$;

-- 3) Refresh snapshotu (najwyżej raz na N minut; równoległe wywołania nie czekają, tylko dostają poprzedni wynik) -----------
CREATE OR REPLACE FUNCTION public.leaderboard_snapshot_refresh(p_force boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  st public.leaderboard_snapshot_state%ROWTYPE;
  ttl interval := make_interval(mins => greatest(1, coalesce(public.economy_number_or('leaderboard_snapshot_minutes', 15), 15))::int);
BEGIN
  SELECT * INTO st FROM public.leaderboard_snapshot_state WHERE id;
  IF NOT p_force AND st.refreshed_at IS NOT NULL AND st.refreshed_at > now() - ttl THEN RETURN false; END IF;
  IF st.refreshed_at IS NULL THEN
    PERFORM pg_advisory_xact_lock(73920462);              -- first build ever: wait, so nobody gets an empty board
  ELSIF NOT pg_try_advisory_xact_lock(73920462) THEN
    RETURN false;                                         -- someone else is refreshing: serve the previous snapshot
  END IF;
  SELECT * INTO st FROM public.leaderboard_snapshot_state WHERE id;
  IF NOT p_force AND st.refreshed_at IS NOT NULL AND st.refreshed_at > now() - ttl THEN RETURN false; END IF;

  DELETE FROM public.leaderboard_totals_snapshot WHERE true;   -- pg_safeupdate rejects DELETE without WHERE
  INSERT INTO public.leaderboard_totals_snapshot (company_id, net_worth, flight_count, flight_hours, passengers)
  SELECT t.company_id, t.net_worth, t.flight_count, t.flight_hours, t.passengers FROM public.leaderboard_totals() t;

  -- Same query as get_pilot_leaderboard() in 0025 (checked by the anchor above), without the per-caller is_me column.
  DELETE FROM public.pilot_leaderboard_snapshot WHERE true;
  INSERT INTO public.pilot_leaderboard_snapshot (user_id, pilot_name, career_role, flight_hours, flight_count, earned)
  SELECT p.id, coalesce(p.callsign, c.name, 'Pilot '||left(p.id::text,4)), coalesce(p.career_role,'ENTREPRENEUR'),
   coalesce(round(sum(coalesce((f.settlement->>'minutes')::numeric,f.estimated_minutes))/60.0,1),0), count(f.id),
   coalesce((SELECT sum(amount) FROM pilot_ledger l WHERE l.user_id=p.id AND l.entry_type IN ('FLIGHT_COMMISSION','DIVIDEND')),0)
   + coalesce(sum(greatest((f.settlement->>'net')::numeric,0)) FILTER (WHERE f.pilot_mode IS NULL OR f.pilot_mode='PERSONAL'),0)
  FROM profiles p LEFT JOIN companies c ON c.user_id=p.id AND NOT c.is_personal
  LEFT JOIN flights f ON f.status='COMPLETED' AND (f.pilot_id=p.id OR (f.pilot_id IS NULL AND f.company_id=c.id))
  WHERE p.career_role IS NOT NULL GROUP BY p.id,c.name;

  UPDATE public.leaderboard_snapshot_state SET refreshed_at = now() WHERE id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.leaderboard_snapshot_refresh(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.leaderboard_snapshot_refresh(boolean) TO service_role;

-- 4) get_public_leaderboard: ten sam wynik i kolumny, czyta snapshot; globalny lock tylko przy pierwszym wejściu tygodnia ---
CREATE OR REPLACE FUNCTION public.get_public_leaderboard()
 RETURNS TABLE(company_name text, icao_code text, home_base_icao text, home_base_name text, is_supporter boolean, net_worth numeric, flight_count bigint, flight_hours numeric, passengers bigint, rank bigint, prev_week_rank integer)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE current_week date := date_trunc('week',now() AT TIME ZONE 'UTC')::date;
BEGIN
IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='42501'; END IF;
PERFORM public.leaderboard_snapshot_refresh(false);
IF NOT EXISTS (SELECT 1 FROM public.leaderboard_weekly_snapshots s WHERE s.week_start=current_week) THEN
  PERFORM pg_advisory_xact_lock(73920461);
  IF NOT EXISTS (SELECT 1 FROM public.leaderboard_weekly_snapshots s WHERE s.week_start=current_week) THEN
    INSERT INTO public.leaderboard_weekly_snapshots(week_start,company_id,rank)
    SELECT current_week,t.company_id,row_number() OVER(ORDER BY t.net_worth DESC,c.icao_code)::integer
    FROM public.leaderboard_totals_snapshot t JOIN public.companies c ON c.id=t.company_id
    JOIN public.airports a ON a.icao=c.home_base_icao WHERE NOT c.is_personal;
    UPDATE public.companies c SET prev_week_rank=(SELECT s.rank FROM public.leaderboard_weekly_snapshots s WHERE s.company_id=c.id AND s.week_start=current_week-7)
    WHERE EXISTS(SELECT 1 FROM public.leaderboard_weekly_snapshots current_snapshot WHERE current_snapshot.company_id=c.id AND current_snapshot.week_start=current_week);
  END IF;
END IF;
RETURN QUERY SELECT c.name,c.icao_code,c.home_base_icao,a.name,c.is_supporter,t.net_worth,t.flight_count,t.flight_hours,t.passengers,
  row_number() OVER(ORDER BY t.net_worth DESC,c.icao_code),c.prev_week_rank
FROM public.leaderboard_totals_snapshot t JOIN public.companies c ON c.id=t.company_id JOIN public.airports a ON a.icao=c.home_base_icao
WHERE NOT c.is_personal
ORDER BY t.net_worth DESC,c.icao_code;
END;
$function$;

-- 5) get_pilot_leaderboard: te same kolumny; is_me liczone dla wywołującego, dane ze snapshotu ---------------------------
--    (zmiana z LANGUAGE sql STABLE na plpgsql VOLATILE, bo może odświeżyć snapshot; front woła przez POST /rpc jak dotąd)
CREATE OR REPLACE FUNCTION public.get_pilot_leaderboard()
 RETURNS TABLE(pilot_name text, career_role text, flight_hours numeric, flight_count bigint, earned numeric, is_me boolean)
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RETURN; END IF;   -- as before: no rows for anonymous callers
  PERFORM public.leaderboard_snapshot_refresh(false);
  RETURN QUERY SELECT s.pilot_name, s.career_role, s.flight_hours, s.flight_count, s.earned, s.user_id = auth.uid()
  FROM public.pilot_leaderboard_snapshot s
  JOIN public.profiles p ON p.id = s.user_id AND p.career_role IS NOT NULL
  ORDER BY 3 DESC, 4 DESC, 5 DESC;
  /*S135:pilots*/
END;
$function$;

-- 6) aircraft_finance: wpisy samolotu przez reference = ANY(...) (indeksowalne), ten sam zbiór wierszy --------------------
SELECT pg_temp.s135_patch('public.aircraft_finance(uuid)', 'ledger_ref',
  'l.company_id=f.company_id AND (l.reference=f.registration OR l.reference IN(SELECT id::text FROM flights WHERE aircraft_id=f.id))',
  'l.company_id=f.company_id AND l.reference = ANY (array_append(ARRAY(SELECT id::text FROM flights WHERE aircraft_id=f.id), f.registration::text))');

-- 7) Dossier: 20 ostatnich COMPLETED z idx_flights_logbook_keyset + loty aktywne (zawsze nieliczne), potem ten sam sort ---
SELECT pg_temp.s135_patch('public.get_public_company_profile(text)', 'recent',
  'FROM flights fl JOIN fleet_aircraft fa ON fa.id = fl.aircraft_id',
  'FROM ((SELECT * FROM flights WHERE company_id = c.id AND status = ''COMPLETED'' ORDER BY completed_at DESC, id DESC LIMIT 20)'
  || ' UNION ALL (SELECT * FROM flights WHERE company_id = c.id AND status IN (''EN_ROUTE'',''DISPATCHED'',''DIVERTED''))) fl'
  || ' JOIN fleet_aircraft fa ON fa.id = fl.aircraft_id');

-- 8) Radar: route_waypoints nie jest już czytany z listy (od 0113 front bierze trasę z get_live_radar_route) -----------------
--    Kotwica odporna na białe znaki/wielkość liter; jeśli definicja na PROD nie ma tej kolumny w tym miejscu, krok jest
--    pomijany z NOTICE (to drobna optymalizacja, nie blokuje reszty migracji).
DO $$
DECLARE d text := pg_get_functiondef('public.get_live_radar_flights()'::regprocedure);
        re text := '([[:space:],])f\.route_waypoints([[:space:]]+FROM[[:space:]]+public\.flights[[:space:]]+f[[:space:]])';
        n int;
BEGIN
  IF position('/*S135:no_route*/' IN d) > 0 THEN RETURN; END IF;
  SELECT count(*) INTO n FROM regexp_matches(d, re, 'gi');
  IF n <> 1 THEN
    RAISE NOTICE 'S135: radar anchor matched % times in get_live_radar_flights() - step skipped, nothing changed there', n;
    RETURN;
  END IF;
  EXECUTE regexp_replace(d, re, '\1NULL::jsonb/*S135:no_route*/\2', 'i');
END $$;

-- 9) RLS: auth.uid() liczone raz na zapytanie (initplan), treść i uprawnienia polityk bez zmian ---------------------------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='companies' AND policyname='Owner reads own company') THEN
    ALTER POLICY "Owner reads own company" ON public.companies USING ((select auth.uid()) = user_id); END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='company_ledger' AND policyname='Owner reads own ledger') THEN
    ALTER POLICY "Owner reads own ledger" ON public.company_ledger
      USING (EXISTS (SELECT 1 FROM public.companies c WHERE c.id = company_id AND c.user_id = (select auth.uid()))); END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='fleet_aircraft' AND policyname='Owner reads own fleet') THEN
    ALTER POLICY "Owner reads own fleet" ON public.fleet_aircraft
      USING (EXISTS (SELECT 1 FROM public.companies c WHERE c.id = company_id AND c.user_id = (select auth.uid()))); END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='flights' AND policyname='Owners read flights') THEN
    ALTER POLICY "Owners read flights" ON public.flights
      USING (EXISTS (SELECT 1 FROM public.companies c WHERE c.id = company_id AND c.user_id = (select auth.uid()))); END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='pilot_ledger' AND policyname='Pilot reads own wallet') THEN
    ALTER POLICY "Pilot reads own wallet" ON public.pilot_ledger USING ((select auth.uid()) = user_id); END IF;
END $$;

-- 10) pg_cron: historia jobów (≈ 200 wierszy/dobę) trzymana 14 dni ------------------------------------------------------
DO $$ BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.schedule('smoothsky-cron-history-cleanup', '17 3 * * *',
      'DELETE FROM cron.job_run_details WHERE end_time < now() - interval ''14 days''');
  END IF;
END $$;

COMMIT;

-- Post-check (read-only):
--   SELECT position('/*S135:' IN pg_get_functiondef(p::regprocedure)) > 0 AS patched, p FROM unnest(ARRAY[
--     'public.aircraft_finance(uuid)','public.get_public_company_profile(text)','public.get_live_radar_flights()']) p;
--   SELECT refreshed_at FROM public.leaderboard_snapshot_state;          -- wypełnia się przy pierwszym wejściu na /leaderboard
--   SELECT jobname, schedule FROM cron.job WHERE jobname = 'smoothsky-cron-history-cleanup';
-- Ręczne przeliczenie rankingu (np. po korekcie admina): SELECT public.leaderboard_snapshot_refresh(true);
