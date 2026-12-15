-- 0164_cr72_airframe_runway_minimums.sql
-- CR-72 (feedback gracza, pkt 2): minima pasa per typ z cytowanych danych + start nie jest blokowany długością pasa.
-- RĘCZNA migracja (Supabase SQL Editor). Powtarzalna: UPDATE katalogu ma strażnik (stara wartość), poprawka funkcji ma kotwicę.
-- Zakres:
--   1) aircraft_types: minimum_runway_source, minimum_runway_is_estimate, minimum_runway_prev_ft (do rollbacku).
--   2) 69 typów dostaje nowe minimum_runway_ft (tabela_FINAL_do_zatwierdzenia.csv). Wszystkie bramki pasa czytają tę kolumnę,
--      więc nie zmieniamy ich kodu: mission_runway_ok, wycena, Route Board, nearby, alternatywy, rynek używanych, Spot Rental, Local Ops, Special Ops.
--   3) Start: długość pasa nie blokuje odlotu (mission_runway_ok p_landing=false; wycena: 'Origin runway is too short' usunięte).
--      Lądowanie, wybór celu i nawierzchnia (unpaved_capable, CR-61) bez zmian.
-- NIE rusza: zamrożonych wycen, rozliczonych lotów, przyjętych misji, ledgera, nawierzchni, odlotu ze żwiru (CR-61).
-- ROLLBACK: patrz koniec pliku.
BEGIN;

DO $guard$ BEGIN
  IF to_regclass('public.aircraft_types') IS NULL
     OR to_regprocedure('public.mission_runway_ok(text,text,boolean)') IS NULL
     OR to_regprocedure('public.flight_quote_without_fobs(uuid,text)') IS NULL THEN
    RAISE EXCEPTION '0164 needs 0151 (CR-62) and the dispatch quote first';
  END IF;
END $guard$;

-- 1) Kolumny -------------------------------------------------------------------------------------------------------------
ALTER TABLE public.aircraft_types
  ADD COLUMN IF NOT EXISTS minimum_runway_source text,
  ADD COLUMN IF NOT EXISTS minimum_runway_is_estimate boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS minimum_runway_prev_ft integer;
COMMENT ON COLUMN public.aircraft_types.minimum_runway_ft IS 'CR-72: landing minimum runway (ft). GA/STOL: published landing ground roll x 1.5; T4+: published landing distance (EUROCONTROL APDB). Never gates take-off.';
COMMENT ON COLUMN public.aircraft_types.minimum_runway_source IS 'CR-72: citation for minimum_runway_ft (document/database and rule).';
COMMENT ON COLUMN public.aircraft_types.minimum_runway_is_estimate IS 'CR-72: true = approximate figure (marketing/aggregate/proxy type); replace with POH/AFM data when available. Not shown in the UI.';

-- 2) Katalog: tylko wiersze, które nadal mają starą wartość (ręczne zmiany admina są pomijane) -------------------------------
WITH v(id, old_ft, new_ft, src, est) AS (VALUES
  ('AC11', 2000, 1000, 'EUROCONTROL APDB AC11 (Commander 112): 220 m, zastepnik 114TC [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('C152', 1400, 800, 'EUROCONTROL APDB C152: 170 m [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('C172', 1650, 800, 'POH Cessna 172S Rev 5, sekcja 1 (ground roll, 2550 lb, ISA) [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', false),
  ('P28A', 1700, 1400, 'EUROCONTROL APDB P28A: 300 m [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('SR22', 2000, 1700, 'AOPA Aircraft Guide: Cirrus SR22 (ground roll) [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('AEST', 2200, 1700, 'EUROCONTROL APDB AEST: 350 m [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('B58G', 2200, 2100, 'jw. (wspolne dane Baron) [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('BE58', 2300, 2100, 'AOPA Aircraft Guide: Beechcraft Baron (ground roll, ISA, SL, MTOW) [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('C208B', 2500, 1000, 'Textron Aviation, strona Caravan (ground roll lądowania) [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('C208F', 2500, 1000, 'jw. [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('KODI', 1400, 1100, 'AOPA Aircraft Guide / Daher miniposter (landing ground roll) [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('DHC6', 1500, 1400, 'EUROCONTROL APDB DHC6: 300 m [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('DHC6F', 1500, 1400, 'jw. [GA: bieg po ziemi x 1,5 (nie wyzej niz dzis)]', true),
  ('C680', 4500, 3900, 'EUROCONTROL APDB landing distance 1200 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('C750', 5100, 3800, 'EUROCONTROL APDB landing distance 1164 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('E19L', 6070, 4300, 'EUROCONTROL APDB landing distance 1323 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true),
  ('FA50', 4700, 3600, 'EUROCONTROL APDB landing distance 1100 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true),
  ('FA8X', 5880, 2000, 'EUROCONTROL APDB landing distance 631 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true),
  ('GL6T', 6200, 2600, 'EUROCONTROL APDB landing distance 814 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true),
  ('HDJT', 3500, 2700, 'EUROCONTROL APDB landing distance 829 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('LJ35', 4500, 3000, 'EUROCONTROL APDB landing distance 930 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('AT76', 4400, 3600, 'EUROCONTROL APDB landing distance 1100 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('AT76F', 4400, 3600, 'EUROCONTROL APDB landing distance 1100 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true),
  ('B462', 4200, 4000, 'EUROCONTROL APDB landing distance 1235 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B732', 5000, 4500, 'EUROCONTROL APDB landing distance 1400 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B732C', 5000, 4500, 'EUROCONTROL APDB landing distance 1400 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true),
  ('CRJ7', 5200, 4800, 'EUROCONTROL APDB landing distance 1478 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('CRJ9', 5800, 5300, 'EUROCONTROL APDB landing distance 1630 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('CRJX', 6200, 4800, 'EUROCONTROL APDB landing distance 1478 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('DH8D', 4200, 3600, 'EUROCONTROL APDB landing distance 1100 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('E190', 5500, 4300, 'EUROCONTROL APDB landing distance 1323 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('F100', 5200, 4500, 'EUROCONTROL APDB landing distance 1400 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('F28', 4800, 3200, 'EUROCONTROL APDB landing distance 1000 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('F70', 4500, 3900, 'EUROCONTROL APDB landing distance 1200 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('RJ85', 4200, 3900, 'EUROCONTROL APDB landing distance 1200 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A21N', 7000, 6000, 'EUROCONTROL APDB landing distance 1850 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A319', 6000, 4400, 'EUROCONTROL APDB landing distance 1350 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A320', 6400, 4700, 'EUROCONTROL APDB landing distance 1440 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A320NEO', 6800, 5400, 'EUROCONTROL APDB landing distance 1650 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A321', 7200, 5200, 'EUROCONTROL APDB landing distance 1600 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B38M', 6500, 4900, 'EUROCONTROL APDB landing distance 1500 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B733', 6200, 4500, 'EUROCONTROL APDB landing distance 1400 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B734', 6600, 4900, 'EUROCONTROL APDB landing distance 1500 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B735', 6000, 4500, 'EUROCONTROL APDB landing distance 1400 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B736', 5800, 4200, 'EUROCONTROL APDB landing distance 1300 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B737', 5800, 4500, 'EUROCONTROL APDB landing distance 1400 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B738', 6600, 5200, 'EUROCONTROL APDB landing distance 1600 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B738F', 6600, 5200, 'EUROCONTROL APDB landing distance 1600 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true),
  ('B752F', 7000, 4500, 'EUROCONTROL APDB landing distance 1400 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true),
  ('BCS1', 4800, 4400, 'EUROCONTROL APDB landing distance 1350 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('BCS3', 5000, 4700, 'EUROCONTROL APDB landing distance 1448 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('MD82', 6800, 5200, 'EUROCONTROL APDB landing distance 1585 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A310', 7200, 4800, 'EUROCONTROL APDB landing distance 1490 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A332', 7800, 5900, 'EUROCONTROL APDB landing distance 1800 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A333', 8200, 5500, 'EUROCONTROL APDB landing distance 1700 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A339', 8200, 6000, 'EUROCONTROL APDB landing distance 1850 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A343', 8800, 6000, 'EUROCONTROL APDB landing distance 1830 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A346', 9500, 6500, 'EUROCONTROL APDB landing distance 2000 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A35K', 9000, 6500, 'EUROCONTROL APDB landing distance 2000 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('A388', 10500, 6500, 'EUROCONTROL APDB landing distance 2010 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B748', 10000, 8700, 'EUROCONTROL APDB landing distance 2680 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B762', 7500, 4900, 'EUROCONTROL APDB landing distance 1500 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B763F', 8000, 5900, 'EUROCONTROL APDB landing distance 1800 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true),
  ('B772', 8500, 5500, 'EUROCONTROL APDB landing distance 1700 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B77LF', 10000, 5500, 'EUROCONTROL APDB landing distance 1700 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true),
  ('B77W', 10000, 5900, 'EUROCONTROL APDB landing distance 1800 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('B789', 8200, 4900, 'EUROCONTROL APDB landing distance 1520 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('MD11', 9200, 6800, 'EUROCONTROL APDB landing distance 2100 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', false),
  ('MD11F', 9200, 6800, 'EUROCONTROL APDB landing distance 2100 m [T4-T7: dystans EUROCONTROL x 1,0 (nie wyzej niz dzis)]', true)
), u AS (
  UPDATE public.aircraft_types t
     SET minimum_runway_prev_ft = coalesce(t.minimum_runway_prev_ft, t.minimum_runway_ft),
         minimum_runway_ft = v.new_ft,
         minimum_runway_source = v.src,
         minimum_runway_is_estimate = v.est
    FROM v
   WHERE t.id = v.id AND t.minimum_runway_ft = v.old_ft
  RETURNING t.id)
SELECT count(*) AS catalogue_rows_updated FROM u;

-- 3a) Start nie jest blokowany długością pasa (mission_runway_ok p_landing=false) ---------------------------------------------
CREATE OR REPLACE FUNCTION public.mission_runway_ok(p_type text, p_icao text, p_landing boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE t aircraft_types%ROWTYPE; a airports%ROWTYPE; rc text;
BEGIN
  SELECT * INTO t FROM aircraft_types WHERE id = p_type;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO a FROM airports WHERE icao = p_icao;
  IF NOT FOUND THEN RETURN true; END IF;                       -- nieznane lotnisko: rozstrzyga wycena
  -- 'Destination runway is too short' / 'Origin runway is too short' (airports.longest_runway_ft, jak w wycenie)
  IF NOT p_landing THEN RETURN true; END IF;                    -- start ze żwiru nie blokuje odlotu (CR-61); /*CR72:dep*/ długość pasa też nie blokuje startu (gra nie zna masy)
  IF a.longest_runway_ft IS NOT NULL AND a.longest_runway_ft < t.minimum_runway_ft THEN RETURN false; END IF;
  -- /*CR61:runway*/: T4+ klasyfikuje pas po nawierzchni (override wygrywa)
  IF t.tier >= economy_number_or('gravel_kit_min_tier', 4) THEN
    rc := runway_class_for(a.icao, t.minimum_runway_ft);
    IF rc IN ('GRAVEL', 'SHORT_GRAVEL') AND NOT t.unpaved_capable THEN RETURN false; END IF;
    IF rc = 'SHORT_GRAVEL' THEN RETURN false; END IF;
  END IF;
  IF NOT t.unpaved_capable AND t.tier > economy_number_or('unpaved_fallback_max_tier', 3)
     AND runway_is_unpaved(a.runway_surface, a.size, a.longest_runway_ft) THEN RETURN false; END IF;
  -- T1–T3 bez kitu na nieutwardzonym pasie: wycena dopuszcza go, gdy w okolicy nie ma utwardzonego lotniska (D4: optymistycznie)
  RETURN true;
END $function$;

-- 3b) Wycena: usunięcie 'Origin runway is too short' (kotwica musi wystąpić dokładnie raz) --------------------------------
DO $patch$
DECLARE def text; anchor text := $a$IF a.longest_runway_ft IS NOT NULL AND a.longest_runway_ft<t.minimum_runway_ft THEN RAISE EXCEPTION 'Origin runway is too short'; END IF;$a$;
        n int;
BEGIN
  def := pg_get_functiondef('public.flight_quote_without_fobs(uuid,text)'::regprocedure);
  IF position('/*CR72:origin*/' IN def) > 0 THEN RAISE NOTICE 'CR72 origin patch already applied'; RETURN; END IF;
  n := (length(def) - length(replace(def, anchor, ''))) / length(anchor);
  IF n <> 1 THEN RAISE EXCEPTION 'CR72 anchor found % times in flight_quote_without_fobs (expected 1); function changed, regenerate the patch', n; END IF;
  EXECUTE replace(def, anchor, '/*CR72:origin*/');
END $patch$;

COMMIT;

-- Kontrola po wdrożeniu (tylko odczyt):
--   SELECT id, tier, minimum_runway_prev_ft AS was, minimum_runway_ft AS now, minimum_runway_is_estimate FROM public.aircraft_types WHERE minimum_runway_prev_ft IS NOT NULL ORDER BY tier, id;   -- 69 wierszy
--   SELECT public.mission_runway_ok('A388', 'KLGA', false) AS dep_ok, public.mission_runway_ok('A388', 'KLGA', true) AS land_ok;   -- dep_ok = true
--
-- ROLLBACK (ręcznie):
--   UPDATE public.aircraft_types SET minimum_runway_ft = minimum_runway_prev_ft, minimum_runway_prev_ft = NULL, minimum_runway_source = NULL, minimum_runway_is_estimate = false WHERE minimum_runway_prev_ft IS NOT NULL;
--   oraz przywrócić mission_runway_ok i flight_quote_without_fobs z kopii sprzed 0164 (audits/player-feedback-2026-12-14/pkt2-nawierzchnia-pas/rollback/).
