-- 0223_cr137_lancair_legacy.sql
-- CR-137: Lancair Legacy RG550 (T1, 2 miejsca = pilot + 1 PAX), pod dodatek A2A Simulations Accu-Sim (MSFS 2024).
-- RĘCZNA migracja (Supabase SQL Editor), powtarzalna: INSERT ... ON CONFLICT (id) DO NOTHING (ręczne zmiany admina zostają).
-- Wymaga: 0127 (CR-48), 0150 (CR-61), 0164 (CR-72).
-- Źródła: broszura Lancair (MTOW 2200 lb, masa pusta 1500 lb, bagaż 90 lb, dobieg 900 ft), instrukcja A2A (64 gal użyteczne, IO-550-N),
--   planephd.com (przelot 220 kt, 14,2 gph). Pas: dobieg 900 ft x 1,5 = 1350, zaokrąglone do 1400 (reguła GA z CR-72).
--   range_nm 800 = zapas pod aircraft_physical_range_nm (ok. 840 NM); fabryczne 1000 NM jest przy spokojniejszym przelocie.
-- Cena: 1 PAX jak C152 / DV20 (150 / tydz.), ale szybszy niż cały T1; między nimi a Comanche (280 / 55 000). 45 000 / 240 = 188 tygodni,
--   czyli w paśmie droższych T1 (177-196). Kaucja = 2 x tydzień.
-- unpaved_capable = false: małe koła i chowane podwozie (jak AC11 i BE35).
-- NIE rusza: istniejących typów, zamrożonych wycen, rozliczonych lotów, misji, ledgera, funkcji, ACARS.
BEGIN;

DO $guard$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='minimum_runway_source')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='is_freighter')
     OR to_regprocedure('public.aircraft_physical_range_nm(text)') IS NULL THEN
    RAISE EXCEPTION '0223 needs 0150 (CR-61) and 0164 (CR-72) first';
  END IF;
END $guard$;

INSERT INTO public.aircraft_types
  (id, tier, manufacturer, model, pax, cargo_kg, range_nm, cruise_kts, engine, security_deposit, weekly_rate, purchase_price,
   mtow_kg, empty_weight_kg, fuel_burn_gph, fuel_capacity_gal, fuel_type, minimum_runway_ft, unpaved_capable, is_freighter, active,
   minimum_runway_source, minimum_runway_is_estimate)
VALUES
  ('LEG2', 1, 'Lancair', 'Legacy RG550', 1, 40, 800, 220, 'Single piston', 480, 240, 45000,
   998, 680, 14, 64, '100LL', 1400, false, false, true, 'CR-137 broszura Lancair: dobieg 900 ft x 1,5', true)
ON CONFLICT (id) DO NOTHING;

-- Kontrola: zasięg fizyczny (zero payloadu, rezerwa) musi pokryć range_nm.
DO $check$ DECLARE r record; BEGIN
  FOR r IN SELECT id, range_nm, public.aircraft_physical_range_nm(id) AS phys FROM public.aircraft_types WHERE id = 'LEG2' LOOP
    IF r.phys < r.range_nm THEN RAISE WARNING 'CR137: % physical range % NM < card % NM', r.id, round(r.phys::numeric), r.range_nm; END IF;
  END LOOP;
END $check$;

COMMIT;

-- Weryfikacja: cały T1, LEG2 obok reszty (tylko odczyt)
SELECT id, model, pax, cargo_kg, range_nm, round(public.aircraft_physical_range_nm(id)::numeric) AS phys_nm, cruise_kts, fuel_burn_gph,
       weekly_rate, security_deposit, purchase_price, minimum_runway_ft, unpaved_capable, active
  FROM public.aircraft_types WHERE tier = 1 ORDER BY purchase_price;

-- ROLLBACK (gdy nikt go jeszcze nie ma): DELETE FROM public.aircraft_types WHERE id = 'LEG2';
-- Gdy jest już we flocie: UPDATE public.aircraft_types SET active = false WHERE id = 'LEG2';  (znika z rynku, floty zostają)
