-- 0218_cr127_bae146_avro_rj.sql
-- CR-127: reszta rodziny BAe 146 / Avro RJ (T5) obok istniejących B462 (146-200) i RJ85.
--   Pasażerskie: B461 (146-100), B463 (146-300), RJ70, RJ1H (RJ100). Frachtowe: B462F (146-200QT), B463F (146-300QT), RJ1HF (RJ100QT).
-- RĘCZNA migracja (Supabase SQL Editor), powtarzalna: INSERT ... ON CONFLICT (id) DO NOTHING (ręczne zmiany admina zostają).
-- Wymaga: 0127 (CR-48), 0150 (CR-61), 0164 (CR-72). Kaucja = 2 × tydzień, cena = 260 × tydzień (T5, jak CR-48).
-- Źródła: MTOW B463/RJ70/RJ1H i zbiorniki 11 728 l = 3 098 gal z EASA TCDS; MTOW B461 (38 100, wersja zwiększona) i masy puste
--   wersji pasażerskich z all-aero.com / Wikipedii; pas z EUROCONTROL APDB (1200 m), a dla 31 m kadłuba dystans RJ100 1270 m.
--   Ładowność QT: 146-200QT 11,8 t (all-aero.com), 146-300QT 12 t (Air Cargo News, Jota). RJ100QT nigdy nie wszedł do służby: 12,5 t to szacunek.
--   PAX, belly, zasięg karty, spalanie i masy puste QT = szacunek w skali B462 / RJ85 z katalogu.
-- Ładunki: T5 ma już B732C (12 500 kg + premia kabiny, 1 800 NM), więc QT nie przesuwają ładunków do niższego tieru
--   (mission_class_for CR-71, relay_lift_tier CR-94) i mogą wejść od razu aktywne.
-- NIE rusza: istniejących typów (także B462 i RJ85), zamrożonych wycen, rozliczonych lotów, misji, ledgera, funkcji, ACARS.
BEGIN;

DO $guard$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='minimum_runway_source')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='aircraft_types' AND column_name='is_freighter')
     OR to_regprocedure('public.aircraft_physical_range_nm(text)') IS NULL THEN
    RAISE EXCEPTION '0218 needs 0150 (CR-61) and 0164 (CR-72) first';
  END IF;
END $guard$;

INSERT INTO public.aircraft_types
  (id, tier, manufacturer, model, pax, cargo_kg, range_nm, cruise_kts, engine, security_deposit, weekly_rate, purchase_price,
   mtow_kg, empty_weight_kg, fuel_burn_gph, fuel_capacity_gal, fuel_type, minimum_runway_ft, unpaved_capable, is_freighter, active,
   minimum_runway_source, minimum_runway_is_estimate)
VALUES
  ('B461', 5, 'British Aerospace', 'BAe 146-100', 77, 2400, 1700, 430, 'Quad turbofan',
   22000, 11000, 2860000, 38100, 23290, 650, 3098, 'Jet-A', 3900, false, false, true, 'CR-127 EUROCONTROL APDB landing distance 1200 m', false),
  ('B463', 5, 'British Aerospace', 'BAe 146-300', 100, 3600, 1550, 430, 'Quad turbofan',
   33400, 16700, 4342000, 43091, 24880, 710, 3098, 'Jet-A', 4100, false, false, true, 'CR-127 dystans RJ100 1270 m (ten sam kadlub)', true),
  ('RJ70', 5, 'Avro', 'RJ70', 82, 2600, 1900, 435, 'Quad turbofan',
   27600, 13800, 3588000, 38101, 23820, 600, 3098, 'Jet-A', 3900, false, false, true, 'CR-127 EUROCONTROL APDB landing distance 1200 m', false),
  ('RJ1H', 5, 'Avro', 'RJ100', 105, 3800, 1650, 435, 'Quad turbofan',
   40000, 20000, 5200000, 44225, 25640, 670, 3098, 'Jet-A', 4100, false, false, true, 'CR-127 dystans RJ100 1270 m', true),
  ('B462F', 5, 'British Aerospace', 'BAe 146-200QT', 0, 11800, 1200, 430, 'Quad turbofan',
   60000, 30000, 7800000, 42184, 23000, 680, 3098, 'Jet-A', 4000, false, true, true, 'CR-127 jak B462', true),
  ('B463F', 5, 'British Aerospace', 'BAe 146-300QT', 0, 12000, 1050, 430, 'Quad turbofan',
   61000, 30500, 7930000, 43091, 23900, 710, 3098, 'Jet-A', 4100, false, true, true, 'CR-127 jak B463', true),
  ('RJ1HF', 5, 'Avro', 'RJ100QT', 0, 12500, 1200, 435, 'Quad turbofan',
   67000, 33500, 8710000, 44225, 24500, 670, 3098, 'Jet-A', 4100, false, true, true, 'CR-127 jak RJ1H', true)
ON CONFLICT (id) DO NOTHING;

-- Kontrola: zasięg fizyczny (zero payloadu, rezerwa) musi pokryć range_nm.
DO $check$ DECLARE r record; BEGIN
  FOR r IN SELECT id, range_nm, public.aircraft_physical_range_nm(id) AS phys FROM public.aircraft_types
            WHERE id IN ('B461','B463','RJ70','RJ1H','B462F','B463F','RJ1HF') LOOP
    IF r.phys < r.range_nm THEN RAISE WARNING 'CR127: % physical range % NM < card % NM', r.id, round(r.phys::numeric), r.range_nm; END IF;
  END LOOP;
END $check$;

COMMIT;

-- Weryfikacja (oczekiwane 9 wierszy: 7 nowych + B462 i RJ85 bez zmian):
SELECT id, tier, model, pax, cargo_kg, range_nm, round(public.aircraft_physical_range_nm(id)::numeric) AS phys_nm,
       weekly_rate, security_deposit, purchase_price, minimum_runway_ft, active
  FROM public.aircraft_types WHERE id LIKE 'B46%' OR id LIKE 'RJ%' ORDER BY is_freighter, id;

-- ROLLBACK (gdy nikt ich jeszcze nie ma): DELETE FROM public.aircraft_types WHERE id IN ('B461','B463','RJ70','RJ1H','B462F','B463F','RJ1HF');
-- Gdy są już we flotach: UPDATE ... SET active = false (znikają z rynku, floty zostają).
