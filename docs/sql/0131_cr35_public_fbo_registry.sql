-- 0131 · CR-35 Publiczny rejestr FBO na Live Radarze
-- Ręczna, powtarzalna migracja (Supabase SQL Editor → PROD). Jedna transakcja, ponowne uruchomienie = no-op.
-- Tylko ODCZYT: dwie funkcje STABLE + jeden częściowy indeks. Nie zmienia sald, wycen, rozliczonych lotów
-- ani żadnej istniejącej funkcji. Zależność: 0130 (CR-44) niewymagana technicznie, ale ten sam zbiór lotnisk co `eligible`.
--
-- 1) public_fbo_registry() — JEDEN wiersz na lotnisko z aktywnym FBO dowolnej firmy nieosobistej:
--    icao, name, lat, lon, elev (ft), n (liczba FBO), hq (jest MAIN), fuel, mx (jest co najmniej jedno z usługą).
--    Bez company_id, nazw firm, sald, kosztów i terminów zamknięcia (decommission_*). Payload ≈ 70 B / lotnisko.
-- 2) public_fbo_airport(p_icao) — firmy z FBO na jednym lotnisku (max 20): name, code, base_type, fuel, mx, since.
--    Wołane dopiero po kliknięciu znacznika.
-- Obie: tylko authenticated + service_role (anon nie dostaje rejestru).
--
-- Rollback: DROP FUNCTION public.public_fbo_registry(), public.public_fbo_airport(text);
--           DROP INDEX public.idx_company_fobs_cr35_active_airport;
BEGIN;

CREATE INDEX IF NOT EXISTS idx_company_fobs_cr35_active_airport
  ON public.company_fobs (airport_icao) WHERE closed_at IS NULL;

CREATE OR REPLACE FUNCTION public.public_fbo_registry() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'icao', g.icao, 'name', a.name, 'lat', a.lat, 'lon', a.lon, 'elev', a.elevation_ft,
             'n', g.n, 'hq', g.hq, 'fuel', g.fuel, 'mx', g.mx) ORDER BY g.icao)
      FROM (SELECT b.airport_icao AS icao, count(*)::integer AS n,
                   bool_or(b.base_type = 'MAIN') AS hq,
                   bool_or(b.has_fuel_contract) AS fuel, bool_or(b.has_maintenance_bay) AS mx
              FROM public.company_fobs b JOIN public.companies c ON c.id = b.company_id AND NOT c.is_personal
             WHERE b.closed_at IS NULL GROUP BY b.airport_icao) g
      JOIN public.airports a ON a.icao = g.icao), '[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.public_fbo_airport(p_icao text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_icao text := upper(trim(coalesce(p_icao, '')));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  IF v_icao !~ '^[A-Z0-9]{2,6}$' THEN RAISE EXCEPTION 'Invalid airport code'; END IF;
  RETURN jsonb_build_object('icao', v_icao, 'fbos', coalesce((
    SELECT jsonb_agg(jsonb_build_object('name', x.name, 'code', x.code, 'base_type', x.base_type,
                     'fuel', x.fuel, 'mx', x.mx, 'since', x.since) ORDER BY x.since, x.name)
      FROM (SELECT c.name, c.icao_code AS code, b.base_type, b.has_fuel_contract AS fuel,
                   b.has_maintenance_bay AS mx, b.created_at::date AS since
              FROM public.company_fobs b JOIN public.companies c ON c.id = b.company_id AND NOT c.is_personal
             WHERE b.airport_icao = v_icao AND b.closed_at IS NULL ORDER BY b.created_at, c.name LIMIT 20) x), '[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION public.public_fbo_registry(), public.public_fbo_airport(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_fbo_registry(), public.public_fbo_airport(text) TO authenticated, service_role;

COMMIT;
