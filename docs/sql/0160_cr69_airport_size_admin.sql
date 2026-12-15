-- CR-69 — Airport T-tool (admin) + blokada ręcznych poprawek size
-- Ręczna, powtarzalna migracja. Uruchom CAŁY plik naraz w Supabase SQL Editor (jedna transakcja).
-- Wymaga: 0155 (airport_dev_state, airport_dev_targets, is_admin()).
--
-- Co robi:
--   1) airports.size_locked — „rozmiar ustawiony ręcznie”. Import OurAirports (scripts/import-airports.py) pomija takie wiersze.
--      (Nie używamy classification_source: radar filtruje po wartości 'military'.)
--   2) airport_size_log — kto, kiedy, z jakiego T na jakie i dlaczego. RLS włączony, brak polityk (tylko SECURITY DEFINER).
--   3) admin_airport_size_get(icao) — aktualne T, typ, pas i trzy pule (pax / belly cargo / frachtowce).
--   4) admin_airport_size_set(icao, size, reason) — ustawia size (1–7), blokuje wiersz przed importem, zapisuje log
--      i przelicza cel paska rozwoju (CR-65) od nowych pul: poziom zostaje, postęp = 0.
--      Pule (pax / cargo) czytają size na bieżąco, więc nowe wartości działają od następnego odczytu; zamrożone wyceny i
--      rozliczone loty nie są ruszane. Migawka radaru odświeża się sama (TTL z economy_config).
-- Nie zmienia żadnej istniejącej funkcji. Można uruchomić ponownie.

DO $cr69$ BEGIN
  IF to_regprocedure('public.is_admin()') IS NULL THEN RAISE EXCEPTION '0160 needs public.is_admin()'; END IF;
  IF to_regprocedure('public.airport_dev_targets(text,integer)') IS NULL THEN RAISE EXCEPTION '0160 needs 0155 (airport_dev_targets)'; END IF;
  IF to_regclass('public.airport_dev_state') IS NULL THEN RAISE EXCEPTION '0160 needs 0155 (airport_dev_state)'; END IF;
END $cr69$;

-- 1) Blokada ------------------------------------------------------------------------------------------------------------------------
ALTER TABLE public.airports ADD COLUMN IF NOT EXISTS size_locked boolean NOT NULL DEFAULT false;

-- 2) Log zmian ----------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.airport_size_log (
  id         bigserial PRIMARY KEY,
  icao       text NOT NULL,
  from_size  smallint NOT NULL,
  to_size    smallint NOT NULL,
  reason     text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS airport_size_log_icao ON public.airport_size_log (icao, created_at DESC);
ALTER TABLE public.airport_size_log ENABLE ROW LEVEL SECURITY;

-- 3) Odczyt jednego lotniska (admin) ------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_airport_size_get(p_icao text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a airports%ROWTYPE; code text := upper(trim(p_icao));
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  SELECT * INTO a FROM airports WHERE icao = code;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown airport %', code; END IF;
  RETURN jsonb_build_object(
    'icao', a.icao, 'name', a.name, 'country', a.country, 'airport_type', a.airport_type, 'size', a.size,
    'size_locked', a.size_locked, 'data_source', a.data_source, 'longest_runway_ft', a.longest_runway_ft,
    'pax_pool', round(coalesce(public.passenger_capacity(a.icao), 0)),
    'cargo_pool', round(coalesce(public.cargo_capacity(a.icao), 0)),
    'freighter_pool', round(coalesce(public.freighter_capacity(a.icao), 0)),
    'last_change', (SELECT jsonb_build_object('from', l.from_size, 'to', l.to_size, 'reason', l.reason, 'at', l.created_at)
                      FROM airport_size_log l WHERE l.icao = a.icao ORDER BY l.created_at DESC, l.id DESC LIMIT 1));
END $$;

-- 4) Zmiana size (admin) ------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_airport_size_set(p_icao text, p_size int, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE code text := upper(trim(p_icao)); a airports%ROWTYPE; st airport_dev_state%ROWTYPE; t record;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'A reason is required'; END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 7 THEN RAISE EXCEPTION 'Size must be 1-7'; END IF;
  SELECT * INTO a FROM airports WHERE icao = code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown airport %', code; END IF;
  IF a.size = p_size AND a.size_locked THEN RETURN jsonb_build_object('icao', code, 'size', p_size, 'changed', false); END IF;

  UPDATE airports SET size = p_size, size_locked = true WHERE icao = code;
  INSERT INTO airport_size_log (icao, from_size, to_size, reason, created_by)
    VALUES (code, a.size, p_size, left(trim(p_reason), 300), auth.uid());

  -- CR-65: target of the current level is frozen from the pools at entry → recompute from the new pools, bar restarts (decision D3)
  SELECT * INTO st FROM airport_dev_state WHERE icao = code FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO t FROM airport_dev_targets(code, st.level);
    UPDATE airport_dev_state SET target_pax = t.pax, target_cargo_kg = t.cargo_kg, progress = 0, updated_at = now() WHERE icao = code;
  END IF;
  RETURN jsonb_build_object('icao', code, 'size', p_size, 'from', a.size, 'changed', true, 'bar_reset', st.icao IS NOT NULL);
END $$;

REVOKE ALL ON FUNCTION public.admin_airport_size_get(text), public.admin_airport_size_set(text,int,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_airport_size_get(text), public.admin_airport_size_set(text,int,text) TO authenticated;

-- Post-check (tylko odczyt):
--   SELECT to_regprocedure('public.admin_airport_size_set(text,integer,text)') IS NOT NULL AS fn,
--          EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='airports' AND column_name='size_locked') AS col;
