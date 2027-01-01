-- 0231 · CR-146 · „Recent global” na tablicy odlotów: 20 ostatnich ukończonych lotów graczy
-- Ręczna, powtarzalna migracja (Supabase SQL Editor, cały plik). PRZED frontendem. Wymaga 0146 (pirep_reviews) i 0182 (companies.closed_at).
--
-- Zasady (Maciek, 2027-01-01):
--   * tylko COMPLETED z ACARS: bez anulowanych, porzuconych, webowych lotów testowych i lotów cofniętych w PIREP review;
--   * żadnych kwot; te same pola, które radar i tak pokazuje wszystkim w trakcie lotu, plus dystans i godzina lądowania;
--   * bez linii zamkniętych (także po usunięciu konta).
-- Koszt: TYLKO ODCZYT, bez nowej tabeli, indeksu, triggera i crona. Czyta od końca istniejący indeks flights_radar_completed
--   i zatrzymuje się na 20 lotach. Nie dotyka telemetry, settlement, estimate ani route_waypoints.
--
-- ROLLBACK (najpierw frontend): DROP FUNCTION public.world_recent_flights();
BEGIN;

DO $pre$ BEGIN
  IF to_regclass('public.pirep_reviews') IS NULL THEN RAISE EXCEPTION '0231 needs 0146 (pirep_reviews) first'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'closed_at') THEN
    RAISE EXCEPTION '0231 needs 0182 (companies.closed_at) first';
  END IF;
END $pre$;

-- Indeks z drizzle 0009; na PROD powinien już być, wtedy ta linia nic nie robi.
CREATE INDEX IF NOT EXISTS flights_radar_completed ON public.flights (completed_at, destination_icao) WHERE status = 'COMPLETED';

CREATE OR REPLACE FUNCTION public.world_recent_flights() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'flight_number', r.flight_number, 'origin_icao', r.origin_icao, 'destination_icao', r.destination_icao,
           'completed_at', r.completed_at, 'distance_nm', r.nm, 'airline_name', r.airline_name,
           'aircraft_model', r.model, 'registration', r.registration, 'is_own', r.is_own) ORDER BY r.completed_at DESC, r.id), '[]'::jsonb)
    FROM (
      SELECT f.id, f.flight_number, f.origin_icao, f.destination_icao, f.completed_at, round(f.distance_nm)::int AS nm,
             c.name AS airline_name, t.model, a.registration,
             coalesce(c.user_id = auth.uid() OR f.pilot_id = auth.uid(), false) AS is_own
        FROM flights f
        JOIN companies c ON c.id = f.company_id AND c.closed_at IS NULL
        JOIN fleet_aircraft a ON a.id = f.aircraft_id
        JOIN aircraft_types t ON t.id = a.aircraft_type_id
       WHERE auth.uid() IS NOT NULL
         AND f.status = 'COMPLETED' AND f.completed_at IS NOT NULL AND f.execution_source = 'ACARS_AGENT'
         AND NOT EXISTS (SELECT 1 FROM pirep_reviews p WHERE p.flight_id = f.id AND p.state = 'CLAWED_BACK')
       ORDER BY f.completed_at DESC
       LIMIT 20
    ) r
$$;

REVOKE ALL ON FUNCTION public.world_recent_flights() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.world_recent_flights() TO authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';

-- Kontrola (tylko odczyt): ile lotów z ostatnich 30 dni może trafić na tablicę i kiedy był ostatni
SELECT count(*) AS flights_30d, max(completed_at) AS last_landing FROM public.flights
 WHERE status = 'COMPLETED' AND execution_source = 'ACARS_AGENT' AND completed_at > now() - interval '30 days';
