-- 0150 · CR-61 Boeing 737-200 Advanced (gravel kit) + 737-200C Combi
-- Ręczna, powtarzalna migracja (DEV → PROD). Jedna transakcja: jeśli którakolwiek kotwica nie pasuje, nic się nie zmienia.
-- Wymaga: 0090 (maintenance_a_check_by_tier), 0118 (refresh_specialization_leagues), 0141 (CR-56 w flight_quote_without_fobs).
-- Decyzje Maćka (2026-12-12, audits/cr61-b732-gravel-kit-2026-12-12):
--   D1 T5 · D2 remote strip fallback tylko do T3 · D3 combi = osobny typ B732C · D4 ceny 24 500 / 6 370 000 / 49 000
--   D5 B732 nie liczy się do ligi Bush Master (liga bush: tylko T1–T4) · D6 dopłata za zużycie na żwirze · D7 belly 4 500 kg.
-- Zakres:
--   1) economy_config: unpaved_fallback_max_tier=3, gravel_kit_min_tier=4, gravel_wear_pct_of_a_check=0.025, bush_league_max_tier=4.
--   2) Katalog: B732 i B732C (unpaved_capable = true), ON CONFLICT DO NOTHING — ręczne zmiany admina nie są nadpisywane.
--   3) runway_class_for(icao, min_ft) + flight_quote_without_fobs (/*CR61:runway*/, /*CR61:wear*/), tylko T4+ (gravel_kit_min_tier):
--      a) cel z asfaltem < min, ale ze żwirem: typ bez kitu → odrzucony; z kitem → żwir ≥ min × 1.1 (override wygrywa, jak Route Board);
--      b) remote strip fallback (runway_is_unpaved) tylko dla tieru ≤ unpaved_fallback_max_tier;
--      c) dopłata: każdy koniec odcinka na żwirze (start i/lub lądowanie) dla T4+ z kitem = A-check tieru × gravel_wear_pct_of_a_check;
--         doliczana do 'maintenance' i zamrażana w wycenie jako gravel_wear / gravel_cycles / runway_gravel.
--      Pochodzenie na żwirze nie blokuje odlotu (nikt nie utknie). T1–T3 i lotniska bez danych o nawierzchni: bez zmian.
--   4) refresh_specialization_leagues: nowe fakty is_bush tylko dla tieru ≤ bush_league_max_tier (istniejące fakty i snapshoty bez zmian).
-- Nie zmienia: zamrożonych wycen, rozliczonych lotów, trwających leasingów, route_board_runway_ok, flight_quote_freighter, ACARS.
-- ROLLBACK: CREATE OR REPLACE z definicji zapisanych przed migracją (PROD_readonly_Q6_functions.sql → audits/cr61…/rollback/),
--   DELETE FROM aircraft_types WHERE id IN ('B732','B732C') AND NOT EXISTS (flota/rynek używanych z tym typem).
BEGIN;

-- 1) Konfiguracja --------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config(key, value, description) VALUES
 ('unpaved_fallback_max_tier',  '3',     'CR-61: highest aircraft tier that may use the remote strip fallback (unpaved destination with no paved field nearby) without unpaved_capable'),
 ('gravel_kit_min_tier',        '4',     'CR-61: from this tier up the quote classifies runways by surface (paved >= min, gravel >= min x 1.1); gravel needs unpaved_capable (gravel kit) and pays gravel wear'),
 ('gravel_wear_pct_of_a_check', '0.025', 'CR-61: gravel wear per gravel take-off or landing, as a share of the tier A-check price (frozen in quote, part of maintenance)'),
 ('bush_league_max_tier',       '4',     'CR-61: highest aircraft tier counted in the Bush Master league (new flights only)')
ON CONFLICT (key) DO NOTHING;

-- 2) Katalog -------------------------------------------------------------------------------------------------------------
INSERT INTO public.aircraft_types
  (id, tier, manufacturer, model, pax, cargo_kg, range_nm, cruise_kts, engine, security_deposit, weekly_rate, purchase_price,
   mtow_kg, empty_weight_kg, fuel_burn_gph, fuel_capacity_gal, fuel_type, minimum_runway_ft, unpaved_capable, is_freighter, active)
VALUES
  ('B732',  5, 'Boeing', '737-200 Advanced',       119,  4500, 2000, 420, 'Twin turbofan (JT8D) · gravel kit',
   49000, 24500, 6370000, 58105, 27700, 850, 5160, 'Jet-A', 5000, true, false, true),
  ('B732C', 5, 'Boeing', '737-200C Combi',          72, 12500, 1800, 420, 'Twin turbofan (JT8D) · gravel kit · 4 main-deck pallets',
   51400, 25700, 6680000, 58105, 29000, 850, 5160, 'Jet-A', 5000, true, false, true)
ON CONFLICT (id) DO NOTHING;

-- 3) Wycena: klasa pasa wg nawierzchni (jak Route Board), fallback, gravel kit, dopłata --------------------------------
-- Ustalenie z testów lokalnych: runway_is_unpaved() uznaje pas za nieutwardzony tylko dla Size < 3 i < 3 500 ft,
-- więc dla odrzutowców (min. pas ≥ 3 500 ft) nigdy nie działa — dziś każdy T4+ może przez Ad-hoc lądować na długim żwirze.
-- Dla T4+ wycena używa więc longest_paved_ft / longest_unpaved_ft (override wygrywa), tak jak route_board_runway_ok.
CREATE OR REPLACE FUNCTION public.runway_class_for(p_icao text, p_min_ft integer)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  -- PAVED: asfalt ≥ min (jak dotychczasowa wycena) · GRAVEL: żwir ≥ min × 1.1 (jak Route Board) · SHORT_GRAVEL: żwir krótszy
  -- SHORT: brak żwiru i asfalt < min · UNKNOWN: brak danych o nawierzchni (zachowanie bez zmian).
  SELECT CASE
    WHEN r.paved IS NULL AND r.unpaved IS NULL THEN 'UNKNOWN'
    WHEN coalesce(r.paved, 0) >= p_min_ft THEN 'PAVED'
    WHEN coalesce(r.unpaved, 0) >= p_min_ft * 1.1 THEN 'GRAVEL'
    WHEN coalesce(r.unpaved, 0) > 0 THEN 'SHORT_GRAVEL'
    ELSE 'SHORT' END
  FROM (SELECT coalesce(o.longest_paved_ft, a.longest_paved_ft) AS paved, coalesce(o.longest_unpaved_ft, a.longest_unpaved_ft) AS unpaved
          FROM public.airports a LEFT JOIN public.airport_runway_overrides o ON o.icao = a.icao
         WHERE a.icao = p_icao) r
$function$;
REVOKE ALL ON FUNCTION public.runway_class_for(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.runway_class_for(text, integer) TO service_role;

DO $$
DECLARE src text; anchor text; fn text := 'public.flight_quote_without_fobs(uuid,text)';
BEGIN
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR61:runway*/' IN src) > 0 THEN
    RAISE NOTICE 'CR61: flight_quote_without_fobs already patched';
  ELSE
    IF position('/*CR56:quote*/' IN src) = 0 THEN RAISE EXCEPTION 'CR61: 0141 (CR-56) must be applied first'; END IF;

    anchor := 'unpaved boolean := false;';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR61: declare anchor missing or not unique'; END IF;
    src := replace(src, anchor, anchor || ' gcyc integer := 0; gwear numeric := 0; rc text;');

    anchor := 'IF public.runway_is_unpaved(b.runway_surface,b.size,b.longest_runway_ft) AND NOT t.unpaved_capable THEN IF EXISTS(';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR61: runway anchor missing or not unique'; END IF;
    src := replace(src, anchor,
      '/*CR61:runway*/ IF t.tier >= public.economy_number_or(''gravel_kit_min_tier'',4) THEN '
      ||   'rc := public.runway_class_for(b.icao, t.minimum_runway_ft); '
      ||   'IF rc IN (''GRAVEL'',''SHORT_GRAVEL'') THEN '
      ||     'IF NOT t.unpaved_capable THEN RAISE EXCEPTION ''Gravel runway — aircraft has no gravel kit''; END IF; '
      ||     'IF rc = ''SHORT_GRAVEL'' THEN RAISE EXCEPTION ''Gravel runway is too short for this aircraft (needs % ft)'', ceil(t.minimum_runway_ft*1.1); END IF; '
      ||     'gcyc := gcyc + 1; '
      ||   'END IF; '
      ||   'IF t.unpaved_capable AND public.runway_class_for(a.icao, t.minimum_runway_ft) IN (''GRAVEL'',''SHORT_GRAVEL'') THEN gcyc := gcyc + 1; END IF; '
      || 'END IF; '
      || 'IF NOT t.unpaved_capable AND t.tier > public.economy_number_or(''unpaved_fallback_max_tier'',3) AND public.runway_is_unpaved(b.runway_surface,b.size,b.longest_runway_ft) THEN RAISE EXCEPTION ''Unpaved runway — aircraft has no gravel kit''; END IF; '
      || anchor);

    anchor := 'maintenance:=round(mins/60*economy_number(''maintenance_per_hour''),2);';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR61: maintenance anchor missing or not unique'; END IF;
    src := replace(src, anchor, anchor
      || ' /*CR61:wear*/ IF gcyc > 0 THEN gwear := round(gcyc * coalesce((SELECT (c.value->>(t.tier-1))::numeric FROM public.economy_config c WHERE c.key=''maintenance_a_check_by_tier''),0) * public.economy_number_or(''gravel_wear_pct_of_a_check'',0.025), 2); maintenance := maintenance + gwear; END IF;');

    anchor := '''runway_unpaved'',unpaved,';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR61: return JSON anchor missing or not unique'; END IF;
    src := replace(src, anchor, anchor || '''runway_gravel'',gcyc>0,''gravel_cycles'',gcyc,''gravel_wear'',gwear,');

    EXECUTE src;
  END IF;
END $$;

-- 4) Liga Bush Master: tylko T1–T4 dla nowych faktów -------------------------------------------------------------------
DO $$
DECLARE src text; anchor text; fn text := 'public.refresh_specialization_leagues(boolean)';
BEGIN
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR61:bush*/' IN src) > 0 THEN
    RAISE NOTICE 'CR61: refresh_specialization_leagues already patched';
  ELSE
    anchor := 'ob.bush OR db.bush,';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR61: bush anchor missing or not unique'; END IF;
    src := replace(src, anchor, '(ob.bush OR db.bush) AND coalesce(t.tier, 0) <= public.economy_number_or(''bush_league_max_tier'', 4) /*CR61:bush*/,');
    EXECUTE src;
  END IF;
END $$;

COMMIT;

-- Weryfikacja (tylko odczyt):
--   SELECT position('/*CR61:runway*/' IN pg_get_functiondef('public.flight_quote_without_fobs(uuid,text)'::regprocedure)) > 0 AS cr61_runway,
--          position('/*CR61:wear*/'   IN pg_get_functiondef('public.flight_quote_without_fobs(uuid,text)'::regprocedure)) > 0 AS cr61_wear,
--          position('/*CR61:bush*/'   IN pg_get_functiondef('public.refresh_specialization_leagues(boolean)'::regprocedure)) > 0 AS cr61_bush;
--   SELECT id, tier, pax, cargo_kg, weekly_rate, purchase_price, unpaved_capable FROM aircraft_types WHERE id LIKE 'B732%';
