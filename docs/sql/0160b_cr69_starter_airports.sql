-- CR-69 krok A — naprawa size dla wierszy „starter” (błąd danych, nie logiki)
-- Ręczna, powtarzalna migracja. Źródło: OurAirports (public domain), ta sama krzywa co scripts/import-airports.py:
--   large_airport: pas >= 12000 ft → 7, inaczej 6; medium_airport: pas >= 8000 ft → 5, inaczej 4.
-- Zmienia TYLKO size (i przelicza cel paska CR-65 dla lotnisk, które już mają stan). Warunek `size = stary` i `data_source='starter'`
-- chroni przed nadpisaniem czegokolwiek, co ktoś w międzyczasie poprawił ręcznie (Airport T-tool). Pominięte celowo: TFFJ, VNLK
-- (pas < 2500 ft, OurAirports oznacza je jako medium_airport, krzywa dałaby T4 — zostają jak są).
-- Zamrożone wyceny, rozliczone loty i przyjęte misje nie są ruszane. Wymaga 0155 i 0160.

DO $cr69a$ BEGIN
  IF to_regprocedure('public.airport_dev_targets(text,integer)') IS NULL THEN RAISE EXCEPTION '0160b needs 0155'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='airports' AND column_name='size_locked') THEN RAISE EXCEPTION '0160b needs 0160'; END IF;
END $cr69a$;

WITH fix(icao, old_size, new_size) AS (VALUES
  ('CYHZ', 3, 6),
  ('CYOW', 3, 6),
  ('CYTZ', 2, 4),
  ('CYUL', 3, 6),
  ('CYVR', 3, 6),
  ('CYYC', 3, 7),
  ('CYYZ', 3, 6),
  ('DNMM', 3, 7),
  ('DTTA', 3, 6),
  ('FACT', 3, 6),
  ('FAOR', 3, 7),
  ('FIMP', 3, 6),
  ('FMEE', 3, 6),
  ('GCLP', 3, 6),
  ('GCTS', 3, 6),
  ('GMMN', 3, 7),
  ('GMMX', 3, 6),
  ('HAAB', 3, 7),
  ('HECA', 3, 7),
  ('HKJK', 3, 7),
  ('KASE', 3, 5),
  ('KATL', 3, 7),
  ('KBOS', 3, 6),
  ('KDCA', 3, 6),
  ('KDEN', 3, 7),
  ('KDFW', 3, 7),
  ('KDTW', 3, 7),
  ('KEWR', 3, 6),
  ('KEYW', 3, 4),
  ('KIAD', 3, 6),
  ('KIAH', 3, 7),
  ('KJFK', 3, 7),
  ('KLAS', 3, 7),
  ('KLAX', 3, 7),
  ('KLGA', 3, 6),
  ('KMCO', 3, 7),
  ('KMIA', 3, 7),
  ('KMSP', 3, 6),
  ('KORD', 3, 7),
  ('KOSH', 3, 5),
  ('KPDX', 3, 6),
  ('KPHL', 3, 7),
  ('KPHX', 3, 6),
  ('KSAN', 3, 6),
  ('KSEA', 3, 6),
  ('KSFO', 3, 6),
  ('KSLC', 3, 7),
  ('LCLK', 3, 6),
  ('LGRP', 3, 6),
  ('LLBG', 3, 7),
  ('LTAI', 3, 6),
  ('MKJP', 3, 6),
  ('MMMX', 3, 7),
  ('MMUN', 3, 6),
  ('MPTO', 3, 6),
  ('MROC', 3, 6),
  ('MYNN', 3, 6),
  ('NFFN', 3, 6),
  ('NZAA', 3, 6),
  ('NZQN', 3, 6),
  ('NZWN', 3, 6),
  ('OERK', 3, 7),
  ('OJAI', 3, 7),
  ('OMAA', 3, 7),
  ('OMDB', 3, 7),
  ('OTHH', 3, 7),
  ('PAJN', 3, 5),
  ('PANC', 3, 7),
  ('PHNL', 3, 7),
  ('PHOG', 3, 6),
  ('RCTP', 3, 7),
  ('RJAA', 3, 7),
  ('RJBB', 3, 7),
  ('RJTT', 3, 6),
  ('RKSI', 3, 7),
  ('RPLL', 3, 7),
  ('SAEZ', 3, 6),
  ('SBGL', 3, 7),
  ('SBGR', 3, 7),
  ('SCEL', 3, 7),
  ('SEGU', 3, 6),
  ('SKBO', 3, 7),
  ('SPJC', 3, 6),
  ('TNCM', 3, 6),
  ('VABB', 3, 6),
  ('VHHH', 3, 7),
  ('VIDP', 3, 7),
  ('VRMM', 3, 6),
  ('VTBS', 3, 7),
  ('VTSP', 3, 6),
  ('VVNB', 3, 7),
  ('WADD', 3, 6),
  ('WIII', 3, 7),
  ('WMKK', 3, 7),
  ('WSSS', 3, 7),
  ('YAYE', 3, 5),
  ('YBBN', 3, 6),
  ('YBCS', 3, 6),
  ('YMML', 3, 6),
  ('YPPH', 3, 6),
  ('YSSY', 3, 7),
  ('ZBAA', 3, 7),
  ('ZGGG', 3, 7),
  ('ZSPD', 3, 7)
), done AS (
  UPDATE public.airports a SET size = f.new_size
    FROM fix f WHERE a.icao = f.icao AND a.size = f.old_size AND a.data_source = 'starter'
  RETURNING a.icao, f.old_size, f.new_size
), log AS (
  INSERT INTO public.airport_size_log (icao, from_size, to_size, reason, created_by)
    SELECT icao, old_size, new_size, 'CR-69 step A: starter row re-classified with the OurAirports curve', NULL FROM done RETURNING 1
)
SELECT (SELECT count(*) FROM done) AS updated, (SELECT count(*) FROM fix) AS expected;

-- CR-65: cel paska zamrożony od starych pul → od nowych pul, postęp 0 (decyzja D3; poziom bez zmian)
DO $cr69b$ DECLARE r record; t record;
BEGIN
  FOR r IN SELECT s.icao, s.level FROM public.airport_dev_state s
            WHERE s.icao IN (SELECT icao FROM public.airport_size_log WHERE reason LIKE 'CR-69 step A%') FOR UPDATE LOOP
    SELECT * INTO t FROM public.airport_dev_targets(r.icao, r.level);
    UPDATE public.airport_dev_state SET target_pax = t.pax, target_cargo_kg = t.cargo_kg, progress = 0, updated_at = now() WHERE icao = r.icao;
  END LOOP;
END $cr69b$;

-- Post-check (tylko odczyt): powinno zwrócić 0 wierszy dla zmienionych lotnisk
--   SELECT icao, size FROM public.airports WHERE data_source='starter' ORDER BY icao;
