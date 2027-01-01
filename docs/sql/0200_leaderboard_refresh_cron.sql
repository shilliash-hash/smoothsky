-- 0200: rankingi przeliczane w tle (pg_cron), a nie przy wejściu gracza na stronę.
-- Powód: przy 30 tys. lotów przeliczenie trwa dłużej niż 8-sekundowy limit zapytania gracza,
-- więc jest przerywane, ranking się nie odświeża i każde kolejne wejście zaczyna od nowa.
-- Po zmianie: gracz zawsze dostaje ostatni gotowy ranking, a cron liczy nowy co 15 minut.
-- Liczby w rankingu i zamrożone rozliczenia bez zmian. Można uruchomić wielokrotnie.
BEGIN;
DO $mig$
DECLARE
  def text := pg_get_functiondef('public.leaderboard_snapshot_refresh(boolean)'::regprocedure);
  old text := 'IF NOT p_force AND st.refreshed_at IS NOT NULL AND st.refreshed_at > now() - ttl THEN RETURN false; END IF;';
BEGIN
  IF position('/*LB0200*/' IN def) = 0 THEN
    IF position(old IN def) = 0 THEN
      RAISE EXCEPTION '0200: leaderboard_snapshot_refresh wygląda inaczej niż w repo, nic nie zmieniono';
    END IF;
    EXECUTE replace(def, old, 'IF NOT p_force AND EXISTS (SELECT 1 FROM public.leaderboard_totals_snapshot) THEN RETURN false; END IF; /*LB0200*/');
  END IF;
END $mig$;
SELECT cron.schedule('leaderboard_snapshot_refresh', '*/15 * * * *',
  $job$SET statement_timeout = '120s'; SELECT public.leaderboard_snapshot_refresh(true);$job$);
COMMIT;
SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'leaderboard_snapshot_refresh';
