-- 0199: szybsze liczenie ofert (Dispatch Route Board) bez zmiany wyników.
-- Małe, często wołane funkcje "LANGUAGE sql" z SET search_path / SECURITY DEFINER nie są
-- inline'owane, więc PostgreSQL planuje je od nowa przy każdym wywołaniu (tysiące razy na jedną
-- tablicę). Po zamianie na plpgsql plan jest trzymany w pamięci sesji. Treść funkcji, uprawnienia
-- i SECURITY DEFINER zostają bez zmian. Przerabia definicje, które są AKTUALNIE w bazie.
-- Można uruchomić wielokrotnie.
BEGIN;
DO $mig$
DECLARE r record; def text; n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid, p.prosrc FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
    WHERE p.pronamespace = 'public'::regnamespace AND l.lanname = 'sql' AND NOT p.proretset
      AND (p.prosecdef OR p.proconfig IS NOT NULL)  -- tylko te, których i tak nie da się inline'ować
      AND p.proname IN ('economy_number_or','airport_fuel_cycle_multiplier','airport_fuel_trend',
        'airport_fuel_market_price','airport_fuel_capacity','airport_fuel_stock','route_board_runway_ok',
        'route_board_paved_ok','runway_is_unpaved','airport_distance_nm','passenger_capacity','cargo_capacity',
        'aircraft_is_freighter','reputation_terms','supply_wave_at','airport_boom_active')
  LOOP
    def := pg_get_functiondef(r.oid);
    def := replace(def, 'LANGUAGE sql', 'LANGUAGE plpgsql');
    def := replace(def, r.prosrc, E'\nBEGIN RETURN (\n' || regexp_replace(r.prosrc, '[;\s]+$', '') || E'\n); END\n');
    EXECUTE def;
    n := n + 1;
  END LOOP;
  RAISE NOTICE '0199: przerobiono % funkcji', n;
END $mig$;
COMMIT;
SELECT count(*) AS funkcje_plpgsql FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
WHERE p.pronamespace = 'public'::regnamespace AND l.lanname = 'plpgsql'
  AND p.proname IN ('economy_number_or','airport_fuel_cycle_multiplier','airport_fuel_trend',
    'airport_fuel_market_price','airport_fuel_capacity','airport_fuel_stock','route_board_runway_ok',
    'route_board_paved_ok','runway_is_unpaved','airport_distance_nm','passenger_capacity','cargo_capacity',
    'aircraft_is_freighter','reputation_terms','supply_wave_at','airport_boom_active');
