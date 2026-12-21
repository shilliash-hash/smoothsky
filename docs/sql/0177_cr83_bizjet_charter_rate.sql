-- 0177 · CR-83 Bizjet charter aircraft rate (skalowanie wypłat misji pigułki "Bizjet - T4")
-- Ręczna, powtarzalna migracja (DEV → PROD). Jedna transakcja: jeśli kotwica nie pasuje, nic się nie zmienia.
-- Wymaga: 0089 (charter_mission_payout), 0163 (CR-71 refresh_class_missions, mission_class_cfg).
-- Problem (Maciek 2026-12-19): misje Bizjet płacą za godzinę lotu tyle co GA T1–T3 albo mniej, a samolot T4 kosztuje
--   za godzinę 3–6× więcej (paliwo 90–680 gph vs 9–66 gph, leasing 1 800–6 800 SC/tydz. vs 150–1 700).
--   Wzór czarteru (0089) = opłata stała 2 500 SC + 0,18 × 1,35 × PAX × NM — nie zna tieru ani prędkości:
--   biz-jet wozi tyle samo PAX co GA (5–14), więc część zmienna za godzinę jest podobna, a opłata stała rozkłada się
--   na 2,5–3 h typowej misji Bizjet (300–1 800 NM) zamiast 1–1,5 h misji GA (60–500 NM).
-- Zmiana: nowe misje CHARTER generowane per pigułka (refresh_class_missions) dostają dodatkową stawkę za samolot:
--   payout = charter_mission_payout(pax, nm) + nm × mission_class_charter_nm_rate[pigułka]   (potem × mult × 0.9–1.1 jak dotąd)
--   Start: BIZJET_T4 = 5.0 SC/NM, pozostałe pigułki 0 (bez zmian). Stroi się w Admin → Rules.
-- Zmiana 2 (Maciek 2026-12-19): część nowych misji Bizjet leci do typowych hubów biz-jetowych (LFPB, KTEB, EGLF…):
--   mission_bizjet_hub_share (0.3) = szansa, że generator weźmie cel z listy mission_bizjet_hubs (30 lotnisk: 15 Europa
--   wg ruchu bizav 2023, 15 USA wg odlotów ARGUS TraqPak 2025), o ile hub jest w pierścieniu min..max NM od odbioru
--   i jego pas przyjmuje samolot referencyjny; inaczej cel losowany jak dotąd (dlatego 0.3, żeby realnie wyszło ≥ 25 %).
-- Nie zmienia: zamrożonych wypłat istniejących misji (OPEN / ACCEPTED / COMPLETED — payout zapisany przy generowaniu),
--   zamrożonych wycen i rozliczonych lotów, Local Ops (local_ops_spawn), misji kryzysowych, MEDEVAC / AOG,
--   charter_mission_payout (wołanej też przez Local Ops), wycen zwykłych lotów, ACARS.
-- ROLLBACK: UPDATE public.economy_config SET value = jsonb_set(value, '{BIZJET_T4}', '0') WHERE key = 'mission_class_charter_nm_rate';
--           UPDATE public.economy_config SET value = '0' WHERE key = 'mission_bizjet_hub_share';
--   (stawka 0 = dokładnie stary wzór; łatka w funkcji może zostać).
BEGIN;

-- 0) Pre-check ------------------------------------------------------------------------------------------------------------
DO $$ BEGIN
  IF to_regprocedure('public.refresh_class_missions()') IS NULL OR to_regprocedure('public.mission_class_cfg(text,text,numeric)') IS NULL
    THEN RAISE EXCEPTION '0177 needs 0163 (CR-71) first'; END IF;
  IF to_regprocedure('public.charter_mission_payout(integer,numeric)') IS NULL THEN RAISE EXCEPTION '0177 needs 0089 (charter_mission_payout)'; END IF;
END $$;

-- 1) Konfiguracja (parametr gry, nie dane realne) -----------------------------------------------------------------------------
INSERT INTO public.economy_config(key, value, description) VALUES
  ('mission_class_charter_nm_rate', '{"GA_T1_T3":0,"BIZJET_T4":5.0,"REGIONAL_T5":0,"MEDIUM_T6":0,"LONGHAUL_T7":0}',
   'CR-83: extra aircraft rate per NM (SC) added to new pill CHARTER missions, frozen at creation; covers the jet''s hourly cost so Bizjet pays more per flight hour than General Aviation')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.economy_config(key, value, description) VALUES
  ('mission_bizjet_hub_share', '0.3',
   'CR-83: chance that a new Bizjet - T4 mission goes to a business-aviation hub (when one is within range of the pickup)'),
  ('mission_bizjet_hubs', '["LFPB","LFMN","LSGG","EGLF","EGGW","LSZH","LIML","EGKB","LEPA","LIRA","LTBA","LEIB","LGAV","LEMG","LKPR","KTEB","KDAL","KHPN","KPBI","KIAD","KLAS","KOPF","KSDL","KVNY","KHOU","KAPA","KPDK","KAPF","KSNA","KFLL"]',
   'CR-83: business-aviation hubs used as Bizjet mission destinations (ICAO list)')
ON CONFLICT (key) DO NOTHING;

-- 2) refresh_class_missions: stawka za samolot w wypłacie czarteru (kotwica z 0163) ------------------------------------------
DO $cr83$
DECLARE src text; anchor text; fn text := 'public.refresh_class_missions()';
BEGIN
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR83:pay*/' IN src) > 0 THEN RAISE NOTICE 'CR83: refresh_class_missions already patched';
  ELSE
    anchor := 'pay := charter_mission_payout(pax, nm);';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN
      RAISE EXCEPTION 'CR83: % — anchor missing or not unique (send PROD_readonly_Q1_cr83.sql)', fn; END IF;
    src := replace(src, anchor,
      'pay := charter_mission_payout(pax, nm) /*CR83:pay*/ + round(nm * greatest(0, mission_class_cfg(''mission_class_charter_nm_rate'', cls, 0)));');
    EXECUTE src;
  END IF;

  -- Zmiana 2: cel Bizjet w hubie biz-jetowym (nadpisuje cel losowy tylko, gdy hub pasuje; inaczej bez zmian)
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR83:hub*/' IN src) > 0 THEN RAISE NOTICE 'CR83: hub destinations already patched';
  ELSE
    anchor := 'IF b.icao IS NULL THEN CONTINUE; END IF;';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN
      RAISE EXCEPTION 'CR83: % — hub anchor missing or not unique (send PROD_readonly_Q1_cr83.sql)', fn; END IF;
    src := replace(src, anchor,
      '/*CR83:hub*/ IF cls = ''BIZJET_T4'' AND random() < economy_number_or(''mission_bizjet_hub_share'', 0) THEN '
      || 'b := coalesce((SELECT x FROM airports x WHERE x.icao IN (SELECT jsonb_array_elements_text(value) FROM economy_config '
      ||   'WHERE key = ''mission_bizjet_hubs'' AND jsonb_typeof(value) = ''array'') '
      ||   'AND x.icao <> a.icao AND x.airport_type NOT IN (''closed'',''heliport'',''seaplane_base'') '
      ||   'AND coalesce(x.longest_runway_ft, 4000) >= ref.minimum_runway_ft '
      ||   'AND local_ops_nm(x.lat, x.lon, a.lat, a.lon) BETWEEN min_nm AND max_nm AND mission_runway_ok(ref.id, x.icao, true) '
      ||   'ORDER BY random() LIMIT 1), b); END IF; '
      || anchor);
    EXECUTE src;
  END IF;
END $cr83$;

REVOKE ALL ON FUNCTION public.refresh_class_missions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_class_missions() TO service_role;

COMMIT;

-- Weryfikacja (tylko odczyt):
--   SELECT position('/*CR83:pay*/' IN pg_get_functiondef('public.refresh_class_missions()'::regprocedure)) > 0 AS cr83_pay,
--          position('/*CR83:hub*/' IN pg_get_functiondef('public.refresh_class_missions()'::regprocedure)) > 0 AS cr83_hub,
--          (SELECT value FROM economy_config WHERE key = 'mission_class_charter_nm_rate') AS rate;
--   -- po kilku odświeżeniach tablicy (nowe misje Bizjet):
--   SELECT count(*) FILTER (WHERE destination_icao IN (SELECT jsonb_array_elements_text(value) FROM economy_config WHERE key = 'mission_bizjet_hubs'))::numeric
--          / nullif(count(*), 0) AS hub_share FROM special_missions WHERE aircraft_class = 'BIZJET_T4' AND created_at > now() - interval '2 days';
--   SELECT aircraft_class, count(*), round(avg(payout)) AS avg_pay, round(avg(distance_nm)) AS avg_nm, round(avg(payout / distance_nm), 2) AS sc_per_nm
--     FROM special_missions WHERE status = 'OPEN' AND category = 'CHARTER' AND created_at > now() - interval '1 day' GROUP BY 1 ORDER BY 1;
