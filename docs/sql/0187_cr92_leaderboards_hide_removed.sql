-- 0187 — CR-92: usunięte konta (CR-86) znikają ze wszystkich leaderboardów.
-- Ręczna, powtarzalna migracja (Supabase SQL Editor, jedna transakcja: brak kotwicy = nic się nie zmienia).
-- Wymaga: 0135 (snapshot rankingu), 0118/0126/0133/0150 (refresh_specialization_leagues), 0140 (ranking reputacji),
--         0154 (sezony lig), 0182 (account_deletions + companies.closed_at).
--
-- Problem: account_deletion_execute (0182) anonimizuje firmę ("Closed airline XXXXXX", closed_at) i profil (callsign NULL),
-- ale żaden ranking nie patrzy na closed_at ani na tombstone. Efekt: "Closed airline ..." wisi w rankingu firm, reputacji,
-- ligach specjalizacji (all-time i sezon, w tym w walce o trofea), a usunięty pilot w rankingu pilotów (pod nazwą
-- "Closed airline ..." albo "Pilot abcd").
--
-- Co robi:
--   1) public.leaderboard_user_hidden(uuid): pilot jest ukryty, gdy ma tombstone account_deletions.status = 'DONE'
--      albo jego tożsamość w auth.users nie istnieje / jest soft-deleted (deleted_at). Tylko dla funkcji serwera.
--   2) Firmy: ukryte, gdy companies.closed_at IS NOT NULL (ustawia to wyłącznie CR-86).
--   3) Kotwice (pg_get_functiondef + replace, jak 0135/0183) — funkcje łatane wcześniej na PROD (CR-47/49/61) NIE są
--      nadpisywane w całości:
--        leaderboard_snapshot_refresh  — snapshot firm i pilotów buduje się bez usuniętych (rangi bez dziur),
--        get_public_leaderboard        — filtr przy odczycie + tygodniowy snapshot pozycji bez zamkniętych firm,
--        get_pilot_leaderboard         — filtr przy odczycie,
--        get_reputation_leaderboard    — filtr (ranking liczony na żywo, row_number bez dziur),
--        refresh_specialization_leagues, league_season_refresh — ligi all-time i sezonowe (a więc i przyszłe trofea).
--   4) Trigger: gdy tombstone przechodzi w DONE albo firma dostaje closed_at, wszystkie snapshoty rankingów są
--      oznaczane jako nieaktualne (refreshed_at = NULL), więc następne otwarcie rankingu przebudowuje je od razu
--      zamiast po 15 minutach. Bez crona, bez pollingu, zero dodatkowych zapytań z frontu.
--
-- NIE zmienia: company_ledger, lotów, wycen, rozliczeń (frozen quotes / settled flights), danych firm, faktów lig,
-- przyznanych już trofeów (league_trophies to zamrożona historia; nowe sezony po prostu nie policzą usuniętych firm),
-- historycznych wierszy leaderboard_weekly_snapshots, Airlift (zamknięte akcje = historia), Dossier.
-- Egress: bez zmian kolumn i sygnatur (front i types.ts bez zmian); jeden wiersz mniej na każde usunięte konto.
--
-- Rollback: blok "ROLLBACK" na końcu pliku (odwraca kotwice, usuwa triggery i funkcje CR-92).
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.account_deletions') IS NULL THEN RAISE EXCEPTION '0187 needs 0182 (account_deletions)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'closed_at') THEN
    RAISE EXCEPTION '0187 needs 0182 (companies.closed_at)';
  END IF;
  IF to_regprocedure('public.leaderboard_snapshot_refresh(boolean)') IS NULL THEN RAISE EXCEPTION '0187 needs 0135'; END IF;
  IF to_regprocedure('public.get_reputation_leaderboard(integer)') IS NULL THEN RAISE EXCEPTION '0187 needs 0140'; END IF;
  IF to_regprocedure('public.league_season_refresh(uuid)') IS NULL THEN RAISE EXCEPTION '0187 needs 0154'; END IF;
END $$;

-- 1) Czy pilot jest usunięty --------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.leaderboard_user_hidden(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.account_deletions d WHERE d.user_id = p_user AND d.status = 'DONE')
      OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user AND u.deleted_at IS NULL);
$$;
REVOKE ALL ON FUNCTION public.leaderboard_user_hidden(uuid) FROM PUBLIC, anon, authenticated;  -- nie może być wyrocznią "czy X usunął konto"

-- 2) Kotwice ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr92_patch(p_fn text, p_key text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text := pg_get_functiondef(p_fn::regprocedure); n int;
BEGIN
  IF position('/*CR92:' || p_key || '*/' IN d) > 0 THEN
    RAISE NOTICE 'CR92: % already patched (%)', p_fn, p_key; RETURN;
  END IF;
  n := (length(d) - length(replace(d, p_old, ''))) / length(p_old);
  IF n = 0 THEN
    RAISE EXCEPTION 'CR92: anchor "%" not found in % - send me SELECT pg_get_functiondef(''%''::regprocedure) before running 0187', p_old, p_fn, p_fn;
  END IF;
  EXECUTE replace(d, p_old, p_new);
  RAISE NOTICE 'CR92: % patched (%), % place(s)', p_fn, p_key, n;
END $$;

-- 2a) snapshot firm i pilotów (0135): budowany bez usuniętych, więc rangi i tygodniowe pozycje są ciągłe
SELECT pg_temp.cr92_patch('public.leaderboard_snapshot_refresh(boolean)', 'totals',
  'FROM public.leaderboard_totals() t;',
  'FROM public.leaderboard_totals() t JOIN public.companies cc ON cc.id = t.company_id WHERE cc.closed_at IS NULL /*CR92:totals*/;');
SELECT pg_temp.cr92_patch('public.leaderboard_snapshot_refresh(boolean)', 'pilots',
  'WHERE p.career_role IS NOT NULL GROUP BY p.id,c.name;',
  'WHERE p.career_role IS NOT NULL AND NOT public.leaderboard_user_hidden(p.id) /*CR92:pilots*/ GROUP BY p.id,c.name;');

-- 2b) odczyt (siatka bezpieczeństwa na czas, zanim snapshot się przebuduje); rank i tak liczony przez row_number
SELECT pg_temp.cr92_patch('public.get_public_leaderboard()', 'public',
  'WHERE NOT c.is_personal',
  'WHERE NOT c.is_personal AND c.closed_at IS NULL /*CR92:public*/');
SELECT pg_temp.cr92_patch('public.get_pilot_leaderboard()', 'pilots',
  'JOIN public.profiles p ON p.id = s.user_id AND p.career_role IS NOT NULL',
  'JOIN public.profiles p ON p.id = s.user_id AND p.career_role IS NOT NULL AND NOT public.leaderboard_user_hidden(s.user_id) /*CR92:pilots*/');
SELECT pg_temp.cr92_patch('public.get_reputation_leaderboard(integer)', 'rep',
  'WHERE r.counted_flights >= min_f AND NOT c.is_personal',
  'WHERE r.counted_flights >= min_f AND NOT c.is_personal AND c.closed_at IS NULL /*CR92:rep*/');

-- 2c) ligi specjalizacji: all-time (łatane już przez CR-47/49/61 - tylko kotwice) i sezon (a więc i trofea przy finalizacji)
SELECT pg_temp.cr92_patch('public.refresh_specialization_leagues(boolean)', 'spec',
  'c.id = ff.company_id AND NOT c.is_personal',
  'c.id = ff.company_id AND NOT c.is_personal AND c.closed_at IS NULL /*CR92:spec*/');
SELECT pg_temp.cr92_patch('public.refresh_specialization_leagues(boolean)', 'spec_coop',
  'c.id = l.company_id AND NOT c.is_personal',
  'c.id = l.company_id AND NOT c.is_personal AND c.closed_at IS NULL /*CR92:spec_coop*/');
SELECT pg_temp.cr92_patch('public.league_season_refresh(uuid)', 'season',
  'c.id = ff.company_id AND NOT c.is_personal',
  'c.id = ff.company_id AND NOT c.is_personal AND c.closed_at IS NULL /*CR92:season*/');
SELECT pg_temp.cr92_patch('public.league_season_refresh(uuid)', 'season_coop',
  'c.id = l.company_id AND NOT c.is_personal',
  'c.id = l.company_id AND NOT c.is_personal AND c.closed_at IS NULL /*CR92:season_coop*/');

-- 3) Natychmiastowa przebudowa po usunięciu konta (bez crona: następny odczyt rankingu przebudowuje snapshot) --------------
CREATE OR REPLACE FUNCTION public.leaderboards_mark_stale() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.leaderboard_snapshot_state   SET refreshed_at = NULL WHERE id AND refreshed_at IS NOT NULL;
  UPDATE public.specialization_league_state  SET refreshed_at = NULL WHERE id AND refreshed_at IS NOT NULL;  -- watermark zostaje: bez pełnego skanu lotów
  UPDATE public.league_seasons SET refreshed_at = NULL WHERE status IN ('OPEN', 'CLOSING') AND refreshed_at IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION public.leaderboards_mark_stale() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.leaderboards_stale_on_removal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.leaderboards_mark_stale();
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.leaderboards_stale_on_removal() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS cr92_deletion_done ON public.account_deletions;
CREATE TRIGGER cr92_deletion_done AFTER INSERT ON public.account_deletions
  FOR EACH ROW WHEN (NEW.status = 'DONE') EXECUTE FUNCTION public.leaderboards_stale_on_removal();
DROP TRIGGER IF EXISTS cr92_deletion_done_upd ON public.account_deletions;
CREATE TRIGGER cr92_deletion_done_upd AFTER UPDATE OF status ON public.account_deletions
  FOR EACH ROW WHEN (NEW.status = 'DONE' AND OLD.status IS DISTINCT FROM 'DONE') EXECUTE FUNCTION public.leaderboards_stale_on_removal();
DROP TRIGGER IF EXISTS cr92_company_closed ON public.companies;
CREATE TRIGGER cr92_company_closed AFTER UPDATE OF closed_at ON public.companies
  FOR EACH ROW WHEN (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NOT NEW.is_personal)
  EXECUTE FUNCTION public.leaderboards_stale_on_removal();

-- 4) Konta usunięte przed tą migracją: pierwszy odczyt rankingu przebuduje snapshoty już bez nich
SELECT public.leaderboards_mark_stale();

COMMIT;

-- Post-check (tylko odczyt):
-- SELECT p.fn, position('/*CR92:' IN pg_get_functiondef(p.fn::regprocedure)) > 0 AS patched
--   FROM (VALUES ('public.leaderboard_snapshot_refresh(boolean)'), ('public.get_public_leaderboard()'), ('public.get_pilot_leaderboard()'),
--                ('public.get_reputation_leaderboard(integer)'), ('public.refresh_specialization_leagues(boolean)'),
--                ('public.league_season_refresh(uuid)')) p(fn);                                   -- 6 x true
-- SELECT tgname FROM pg_trigger WHERE tgname LIKE 'cr92_%' ORDER BY 1;                         -- 3 wiersze
-- Po otwarciu /leaderboard w grze:
-- SELECT count(*) FROM public.leaderboard_totals_snapshot t JOIN public.companies c ON c.id = t.company_id
--  WHERE c.closed_at IS NOT NULL;                                                                -- 0
-- SELECT count(*) FROM public.pilot_leaderboard_snapshot s WHERE public.leaderboard_user_hidden(s.user_id);   -- 0

-- ROLLBACK (odwraca kotwice; uruchom tylko w razie potrzeby):
-- BEGIN;
-- DROP TRIGGER IF EXISTS cr92_deletion_done ON public.account_deletions;
-- DROP TRIGGER IF EXISTS cr92_deletion_done_upd ON public.account_deletions;
-- DROP TRIGGER IF EXISTS cr92_company_closed ON public.companies;
-- DO $$ DECLARE r record; d text; BEGIN
--   FOR r IN SELECT * FROM (VALUES
--     ('public.leaderboard_snapshot_refresh(boolean)', ' JOIN public.companies cc ON cc.id = t.company_id WHERE cc.closed_at IS NULL /*CR92:totals*/', ''),
--     ('public.leaderboard_snapshot_refresh(boolean)', ' AND NOT public.leaderboard_user_hidden(p.id) /*CR92:pilots*/', ''),
--     ('public.get_public_leaderboard()', ' AND c.closed_at IS NULL /*CR92:public*/', ''),
--     ('public.get_pilot_leaderboard()', ' AND NOT public.leaderboard_user_hidden(s.user_id) /*CR92:pilots*/', ''),
--     ('public.get_reputation_leaderboard(integer)', ' AND c.closed_at IS NULL /*CR92:rep*/', ''),
--     ('public.refresh_specialization_leagues(boolean)', ' AND c.closed_at IS NULL /*CR92:spec*/', ''),
--     ('public.refresh_specialization_leagues(boolean)', ' AND c.closed_at IS NULL /*CR92:spec_coop*/', ''),
--     ('public.league_season_refresh(uuid)', ' AND c.closed_at IS NULL /*CR92:season*/', ''),
--     ('public.league_season_refresh(uuid)', ' AND c.closed_at IS NULL /*CR92:season_coop*/', '')) v(fn, a, b)
--   LOOP d := pg_get_functiondef(r.fn::regprocedure); IF position(r.a IN d) > 0 THEN EXECUTE replace(d, r.a, r.b); END IF; END LOOP;
-- END $$;
-- DROP FUNCTION IF EXISTS public.leaderboards_stale_on_removal();
-- DROP FUNCTION IF EXISTS public.leaderboards_mark_stale();
-- DROP FUNCTION IF EXISTS public.leaderboard_user_hidden(uuid);
-- COMMIT;
