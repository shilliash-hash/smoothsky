-- CR-69b — Dostrojenie T lotnisk z danych o ruchu pasażerskim (tylko podniesienia)
-- Ręczna, powtarzalna migracja. Uruchom CAŁY plik naraz w Supabase SQL Editor (jedna transakcja).
-- Wymaga: 0160 (airports.size_locked, airport_size_log) i 0155 (airport_dev_state, airport_dev_targets).
--
-- Decyzja (Maciek, 2026-12-15, opcja A): T rośnie tam, gdzie opublikowany roczny ruch pasażerski jest wyższy niż obecne T;
-- nikt nie spada. Progi (parametry gry): T7 ≥ 20 mln pax/rok, T6 ≥ 5 mln, T5 ≥ 1 mln, T4 ≥ 100 tys.
-- Źródła (pliki w audits/airport-pools-2026-12-14/zrodla/):
--   USA: FAA CY2024 Commercial Service Enplanements × 2 (FAA liczy tylko wsiadających → szacunek ruchu w obie strony).
--   UE/EFTA/TR: Eurostat avia_paoa 2024, passengers carried (TOTAL/TOTAL).
-- Każdy wiersz: size = nowe T, size_locked = true (import OurAirports go nie cofnie), traffic_note = jedna linijka do Details,
-- wpis w airport_size_log. Warunek `size = stare T AND NOT size_locked` pomija lotniska poprawione wcześniej ręcznie.
-- CR-65: cel paska zmienionych lotnisk liczony od nowych pul, postęp 0 (decyzja D3). Zamrożone wyceny, rozliczone loty
-- i przyjęte misje nie są ruszane.

DO $cr69b$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='airports' AND column_name='size_locked')
     OR to_regclass('public.airport_size_log') IS NULL THEN RAISE EXCEPTION '0165 needs 0160 (CR-69 T-tool)'; END IF;
  IF to_regprocedure('public.airport_dev_targets(text,integer)') IS NULL THEN RAISE EXCEPTION '0165 needs 0155'; END IF;
END $cr69b$;

ALTER TABLE public.airports ADD COLUMN IF NOT EXISTS traffic_note text;

CREATE TEMP TABLE cr69b_fix(icao text PRIMARY KEY, old_size int, new_size int, note text) ON COMMIT DROP;
INSERT INTO cr69b_fix VALUES
  ('KCLT', 6, 7, '~57 M pax/yr · FAA 2024'),
  ('LEBL', 6, 7, '~55 M pax/yr · Eurostat 2024'),
  ('KPHX', 6, 7, '~51 M pax/yr · FAA 2024'),
  ('KSEA', 6, 7, '~51 M pax/yr · FAA 2024'),
  ('KSFO', 6, 7, '~50 M pax/yr · FAA 2024'),
  ('KEWR', 6, 7, '~49 M pax/yr · FAA 2024'),
  ('KBOS', 6, 7, '~42 M pax/yr · FAA 2024'),
  ('LTAI', 6, 7, '~38 M pax/yr · Eurostat 2024'),
  ('KMSP', 6, 7, '~36 M pax/yr · FAA 2024'),
  ('EIDW', 6, 7, '~35 M pax/yr · Eurostat 2024'),
  ('KFLL', 6, 7, '~34 M pax/yr · FAA 2024'),
  ('KLGA', 6, 7, '~33 M pax/yr · FAA 2024'),
  ('LEPA', 6, 7, '~33 M pax/yr · Eurostat 2024'),
  ('LFPO', 6, 7, '~33 M pax/yr · Eurostat 2024'),
  ('LOWW', 6, 7, '~32 M pax/yr · Eurostat 2024'),
  ('EKCH', 6, 7, '~30 M pax/yr · Eurostat 2024'),
  ('KBWI', 6, 7, '~26 M pax/yr · FAA 2024'),
  ('ENGM', 6, 7, '~26 M pax/yr · Eurostat 2024'),
  ('KIAD', 6, 7, '~26 M pax/yr · FAA 2024'),
  ('KSAN', 6, 7, '~26 M pax/yr · FAA 2024'),
  ('KDCA', 6, 7, '~26 M pax/yr · FAA 2024'),
  ('LEMG', 6, 7, '~25 M pax/yr · Eurostat 2024'),
  ('EBBR', 6, 7, '~24 M pax/yr · Eurostat 2024'),
  ('ESSA', 6, 7, '~23 M pax/yr · Eurostat 2024'),
  ('KMDW', 6, 7, '~21 M pax/yr · FAA 2024'),
  ('EDDL', 6, 7, '~20 M pax/yr · Eurostat 2024'),
  ('LMML', 3, 6, '~9 M pax/yr · Eurostat 2024'),
  ('BIKF', 3, 6, '~8.3 M pax/yr · Eurostat 2024'),
  ('LBSF', 3, 6, '~7.9 M pax/yr · Eurostat 2024'),
  ('LTAF', 2, 5, '~3.1 M pax/yr · Eurostat 2024'),
  ('KHPN', 4, 5, '~2.4 M pax/yr · FAA 2024'),
  ('EDLV', 3, 5, '~2 M pax/yr · Eurostat 2024'),
  ('KPGD', 4, 5, '~1.9 M pax/yr · FAA 2024'),
  ('ENBO', 4, 5, '~1.8 M pax/yr · Eurostat 2024'),
  ('LYPG', 3, 5, '~1.8 M pax/yr · Eurostat 2024'),
  ('LFKJ', 4, 5, '~1.6 M pax/yr · Eurostat 2024'),
  ('LGMK', 4, 5, '~1.6 M pax/yr · Eurostat 2024'),
  ('KLEX', 4, 5, '~1.6 M pax/yr · FAA 2024'),
  ('GCLA', 4, 5, '~1.5 M pax/yr · Eurostat 2024'),
  ('KEYW', 4, 5, '~1.5 M pax/yr · FAA 2024'),
  ('KSBA', 4, 5, '~1.4 M pax/yr · FAA 2024'),
  ('KISP', 4, 5, '~1.4 M pax/yr · FAA 2024'),
  ('LRTR', 3, 5, '~1.3 M pax/yr · Eurostat 2024'),
  ('KMFE', 4, 5, '~1.3 M pax/yr · FAA 2024'),
  ('LECO', 4, 5, '~1.2 M pax/yr · Eurostat 2024'),
  ('KRDM', 4, 5, '~1.2 M pax/yr · FAA 2024'),
  ('KHVN', 4, 5, '~1.2 M pax/yr · FAA 2024'),
  ('KCHA', 4, 5, '~1.1 M pax/yr · FAA 2024'),
  ('LEXJ', 4, 5, '~1.1 M pax/yr · Eurostat 2024'),
  ('LEVX', 4, 5, '~1.1 M pax/yr · Eurostat 2024'),
  ('KJAC', 4, 5, '~1 M pax/yr · FAA 2024'),
  ('ESSB', 4, 5, '~1 M pax/yr · Eurostat 2024'),
  ('ESPA', 3, 4, '~980 k pax/yr · Eurostat 2024'),
  ('LOWG', 3, 4, '~822 k pax/yr · Eurostat 2024'),
  ('LEZG', 3, 4, '~690 k pax/yr · Eurostat 2024'),
  ('LRBC', 3, 4, '~560 k pax/yr · Eurostat 2024'),
  ('GEML', 3, 4, '~505 k pax/yr · Eurostat 2024'),
  ('LGPA', 3, 4, '~367 k pax/yr · Eurostat 2024'),
  ('GCHI', 3, 4, '~321 k pax/yr · Eurostat 2024'),
  ('ESNZ', 3, 4, '~240 k pax/yr · Eurostat 2024'),
  ('TFFG', 3, 4, '~209 k pax/yr · Eurostat 2024'),
  ('ESTA', 3, 4, '~202 k pax/yr · Eurostat 2024'),
  ('LGNX', 2, 4, '~196 k pax/yr · Eurostat 2024'),
  ('LOWL', 3, 4, '~180 k pax/yr · Eurostat 2024'),
  ('PHMK', 3, 4, '~168 k pax/yr · FAA 2024'),
  ('KMVY', 2, 4, '~167 k pax/yr · FAA 2024'),
  ('LGLM', 3, 4, '~155 k pax/yr · Eurostat 2024'),
  ('LGML', 2, 4, '~117 k pax/yr · Eurostat 2024');

CREATE TEMP TABLE cr69b_done ON COMMIT DROP AS
WITH done AS (
  UPDATE public.airports a SET size = f.new_size, size_locked = true, traffic_note = f.note
    FROM cr69b_fix f WHERE a.icao = f.icao AND a.size = f.old_size AND NOT a.size_locked
  RETURNING a.icao, f.old_size, f.new_size)
SELECT * FROM done;

INSERT INTO public.airport_size_log (icao, from_size, to_size, reason, created_by)
  SELECT icao, old_size, new_size, 'CR-69b: annual passenger traffic (FAA / Eurostat 2024)', NULL FROM cr69b_done;

DO $cr69b2$ DECLARE r record; t record;
BEGIN
  FOR r IN SELECT s.icao, s.level FROM public.airport_dev_state s JOIN cr69b_done d ON d.icao = s.icao FOR UPDATE OF s LOOP
    SELECT * INTO t FROM public.airport_dev_targets(r.icao, r.level);
    UPDATE public.airport_dev_state SET target_pax = t.pax, target_cargo_kg = t.cargo_kg, progress = 0, updated_at = now() WHERE icao = r.icao;
  END LOOP;
END $cr69b2$;

SELECT (SELECT count(*) FROM cr69b_done) AS updated, (SELECT count(*) FROM cr69b_fix) AS expected;

-- Post-check (tylko odczyt):
--   SELECT size, count(*) FROM public.airports WHERE traffic_note IS NOT NULL GROUP BY 1 ORDER BY 1;   -- 26× T7, 3× T6, 23× T5, 16× T4
