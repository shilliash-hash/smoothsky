-- 0197_cr102_popular_airframes.sql
-- CR-102: 15 popularnych samolotów z MSFS / X-Plane (T1–T7), luki w katalogu. PROPOZYCJA, uruchom dopiero po akceptacji listy.
-- RĘCZNA migracja (Supabase SQL Editor), powtarzalna: INSERT ... ON CONFLICT (id) DO NOTHING (ręczne zmiany admina zostają).
-- Wymaga: 0127 (CR-48), 0150 (CR-61), 0164 (CR-72). Kaucja = 2 × tydzień. Cena / tydzień: T3 freighter i 19 PAX ~235, T4 350, T5 260, T6 265, T7 300 (jak CR-48).
-- Masy MTOW: wartości katalogowe producenta; masa pusta, spalanie i zbiorniki = szacunki operacyjne w skali istniejącego katalogu.
-- C408F wchodzi z active = false: jako pierwszy frachtowiec T3 powyżej 1 900 kg przesuwa ładunki 1 901–2 700 kg z T5 do T3
--   (mission_class_for CR-71, relay_lift_tier CR-94, freelancerzy CR-97). Włączenie: UPDATE public.aircraft_types SET active = true WHERE id = 'C408F';
-- NIE rusza: istniejących typów, zamrożonych wycen, rozliczonych lotów, misji, ledgera, funkcji, frontendu, ACARS.
BEGIN;

DO $guard$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='minimum_runway_source')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='is_freighter')
     OR to_regprocedure('public.aircraft_physical_range_nm(text)') IS NULL THEN
    RAISE EXCEPTION '0197 needs 0150 (CR-61) and 0164 (CR-72) first';
  END IF;
END $guard$;

INSERT INTO public.aircraft_types
  (id, tier, manufacturer, model, pax, cargo_kg, range_nm, cruise_kts, engine, security_deposit, weekly_rate, purchase_price,
   mtow_kg, empty_weight_kg, fuel_burn_gph, fuel_capacity_gal, fuel_type, minimum_runway_ft, unpaved_capable, is_freighter, active,
   minimum_runway_source, minimum_runway_is_estimate)
VALUES
  ('DA40', 1, 'Diamond', 'DA40 NG', 3, 60, 850, 150, 'Single diesel', 1000, 500, 90000, 1310, 900, 6, 39, 'Jet-A', 1300, true, false, true, 'CR-102 szacunek ground roll x 1,5', true),
  ('C182', 1, 'Cessna', '182T Skylane', 3, 110, 770, 145, 'Single piston', 640, 320, 58000, 1406, 900, 13, 87, '100LL', 900, true, false, true, 'CR-102 szacunek ground roll x 1,5', true),
  ('DHC2', 2, 'De Havilland Canada', 'DHC-2 Beaver', 6, 350, 365, 110, 'Single radial piston', 700, 350, 122000, 2313, 1450, 23, 95, '100LL', 800, true, false, true, 'CR-102 szacunek ground roll x 1,5', true),
  ('BE9L', 3, 'Beechcraft', 'King Air C90GTx', 6, 300, 1000, 270, 'Twin turboprop', 900, 450, 158000, 4756, 3150, 85, 384, 'Jet-A', 1900, false, false, true, 'CR-102 EUROCONTROL APDB BE9L: 380 m x 1,5', true),
  ('C408', 3, 'Cessna', '408 SkyCourier', 19, 800, 900, 205, 'Twin turboprop', 7600, 3800, 890000, 8618, 5600, 125, 720, 'Jet-A', 2500, true, false, true, 'CR-102 szacunek', true),
  ('C408F', 3, 'Cessna', '408 SkyCourier Freighter', 0, 2700, 900, 205, 'Twin turboprop', 13000, 6500, 1530000, 8618, 5000, 125, 720, 'Jet-A', 2500, true, true, false, 'CR-102 szacunek', true),
  ('C25C', 4, 'Cessna', 'Citation CJ4', 8, 300, 2000, 440, 'Twin turbofan', 4600, 2300, 805000, 7761, 4700, 160, 870, 'Jet-A', 2900, false, false, true, 'CR-102 EUROCONTROL APDB landing distance 896 m', false),
  ('PC24', 4, 'Pilatus', 'PC-24', 8, 500, 2000, 435, 'Twin turbofan', 5400, 2700, 945000, 8300, 5320, 165, 888, 'Jet-A', 2400, true, false, true, 'CR-102 szacunek z danych producenta', true),
  ('SF34', 5, 'Saab', '340B', 34, 800, 900, 275, 'Twin turboprop', 7400, 3700, 960000, 13155, 8600, 125, 850, 'Jet-A', 3600, false, false, true, 'CR-102 EUROCONTROL APDB landing distance 1100 m', false),
  ('AT46', 5, 'ATR', '42-600', 48, 1200, 800, 275, 'Twin turboprop', 11200, 5600, 1460000, 18600, 11750, 165, 1486, 'Jet-A', 3300, false, false, true, 'CR-102 EUROCONTROL APDB AT45 (zastepnik): 1000 m', true),
  ('B752', 6, 'Boeing', '757-200', 200, 9000, 3900, 460, 'Twin turbofan', 140000, 70000, 18600000, 115680, 62100, 1050, 11276, 'Jet-A', 4500, false, false, true, 'CR-102 EUROCONTROL APDB landing distance 1400 m', false),
  ('B739', 6, 'Boeing', '737-900ER', 178, 8500, 2950, 460, 'Twin turbofan', 138000, 69000, 18300000, 85139, 44680, 800, 7837, 'Jet-A', 5500, false, false, true, 'CR-102 EUROCONTROL APDB landing distance 1700 m', false),
  ('B763', 7, 'Boeing', '767-300ER', 250, 20000, 5900, 460, 'Twin turbofan', 500000, 250000, 75000000, 186880, 90010, 1550, 24140, 'Jet-A', 5900, false, false, true, 'CR-102 EUROCONTROL APDB landing distance 1800 m', false),
  ('B78X', 7, 'Boeing', '787-10 Dreamliner', 330, 35000, 6300, 488, 'Twin turbofan', 810000, 405000, 121500000, 254011, 135500, 1500, 33384, 'Jet-A', 4900, false, false, true, 'CR-102 EUROCONTROL APDB landing distance 1520 m', false),
  ('A306F', 7, 'Airbus', 'A300-600F', 0, 48000, 2650, 460, 'Twin turbofan', 430000, 215000, 64500000, 170500, 79000, 1650, 18000, 'Jet-A', 5000, false, true, true, 'CR-102 EUROCONTROL APDB A306: 1532 m', true)
ON CONFLICT (id) DO NOTHING;

-- Kontrola: zasięg fizyczny (zero payloadu, rezerwa) musi pokryć range_nm.
DO $check$ DECLARE r record; BEGIN
  FOR r IN SELECT id, range_nm, public.aircraft_physical_range_nm(id) AS phys FROM public.aircraft_types WHERE id IN ('DA40','C182','DHC2','BE9L','C408','C408F','C25C','PC24','SF34','AT46','B752','B739','B763','B78X','A306F') LOOP
    IF r.phys < r.range_nm THEN RAISE WARNING 'CR102: % physical range % NM < card % NM', r.id, round(r.phys::numeric), r.range_nm; END IF;
  END LOOP;
END $check$;

COMMIT;

-- Weryfikacja:
-- SELECT id, tier, model, pax, cargo_kg, range_nm, round(public.aircraft_physical_range_nm(id)::numeric) phys_nm, weekly_rate, purchase_price, active
--   FROM public.aircraft_types WHERE id IN ('DA40','C182','DHC2','BE9L','C408','C408F','C25C','PC24','SF34','AT46','B752','B739','B763','B78X','A306F') ORDER BY tier, pax;
-- ROLLBACK (gdy nikt ich jeszcze nie ma): DELETE FROM public.aircraft_types WHERE id IN ('DA40','C182','DHC2','BE9L','C408','C408F','C25C','PC24','SF34','AT46','B752','B739','B763','B78X','A306F');
-- Gdy są już we flotach: UPDATE ... SET active = false (znika z rynku, floty zostają).
