-- 0207 · CR-110: wybór paliwa w Relay Freight / Airport Special Ops i w wysyłce z magazynu
-- Ręczna, powtarzalna migracja (Supabase SQL Editor → PROD). Jedna transakcja: błąd = nic się nie zmienia.
-- Wymaga: 0057/0076 (zbiorniki, set_target_fuel, flight_tank_plan), 0117 (Relay), 0127 (CR-48), 0203 (magazyn).
--
-- 1) coop_sector_preview: wycena liczy masę z paliwem, które JUŻ jest w bakach (dotąd zawsze z minimum), z warunkami własności
--    (rabat retrofitu jak przy dispatchu), i zwraca tank / fuel_market / weight_budget dla panelu paliwa.
-- 2) dispatch_coop_sector: to samo zamyka lukę MTOW (pełne baki + ładunek ponad MTOW przechodziły). Sygnatura bez zmian.
-- 3) dispatch_coop_sector_fueled: nowa nakładka z wybranym paliwem (NULL = jak dotąd: minimum albo stan baków).
-- 4) warehouse_load_quote: dodatkowo zwraca tank / fuel_market / weight_budget. Paliwo przyjmowała już wcześniej.
-- Special Missions nie potrzebują SQL: flight_quote_loaded / dispatch_flight_loaded już przyjmują p_target_fuel_gal.
-- Nie rusza: zamrożonych wycen, lotów w drodze, rozliczeń, reguł wypłat, puli paliwa, uprawnień istniejących funkcji.
-- Ponowne uruchomienie 0117 albo 0203 cofa punkty 1–2 albo 4 → potem uruchom 0207 jeszcze raz.
--
-- ROLLBACK (najpierw frontend): DROP FUNCTION public.dispatch_coop_sector_fueled(uuid,uuid,text,text,numeric);
--   coop_sector_preview: definicja z 0117; dispatch_coop_sector: usuń fragment /*CR110:tank*/; warehouse_load_quote: usuń fragment /*CR110:fuel*/.
BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.cr110_patch(fn text, marker text, anchor text, repl text) RETURNS void LANGUAGE plpgsql AS $p$
DECLARE src text; n int;
BEGIN
  IF to_regprocedure('public.' || fn) IS NULL THEN RAISE EXCEPTION 'CR110: missing function %', fn; END IF;
  src := replace(pg_get_functiondef(('public.' || fn)::regprocedure), chr(13) || chr(10), chr(10));
  IF position('/*CR110:' || marker || '*/' IN src) > 0 THEN RETURN; END IF;
  n := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF n <> 1 THEN RAISE EXCEPTION 'CR110: % — anchor % found % times (expected 1)', fn, marker, n; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;

DO $$ BEGIN
  IF to_regprocedure('public.set_target_fuel(uuid,numeric)') IS NULL OR to_regprocedure('public.flight_tank_plan(jsonb,numeric,boolean)') IS NULL
     OR to_regprocedure('public.cr48_ownership_terms(uuid,jsonb)') IS NULL THEN RAISE EXCEPTION '0207 needs 0057, 0076 and 0127 first'; END IF;
END $$;

-- 1) Podgląd sektora Relay
SELECT pg_temp.cr110_patch('coop_sector_preview(uuid,uuid,text)', 'quote',
  $a$q := public.flight_quote_cargo(p_aircraft, upper(trim(p_destination)));$a$,
  $r$PERFORM public.set_target_fuel(p_aircraft, NULL); /*CR110:quote*/
  q := public.cr48_ownership_terms(p_aircraft, public.flight_quote_cargo(p_aircraft, upper(trim(p_destination))));
  PERFORM set_config('smoothsky.target_fuel', '', true);
  SELECT public.flight_tank_plan(q, fa.current_fuel_gal, fa.ownership <> 'RENTAL') INTO q FROM fleet_aircraft fa WHERE fa.id = p_aircraft;$r$);
SELECT pg_temp.cr110_patch('coop_sector_preview(uuid,uuid,text)', 'fields',
  $a$'cargo_kg', q->'cargo_kg', 'coop', q->'coop'$a$,
  $r$'cargo_kg', q->'cargo_kg', 'coop', q->'coop', /*CR110:fields*/ 'tank', q->'tank', 'fuel_market', q->'fuel_market', 'weight_budget', q->'weight_budget'$r$);

-- 2) Dispatch sektora: paliwo w bakach liczy się do MTOW także bez wyboru gracza
SELECT pg_temp.cr110_patch('dispatch_coop_sector(uuid,uuid,text,text)', 'tank',
  $a$fid := public.dispatch_flight(p_aircraft, dest, p_flight_number);$a$,
  $r$IF coalesce(current_setting('smoothsky.target_fuel', true), '') = '' THEN PERFORM public.set_target_fuel(p_aircraft, NULL); END IF; /*CR110:tank*/
  fid := public.dispatch_flight(p_aircraft, dest, p_flight_number);
  PERFORM set_config('smoothsky.target_fuel', '', true);$r$);

-- 3) Dispatch sektora z wybranym paliwem. Właściciela, limit baków, MTOW, zapas paliwa lotniska i saldo sprawdzają te same funkcje co w /dispatch.
CREATE OR REPLACE FUNCTION public.dispatch_coop_sector_fueled(p_leg uuid, p_aircraft uuid, p_destination text,
  p_flight_number text DEFAULT NULL, p_target_fuel_gal numeric DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  PERFORM public.set_target_fuel(p_aircraft, p_target_fuel_gal);
  RETURN public.dispatch_coop_sector(p_leg, p_aircraft, p_destination, p_flight_number);
END $$;
REVOKE ALL ON FUNCTION public.dispatch_coop_sector_fueled(uuid, uuid, text, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_coop_sector_fueled(uuid, uuid, text, text, numeric) TO authenticated, service_role;

-- 4) Magazyn: dane dla panelu paliwa
SELECT pg_temp.cr110_patch('warehouse_load_quote(uuid,text,jsonb,integer,numeric,integer)', 'fuel',
  $a$'available_payload_kg', q->'weight_budget'->'available_payload_kg')$a$,
  $r$'available_payload_kg', q->'weight_budget'->'available_payload_kg', /*CR110:fuel*/ 'fuel_cost', q->'fuel_cost',
    'tank', public.flight_tank_plan(q, f.current_fuel_gal, f.ownership <> 'RENTAL')->'tank', 'fuel_market', q->'fuel_market', 'weight_budget', q->'weight_budget')$r$);
COMMIT;

-- KONTROLA (tylko odczyt): cztery wiersze, wszystkie "true"
SELECT 'preview' AS what, position('/*CR110:quote*/' IN d) > 0 AND position('/*CR110:fields*/' IN d) > 0 AS ok FROM pg_get_functiondef('public.coop_sector_preview(uuid,uuid,text)'::regprocedure) d
UNION ALL SELECT 'dispatch', position('/*CR110:tank*/' IN pg_get_functiondef('public.dispatch_coop_sector(uuid,uuid,text,text)'::regprocedure)) > 0
UNION ALL SELECT 'fueled', has_function_privilege('authenticated', 'public.dispatch_coop_sector_fueled(uuid,uuid,text,text,numeric)', 'EXECUTE')
                       AND NOT has_function_privilege('anon', 'public.dispatch_coop_sector_fueled(uuid,uuid,text,text,numeric)', 'EXECUTE')
UNION ALL SELECT 'warehouse', position('/*CR110:fuel*/' IN pg_get_functiondef('public.warehouse_load_quote(uuid,text,jsonb,integer,numeric,integer)'::regprocedure)) > 0;
