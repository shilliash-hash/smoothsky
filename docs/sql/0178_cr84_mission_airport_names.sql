-- 0178_cr84_mission_airport_names.sql
-- CR-84 — Mission board shows airport names next to the ICAO codes.
--
-- Wymaga: 0132 (get_mission_board), 0151 (CR-62), 0163 (CR-71: pole aircraft_class w JSON tablicy).
-- Ręczna, powtarzalna migracja (drugie uruchomienie = NOTICE, nic się nie zmienia).
--
-- Co robi:
--   get_mission_board(): każdy wiersz JSON dostaje 'origin_name' i 'destination_name' (airports.name, NULL gdy brak).
--   Patch tekstowy na kotwicy (jak 0163) — reszta funkcji (odświeżanie tablicy, CR-62 fit, CR-71 pigułki) bez zmian.
--   Nazwy dochodzą w TYM SAMYM wywołaniu RPC (bez N+1, bez dodatkowego zapytania z frontu): dwa odczyty po PK
--   airports.icao na wiersz, maks. ~210 wierszy (mission_board_open_limit ≤ 200 + ACCEPTED + 10 COMPLETED).
--   Egress: ok. +2 × 25–40 B na wiersz przy cache 10 min po stronie TanStack Query.
--
-- NIE zmienia: special_missions, wycen (payout zamrożony przy tworzeniu), rozliczonych lotów, company_ledger,
-- accept/cancel/quote, uprawnień (SECURITY DEFINER i GRANT zostają z CREATE OR REPLACE wykonanego przez EXECUTE).
-- Rollback: CREATE OR REPLACE z definicji sprzed migracji (pg_get_functiondef zapisany przed uruchomieniem)
-- albo po prostu zostawić — front działa też bez tych pól (pokazuje samo ICAO).

BEGIN;

DO $cr84$
DECLARE src text; anchor text; fn text := 'public.get_mission_board()';
BEGIN
  IF to_regprocedure(fn) IS NULL THEN RAISE EXCEPTION 'CR84: % missing (needs 0132)', fn; END IF;
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR84:names*/' IN src) > 0 THEN
    RAISE NOTICE 'CR84: get_mission_board already patched';
  ELSE
    IF position('/*CR71:board*/' IN src) = 0 THEN RAISE EXCEPTION 'CR84: get_mission_board needs CR-71 (0163) first'; END IF;
    anchor := '''aircraft_class'', b.aircraft_class)';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN
      RAISE EXCEPTION 'CR84: % — anchor % missing or not unique (send PROD_readonly_Q1_cr84.sql)', fn, anchor;
    END IF;
    src := replace(src, anchor,
      '''aircraft_class'', b.aircraft_class, /*CR84:names*/ '
      || '''origin_name'', (SELECT ao.name FROM airports ao WHERE ao.icao = b.origin_icao), '
      || '''destination_name'', (SELECT ad.name FROM airports ad WHERE ad.icao = b.destination_icao))');
    EXECUTE src;
  END IF;
END $cr84$;

-- CREATE OR REPLACE zachowuje uprawnienia, ale powtarzamy je jawnie (jak 0132 / 0151).
REVOKE ALL ON FUNCTION public.get_mission_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_mission_board() TO authenticated, service_role;

COMMIT;

-- Weryfikacja (tylko odczyt):
--   SELECT position('/*CR84:names*/' IN pg_get_functiondef('public.get_mission_board()'::regprocedure)) > 0 AS names;
