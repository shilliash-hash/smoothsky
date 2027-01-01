-- 0198_cr103_do228_praetor600.sql
-- CR-103: Dornier 228-212 (T3, pasażerski i frachtowy) oraz Embraer Praetor 600 (T4).
-- RĘCZNA migracja (Supabase SQL Editor), powtarzalna: INSERT ... ON CONFLICT (id) DO NOTHING. Niezależna od 0197 (kolejność dowolna).
-- Wymaga: 0127 (CR-48), 0150 (CR-61), 0164 (CR-72). Kaucja = 2 × tydzień. Cena / tydzień: T3 235, T4 350 (jak CR-48).
-- D228F celowo 1 900 kg i 775 NM, czyli dokładnie tyle co DHC6F (a pas ma dłuższy): nie przesuwa żadnych ładunków do T3
--   (mission_class_for CR-71, relay_lift_tier CR-94), więc w odróżnieniu od C408F może wejść od razu jako aktywny.
-- Źródła: MTOW, pas i zasięg z EUROCONTROL APDB (D228) i danych GlobalAir / Aviation Week (Praetor 600);
--   spalanie, ładownia i masa pusta wersji cargo = szacunki w skali istniejącego katalogu.
-- NIE rusza: istniejących typów, zamrożonych wycen, rozliczonych lotów, misji, ledgera, funkcji, frontendu, ACARS.
BEGIN;

DO $guard$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='minimum_runway_source')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='is_freighter')
     OR to_regprocedure('public.aircraft_physical_range_nm(text)') IS NULL THEN
    RAISE EXCEPTION '0198 needs 0150 (CR-61) and 0164 (CR-72) first';
  END IF;
END $guard$;

INSERT INTO public.aircraft_types
  (id, tier, manufacturer, model, pax, cargo_kg, range_nm, cruise_kts, engine, security_deposit, weekly_rate, purchase_price,
   mtow_kg, empty_weight_kg, fuel_burn_gph, fuel_capacity_gal, fuel_type, minimum_runway_ft, unpaved_capable, is_freighter, active,
   minimum_runway_source, minimum_runway_is_estimate)
VALUES
  ('D228', 3, 'Dornier', '228-212', 19, 600, 775, 215, 'Twin turboprop', 8400, 4200, 987000, 6400, 3900, 100, 622, 'Jet-A', 2200, true, false, true, 'CR-103 EUROCONTROL APDB D228: 450 m x 1,5', true),
  ('D228F', 3, 'Dornier', '228-212 Freighter', 0, 1900, 775, 215, 'Twin turboprop', 9000, 4500, 1057500, 6400, 3700, 100, 622, 'Jet-A', 2200, true, true, true, 'CR-103 EUROCONTROL APDB D228: 450 m x 1,5', true),
  ('E550', 4, 'Embraer', 'Praetor 600', 12, 600, 4000, 466, 'Twin turbofan', 9000, 4500, 1575000, 19440, 11040, 255, 2408, 'Jet-A', 3000, false, false, true, 'CR-103 szacunek (producent: 2165 ft przy lekkim ladowaniu)', true)
ON CONFLICT (id) DO NOTHING;

-- Kontrola: zasięg fizyczny (zero payloadu, rezerwa) musi pokryć range_nm.
DO $check$ DECLARE r record; BEGIN
  FOR r IN SELECT id, range_nm, public.aircraft_physical_range_nm(id) AS phys FROM public.aircraft_types WHERE id IN ('D228','D228F','E550') LOOP
    IF r.phys < r.range_nm THEN RAISE WARNING 'CR103: % physical range % NM < card % NM', r.id, round(r.phys::numeric), r.range_nm; END IF;
  END LOOP;
END $check$;

COMMIT;

-- Weryfikacja:
-- SELECT id, tier, model, pax, cargo_kg, range_nm, round(public.aircraft_physical_range_nm(id)::numeric) phys_nm, weekly_rate, purchase_price, active
--   FROM public.aircraft_types WHERE id IN ('D228','D228F','E550') ORDER BY tier, pax;
-- ROLLBACK (gdy nikt ich jeszcze nie ma): DELETE FROM public.aircraft_types WHERE id IN ('D228','D228F','E550');
-- Gdy są już we flotach: UPDATE ... SET active = false (znika z rynku, floty zostają).
