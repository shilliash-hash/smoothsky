-- 0188_cr93_embraer_airframes.sql
-- CR-93: Embraer ERJ (E135/E140/E145/E45X, T5), E-Jet E1 (E170/E75L/E195, T5), Legacy 650 (E35L, T4).
-- RĘCZNA migracja (Supabase SQL Editor), powtarzalna: INSERT ... ON CONFLICT (id) DO NOTHING (ręczne zmiany admina zostają).
-- Wymaga: 0127 (CR-48 ceny), 0150 (CR-61 kolumny unpaved/is_freighter), 0164 (CR-72 kolumny źródła pasa).
-- Ceny: request gracza, poza E135 (5 900 -> 4 000); model netto/h na miejsce skalibrowany na PROD Q1 (raport CR-93), kaucja = 2 × tydzień, cena zakupu = 260 tyg. (T5) / 350 tyg. (T4) jak CR-48.
-- Spot rental i "upfront" NIE są kolumnami: liczą się same (spot_rental_multiplier × weekly; kaucja + 1 tydzień).
-- Masy: MTOW/MZFW z TCDS EASA (IM.A.032 / IM.A.001 / IM.A.071); empty_weight_kg = typowa masa operacyjna (szacunek);
-- fuel_burn_gph = typowe spalanie blokowe (szacunek, skala jak CRJ7 480 / E190 620). Zasięg fizyczny (aircraft_physical_range_nm,
-- rezerwa 45 min, Jet-A 0,80) ≥ range_nm dla każdego typu — sprawdzone w modelu.
-- NIE rusza: istniejących typów, zamrożonych wycen, rozliczonych lotów, misji, ledgera, funkcji, frontendu, ACARS.
-- ROLLBACK (tylko jeśli żaden gracz nie ma jeszcze tych typów): patrz koniec pliku.
BEGIN;

DO $guard$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='minimum_runway_source')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='is_freighter')
     OR to_regprocedure('public.aircraft_physical_range_nm(text)') IS NULL THEN
    RAISE EXCEPTION '0188 needs 0150 (CR-61) and 0164 (CR-72) first';
  END IF;
END $guard$;

INSERT INTO public.aircraft_types
  (id, tier, manufacturer, model, pax, cargo_kg, range_nm, cruise_kts, engine, security_deposit, weekly_rate, purchase_price,
   mtow_kg, empty_weight_kg, fuel_burn_gph, fuel_capacity_gal, fuel_type, minimum_runway_ft, unpaved_capable, is_freighter, active,
   minimum_runway_source, minimum_runway_is_estimate)
VALUES
  -- ERJ family (T5) -------------------------------------------------------------------------------------------------------------
  ('E135', 5, 'Embraer', 'ERJ-135LR',  37, 1000, 1700, 450, 'Twin turbofan (AE3007A1/3)',
    8000,  4000,  1040000, 19990, 11500, 330, 1712, 'Jet-A', 4400, false, false, true, 'CR-93 szacunek (APDB E135 do weryfikacji)', true),
  ('E140', 5, 'Embraer', 'ERJ-140LR',  44, 1200, 1650, 450, 'Twin turbofan (AE3007A1/3)',
   14000,  7000,  1820000, 21100, 11800, 345, 1712, 'Jet-A', 4500, false, false, true, 'CR-93 szacunek (APDB E135 do weryfikacji)', true),
  ('E145', 5, 'Embraer', 'ERJ-145LR',  50, 1200, 1550, 450, 'Twin turbofan (AE3007A1)',
   16000,  8000,  2080000, 22000, 12100, 365, 1712, 'Jet-A', 4600, false, false, true, 'CR-93 szacunek (APDB E145 do weryfikacji)', true),
  ('E45X', 5, 'Embraer', 'ERJ-145XR',  50, 1200, 2000, 460, 'Twin turbofan (AE3007A1E)',
   17000,  8500,  2210000, 24100, 12600, 380, 1950, 'Jet-A', 4700, false, false, true, 'CR-93 szacunek (APDB E45X do weryfikacji)', true),
  -- E-Jet E1 (T5) ---------------------------------------------------------------------------------------------------------------
  ('E170', 5, 'Embraer', 'E170',        76, 2900, 2100, 440, 'Twin turbofan (CF34-8E5)',
   26600, 13300,  3460000, 37200, 21140, 480, 3071, 'Jet-A', 4100, false, false, true, 'CR-93 szacunek (APDB E170 do weryfikacji)', true),
  ('E75L', 5, 'Embraer', 'E175',        78, 3400, 2200, 440, 'Twin turbofan (CF34-8E5)',
   29000, 14500,  3770000, 38790, 21890, 520, 3071, 'Jet-A', 4200, false, false, true, 'CR-93 szacunek (APDB E75L do weryfikacji)', true),
  ('E195', 5, 'Embraer', 'E195',       118, 5300, 2300, 447, 'Twin turbofan (CF34-10E)',
   50000, 25000,  6500000, 50790, 28970, 660, 4284, 'Jet-A', 4400, false, false, true, 'CR-93 szacunek (APDB E195 do weryfikacji)', true),
  -- Legacy 650 (T4) -------------------------------------------------------------------------------------------------------------
  ('E35L', 4, 'Embraer', 'Legacy 650',  13,  700, 3800, 450, 'Twin turbofan (AE3007A2)',
    9200,  4600,  1610000, 24300, 15500, 313, 3086, 'Jet-A', 4600, false, false, true, 'CR-93 szacunek (APDB E35L do weryfikacji)', true)
ON CONFLICT (id) DO NOTHING;

-- Kontrola: zasięg fizyczny (zero payloadu, rezerwa) musi pokryć range_nm, inaczej Dispatch pokaże krótszy zasięg niż karta.
DO $check$ DECLARE r record; BEGIN
  FOR r IN SELECT id, range_nm, public.aircraft_physical_range_nm(id) AS phys FROM public.aircraft_types
            WHERE id IN ('E135','E140','E145','E45X','E170','E75L','E195','E35L') LOOP
    IF r.phys < r.range_nm THEN RAISE WARNING 'CR93: % physical range % NM < card % NM', r.id, round(r.phys::numeric), r.range_nm; END IF;
  END LOOP;
END $check$;

COMMIT;

-- Weryfikacja (uruchom po COMMIT):
-- SELECT id, tier, pax, cargo_kg, range_nm, round(public.aircraft_physical_range_nm(id)::numeric) phys_nm,
--        weekly_rate, security_deposit, purchase_price, minimum_runway_ft
--   FROM public.aircraft_types WHERE id IN ('E135','E140','E145','E45X','E170','E75L','E195','E35L') ORDER BY tier, pax;
--
-- ROLLBACK (tylko gdy 0 wierszy w fleet_aircraft / spot rental / używanym rynku dla tych typów):
-- SELECT aircraft_type_id, count(*) FROM public.fleet_aircraft
--  WHERE aircraft_type_id IN ('E135','E140','E145','E45X','E170','E75L','E195','E35L') GROUP BY 1;
-- DELETE FROM public.aircraft_types WHERE id IN ('E135','E140','E145','E45X','E170','E75L','E195','E35L');
-- Gdy są już samoloty graczy: zamiast DELETE ustaw active = false (znika z rynku, floty zostają).
