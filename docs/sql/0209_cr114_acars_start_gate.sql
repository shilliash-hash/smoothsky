-- 0209 · CR-114 ACARS start gate: a dispatched flight starts only parked at the departure airport
-- Ręczna, powtarzalna migracja. Jedna transakcja: jeśli kotwica nie pasuje, nic się nie zmienia.
-- Wymaga: 0152 (CR-63, acars_position), 0092 (CR-21, acars_connect), 0192 (CR-97).
--
-- Dotąd: pierwszy raport pozycji (skądkolwiek, także z powietrza) ustawiał EN_ROUTE i departed_at.
-- Teraz:
--   1) Pierwszy raport jest przyjmowany tylko z postoju (faza PREFLIGHT, GS <= 5 kt) i do acars_start_radius_nm od lotniska DEP.
--      Odmowa = P0423 (HTTP 422): lot zostaje DISPATCHED, departed_at puste, nic nie jest naliczane ani anulowane.
--   2) Dopóki lot nie był w powietrzu, kolejne raporty muszą pochodzić z okolic DEP (raporty z ziemi i TAKEOFF:
--      acars_liftoff_radius_nm). Pierwszy raport już ze wznoszenia lub późniejszej fazy (utrata połączenia w kołowaniu
--      lub przy starcie) ma dodatkowo zapas = czas od ostatniego raportu x 1,3 prędkości przelotowej.
--   3) acars_connect zwraca origin_lat, origin_lon i start_radius_nm, żeby ACARS 1.7.0 pokazał, czego brakuje.
-- Stan silników sprawdza klient 1.7.0 (serwer go nie dostaje).
-- Kontynuacja po diversion: origin_icao = lotnisko, na którym samolot stoi, więc działa ta sama reguła.
-- Nie zmienia: lotów będących już EN_ROUTE (kontrola nr 2 tylko dla lotów ze znacznikiem telemetry.start_gate),
--   wznowień, zamrożonych wycen, rozliczonych lotów, PIREP, ledger.
-- Wyłącznik bez migracji: UPDATE economy_config SET value='0' WHERE key='acars_start_gate_enabled';
BEGIN;
SET LOCAL lock_timeout = '10s';

INSERT INTO public.economy_config (key, value, description) VALUES
  ('acars_start_gate_enabled', '1', 'CR-114: 1 = a dispatched flight starts only parked at the departure airport, 0 = off'),
  ('acars_start_radius_nm',    '3', 'CR-114: maximum distance from the departure airport for the first ACARS report (NM)'),
  ('acars_liftoff_radius_nm',  '8', 'CR-114: maximum distance from the departure airport until the aircraft is airborne (NM)')
ON CONFLICT (key) DO NOTHING;

-- 1) Pierwszy raport: zwraca znacznik do telemetry albo odmawia ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acars_start_gate(f public.flights, p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $function$
DECLARE o_lat double precision; o_lon double precision; nm numeric; r numeric := economy_number_or('acars_start_radius_nm', 3);
BEGIN
  IF economy_number_or('acars_start_gate_enabled', 1) = 0 THEN RETURN '{}'::jsonb; END IF;
  IF jsonb_typeof(p->'lat') IS DISTINCT FROM 'number' OR jsonb_typeof(p->'lon') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'Invalid GPS position' USING ERRCODE = 'P0422';
  END IF;
  SELECT a.lat, a.lon INTO o_lat, o_lon FROM airports a WHERE a.icao = f.origin_icao;
  IF o_lat IS NOT NULL AND o_lon IS NOT NULL THEN
    nm := airport_distance_nm((p->>'lat')::double precision, (p->>'lon')::double precision, o_lat, o_lon);
    IF nm > r THEN
      RAISE EXCEPTION 'Flight not started: the aircraft is % NM from %. Park at % with the engines off, then reconnect ACARS.',
        round(nm), f.origin_icao, f.origin_icao USING ERRCODE = 'P0423';
    END IF;
  END IF;
  IF upper(coalesce(p->>'phase', '')) <> 'PREFLIGHT' OR coalesce((p->>'ground_speed_kt')::numeric, 0) > 5 THEN
    RAISE EXCEPTION 'Flight not started: the aircraft must be parked at % with the engines off. Stop there, then reconnect ACARS.',
      f.origin_icao USING ERRCODE = 'P0423';
  END IF;
  RETURN jsonb_build_object('start_gate', jsonb_build_object('at', now(), 'distance_nm', round(nm, 2)));
END $function$;

-- 2) Do oderwania od ziemi samolot ma być przy DEP -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acars_liftoff_gate(f public.flights, p jsonb, p_cruise numeric) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $function$
DECLARE o_lat double precision; o_lon double precision; nm numeric; r numeric := economy_number_or('acars_liftoff_radius_nm', 8);
BEGIN
  IF NOT coalesce(f.telemetry ? 'start_gate', false) OR economy_number_or('acars_start_gate_enabled', 1) = 0 THEN RETURN; END IF;
  SELECT a.lat, a.lon INTO o_lat, o_lon FROM airports a WHERE a.icao = f.origin_icao;
  IF o_lat IS NULL OR o_lon IS NULL THEN RETURN; END IF;
  IF upper(coalesce(p->>'phase', '')) NOT IN ('PREFLIGHT', 'TAXI', 'TAXI_OUT', 'TAKEOFF') THEN
    r := r + greatest(0, extract(epoch FROM now() - coalesce((f.telemetry->'live'->>'received_at')::timestamptz, f.departed_at, now())))
             / 3600.0 * coalesce(p_cruise, 500) * 1.3;
  END IF;
  nm := airport_distance_nm((p->>'lat')::double precision, (p->>'lon')::double precision, o_lat, o_lon);
  IF nm > r THEN
    RAISE EXCEPTION 'Aircraft moved before take-off: it is % NM from %. Go back to % and depart from there, or cancel the flight.',
      round(nm), f.origin_icao, f.origin_icao USING ERRCODE = 'P0423';
  END IF;
END $function$;

-- 3) Współrzędne DEP dla klienta ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acars_start_json(p_origin text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $function$
  SELECT CASE WHEN economy_number_or('acars_start_gate_enabled', 1) = 0 THEN jsonb_build_object('start_gate_enabled', false)
    ELSE coalesce((SELECT jsonb_build_object('start_gate_enabled', true, 'origin_lat', a.lat, 'origin_lon', a.lon,
                                             'start_radius_nm', economy_number_or('acars_start_radius_nm', 3))
                   FROM airports a WHERE a.icao = p_origin), '{}'::jsonb) END
$function$;

REVOKE ALL ON FUNCTION public.acars_start_gate(public.flights, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.acars_liftoff_gate(public.flights, jsonb, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.acars_start_json(text) FROM PUBLIC, anon, authenticated;

-- 4) Łatki na żywych definicjach: znacznik → pomiń; kotwica musi wystąpić dokładnie raz ------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr114_patch(fn text, marker text, anchor text, repl text) RETURNS void
LANGUAGE plpgsql AS $p$
DECLARE src text; found int;
BEGIN
  IF to_regprocedure('public.' || fn) IS NULL THEN RAISE EXCEPTION 'CR114: missing function %', fn; END IF;
  src := replace(pg_get_functiondef(('public.' || fn)::regprocedure), E'\r\n', E'\n');
  IF position('/*CR114:' || marker || '*/' IN src) > 0 THEN RETURN; END IF;
  found := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF found <> 1 THEN RAISE EXCEPTION 'CR114: % - anchor "%" found % times, expected 1', fn, marker, found; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;

DO $patch$
BEGIN
  PERFORM pg_temp.cr114_patch('acars_position(text,jsonb)', 'start',
    $a$UPDATE flights SET execution_source='ACARS_AGENT',status='EN_ROUTE',departed_at=coalesce(departed_at,now()) WHERE id=f.id;$a$,
    $r$/*CR114:start*/ UPDATE flights SET execution_source='ACARS_AGENT',status='EN_ROUTE',departed_at=coalesce(departed_at,now()),
      telemetry=coalesce(telemetry,'{}'::jsonb)||acars_start_gate(f,p) WHERE id=f.id;$r$);
  PERFORM pg_temp.cr114_patch('acars_position(text,jsonb)', 'liftoff',
    $a$segment_limit := least(740, greatest(220, cruise*1.60));$a$,
    $r$segment_limit := least(740, greatest(220, cruise*1.60));
  /*CR114:liftoff*/ IF NOT gps_started THEN PERFORM acars_liftoff_gate(f, p, cruise); END IF;$r$);
  PERFORM pg_temp.cr114_patch('acars_connect(text)', 'origin', 'acars_flight_json(f)||',
    '/*CR114:origin*/ acars_flight_json(f)||acars_start_json(f.origin_icao)||');
END $patch$;

COMMIT;

-- Kontrola: oczekiwane trzy razy true
SELECT position('/*CR114:start*/'   IN pg_get_functiondef('public.acars_position(text,jsonb)'::regprocedure)) > 0 AS start_gate,
       position('/*CR114:liftoff*/' IN pg_get_functiondef('public.acars_position(text,jsonb)'::regprocedure)) > 0 AS liftoff_gate,
       position('/*CR114:origin*/'  IN pg_get_functiondef('public.acars_connect(text)'::regprocedure)) > 0        AS origin_in_connect;
