-- 0190 · CR-95 Bizjet hubs: guaranteed share of OPEN offers + "Biz hub" flags on the mission board
-- Ręczna, powtarzalna migracja (DEV → PROD). Jedna transakcja: jeśli kotwica nie pasuje, nic się nie zmienia.
-- Wymaga: 0177 (CR-83, /*CR83:hub*/ w refresh_class_missions), 0178 (CR-84, /*CR84:names*/ w get_mission_board).
-- Problem (Maciek 2026-12-21): „nigdy nie mam żadnej misji do huba”. CR-83 rzucał kostką 0.3 osobno dla każdej nowej
--   misji, a gdy z miejsca odbioru nie było huba w zasięgu 300–1 800 NM, brał cel losowy. Symulacja na prawdziwej mapie
--   lotnisk: realnie ok. 20 % misji, więc tablica 6 ofert dość często nie miała żadnej do huba.
-- Zmiana 1: kostkę zastępuje liczba docelowa. Dopóki na tablicy jest mniej niż ceil(mission_class_open_target.BIZJET_T4 ×
--   mission_bizjet_hub_share) OTWARTYCH misji Bizjet z celem w hubie (6 × 0.3 → 2), generator wybiera hub, o ile jest w zasięgu
--   i pas pasuje. Share 0 = wyłączone, 1 = wszystkie, dla których hub jest w zasięgu.
-- Zmiana 2: get_mission_board zwraca origin_biz_hub / destination_biz_hub (ikona w UI). To samo wywołanie, bez nowych zapytań.
-- Nie zmienia: istniejących misji, zamrożonych wypłat i wycen, rozliczonych lotów, company_ledger, listy hubów, innych pigułek,
--   Local Ops, Relay, ACARS.
-- ROLLBACK 1: w refresh_class_missions zamień warunek po /*CR95:quota*/ z powrotem na
--   random() < economy_number_or('mission_bizjet_hub_share', 0). ROLLBACK 2: zbędny, front działa też bez tych pól.
BEGIN;

DO $cr95$
DECLARE src text; anchor text; fn text;
BEGIN
  fn := 'public.refresh_class_missions()';
  IF to_regprocedure(fn) IS NULL THEN RAISE EXCEPTION '0190 needs 0163 (CR-71)'; END IF;
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR95:quota*/' IN src) > 0 THEN RAISE NOTICE 'CR95: refresh_class_missions already patched';
  ELSE
    IF position('/*CR83:hub*/' IN src) = 0 THEN RAISE EXCEPTION '0190 needs 0177 (CR-83) first'; END IF;
    anchor := 'random() < economy_number_or(''mission_bizjet_hub_share'', 0)';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN
      RAISE EXCEPTION 'CR95: % — hub share anchor missing or not unique', fn; END IF;
    src := replace(src, anchor,
      '/*CR95:quota*/ (SELECT count(*) FROM special_missions q WHERE q.status = ''OPEN'' AND q.aircraft_class = ''BIZJET_T4'' '
      || 'AND q.world_event_id IS NULL AND q.local_template_id IS NULL '
      || 'AND jsonb_exists((SELECT value FROM economy_config WHERE key = ''mission_bizjet_hubs''), q.destination_icao)) '
      || '< ceil(target * least(1, greatest(0, economy_number_or(''mission_bizjet_hub_share'', 0))))');
    EXECUTE src;
  END IF;

  fn := 'public.get_mission_board()';
  IF to_regprocedure(fn) IS NULL THEN RAISE EXCEPTION '0190 needs 0132 (CR-50)'; END IF;
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR95:hubs*/' IN src) > 0 THEN RAISE NOTICE 'CR95: get_mission_board already patched';
  ELSE
    anchor := '/*CR84:names*/ ';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN
      RAISE EXCEPTION 'CR95: % — needs 0178 (CR-84) first, or the anchor is not unique', fn; END IF;
    src := replace(src, anchor,
      '/*CR95:hubs*/ ''origin_biz_hub'', coalesce(jsonb_exists((SELECT value FROM economy_config WHERE key = ''mission_bizjet_hubs''), b.origin_icao), false), '
      || '''destination_biz_hub'', coalesce(jsonb_exists((SELECT value FROM economy_config WHERE key = ''mission_bizjet_hubs''), b.destination_icao), false), '
      || anchor);
    EXECUTE src;
  END IF;
END $cr95$;

UPDATE public.economy_config SET description =
  'CR-95: share of the open Bizjet - T4 offers kept with a business-aviation hub as destination, rounded up (0.3 of 6 offers = 2). Only when a hub is within range of the pickup. 0 = off'
 WHERE key = 'mission_bizjet_hub_share';
UPDATE public.economy_config SET description =
  'CR-83: business-aviation hubs used as Bizjet mission destinations and marked with the Biz hub icon (ICAO codes)'
 WHERE key = 'mission_bizjet_hubs';

REVOKE ALL ON FUNCTION public.refresh_class_missions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_class_missions() TO service_role;
REVOKE ALL ON FUNCTION public.get_mission_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_mission_board() TO authenticated, service_role;

COMMIT;

-- Wynik (tylko odczyt): obie łatki = true oraz bieżący udział hubów na tablicy.
SELECT position('/*CR95:quota*/' IN pg_get_functiondef('public.refresh_class_missions()'::regprocedure)) > 0 AS quota_ok,
       position('/*CR95:hubs*/' IN pg_get_functiondef('public.get_mission_board()'::regprocedure)) > 0 AS flags_ok,
       count(*) AS open_bizjet,
       count(*) FILTER (WHERE jsonb_exists((SELECT value FROM public.economy_config WHERE key = 'mission_bizjet_hubs'), destination_icao)) AS open_to_hub
  FROM public.special_missions WHERE status = 'OPEN' AND aircraft_class = 'BIZJET_T4';
