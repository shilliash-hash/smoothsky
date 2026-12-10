-- 0130 · CR-44 Airport Diagram (EFB) na /bases + Traffic summary
-- Ręczna, powtarzalna migracja (Supabase SQL Editor → PROD). Jedna transakcja, ponowne uruchomienie = no-op.
-- Tylko ODCZYT: dwie funkcje STABLE + dwa częściowe indeksy. Nie zmienia sald, wycen, rozliczonych lotów ani żadnej istniejącej funkcji.
--
-- 1) airport_diagram_anchor(p_icao)  — wołane WYŁĄCZNIE przez Cloudflare Worker (/api/public/airport-diagram/:icao) przy pierwszym
--    „upieczeniu" diagramu lotniska. Zwraca współrzędne i dane katalogowe oraz `eligible` = czy na lotnisku jest aktywne FBO
--    (dowolnej firmy). Worker odpytuje Overpass tylko dla eligible=true, więc nikt nie wymusi pobrania 49 000 lotnisk.
--    Nie zwraca właściciela, firmy ani żadnych danych finansowych.
-- 2) airport_traffic_summary(p_icao, p_days) — sekcja „Traffic" panelu Airport: operatorzy z FBO na lotnisku + top 5 operatorów
--    i typów z rozliczonych lotów (COMPLETED) z ostatnich p_days dni (domyślnie 30, max 90). Agregat, max ~25 wierszy w jednym
--    jsonb, bez JSONB telemetrii/settlement/estimate. Tylko nazwa i kod ICAO firmy (jak w publicznym leaderboardzie),
--    bez company_id, sald i właścicieli. Firmy osobiste (is_personal) trafiają do „Other".
--
-- Rollback: DROP FUNCTION public.airport_diagram_anchor(text), public.airport_traffic_summary(text, integer);
--           DROP INDEX public.idx_flights_cr44_dest_done, public.idx_flights_cr44_orig_done;
BEGIN;

-- Indeksy pod ruch lotniska (częściowe, tylko rozliczone loty; INCLUDE → index-only scan dla agregatu).
CREATE INDEX IF NOT EXISTS idx_flights_cr44_dest_done
  ON public.flights (destination_icao, completed_at DESC) INCLUDE (company_id, aircraft_id)
  WHERE status = 'COMPLETED';
CREATE INDEX IF NOT EXISTS idx_flights_cr44_orig_done
  ON public.flights (origin_icao, completed_at DESC) INCLUDE (company_id, aircraft_id)
  WHERE status = 'COMPLETED';

CREATE OR REPLACE FUNCTION public.airport_diagram_anchor(p_icao text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'icao', a.icao, 'name', a.name, 'lat', a.lat, 'lon', a.lon, 'size', a.size,
    'elevation_ft', a.elevation_ft, 'longest_runway_ft', a.longest_runway_ft,
    'longest_paved_ft', a.longest_paved_ft, 'longest_unpaved_ft', a.longest_unpaved_ft,
    'runway_surface', a.runway_surface, 'has_water', a.has_water,
    'eligible', EXISTS (SELECT 1 FROM public.company_fobs f WHERE f.airport_icao = a.icao AND f.closed_at IS NULL))
  FROM public.airports a
  WHERE a.icao = upper(trim(p_icao)) AND upper(trim(p_icao)) ~ '^[A-Z0-9]{2,6}$'
$$;

CREATE OR REPLACE FUNCTION public.airport_traffic_summary(p_icao text, p_days integer DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_icao text := upper(trim(coalesce(p_icao, '')));
  v_days integer := least(90, greatest(1, coalesce(p_days, 30)));
  v_since timestamptz;
  res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  IF v_icao !~ '^[A-Z0-9]{2,6}$' THEN RAISE EXCEPTION 'Invalid airport code'; END IF;
  v_since := now() - make_interval(days => v_days);

  -- jeden lot = jedno ujęcie (lot A→A nie liczy się podwójnie)
  WITH f AS MATERIALIZED (
    SELECT x.company_id, x.aircraft_id FROM flights x
     WHERE x.status = 'COMPLETED' AND x.destination_icao = v_icao AND x.completed_at >= v_since
    UNION ALL
    SELECT x.company_id, x.aircraft_id FROM flights x
     WHERE x.status = 'COMPLETED' AND x.origin_icao = v_icao AND x.destination_icao <> v_icao AND x.completed_at >= v_since
  ), tot AS (SELECT count(*)::integer AS n FROM f),
  ops AS (
    SELECT c.name, c.icao_code AS code, count(*)::integer AS flights
      FROM f JOIN companies c ON c.id = f.company_id AND NOT c.is_personal
     GROUP BY c.id, c.name, c.icao_code ORDER BY count(*) DESC, c.name LIMIT 5),
  ty AS (
    SELECT t.manufacturer, t.model, count(*)::integer AS flights
      FROM f JOIN fleet_aircraft fa ON fa.id = f.aircraft_id JOIN aircraft_types t ON t.id = fa.aircraft_type_id
     GROUP BY t.id, t.manufacturer, t.model ORDER BY count(*) DESC, t.model LIMIT 5),
  fbos AS (
    SELECT c.name, c.icao_code AS code, b.base_type, b.has_fuel_contract AS fuel, b.has_maintenance_bay AS maintenance, b.created_at
      FROM company_fobs b JOIN companies c ON c.id = b.company_id AND NOT c.is_personal
     WHERE b.airport_icao = v_icao AND b.closed_at IS NULL ORDER BY b.created_at LIMIT 20)
  SELECT jsonb_build_object('icao', v_icao, 'days', v_days, 'total', (SELECT n FROM tot),
    'operators', coalesce((SELECT jsonb_agg(to_jsonb(ops) ORDER BY ops.flights DESC, ops.name) FROM ops), '[]'::jsonb),
    'operators_distinct', (SELECT count(DISTINCT f.company_id) FROM f JOIN companies c ON c.id = f.company_id AND NOT c.is_personal),
    'operators_other', greatest(0, (SELECT n FROM tot) - coalesce((SELECT sum(flights) FROM ops), 0)::integer),
    'types', coalesce((SELECT jsonb_agg(to_jsonb(ty) ORDER BY ty.flights DESC, ty.model) FROM ty), '[]'::jsonb),
    'types_distinct', (SELECT count(DISTINCT fa.aircraft_type_id) FROM f JOIN fleet_aircraft fa ON fa.id = f.aircraft_id),
    'types_other', greatest(0, (SELECT n FROM tot) - coalesce((SELECT sum(flights) FROM ty), 0)::integer),
    'fbos', coalesce((SELECT jsonb_agg(to_jsonb(fbos) - 'created_at' ORDER BY fbos.created_at) FROM fbos), '[]'::jsonb))
  INTO res;
  RETURN res;
END $$;

REVOKE ALL ON FUNCTION public.airport_diagram_anchor(text), public.airport_traffic_summary(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.airport_diagram_anchor(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.airport_traffic_summary(text, integer) TO authenticated, service_role;

COMMIT;
