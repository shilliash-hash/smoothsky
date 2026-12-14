-- 0163 · CR-71 Mission category pills (tier classes for special missions)
-- Ręczna, powtarzalna migracja (DEV → PROD). Jedna transakcja: jeśli którakolwiek kotwica nie pasuje, nic się nie zmienia.
-- Wymaga: 0089/0095 (accept_special_mission, flight_quote_cargo), 0126 (CR-47), 0132 (CR-50 get_mission_board,
--         /*CR50:count*/ w refresh_special_missions), 0151 (CR-62 mission_type_block / mission_runway_ok, /*CR62:board*/,
--         /*CR62:accept*/).
-- Feedback gracza 2026-12-14, punkt 3. Decyzje Maćka (2026-12-14, wątek „Dodaj pigułki kategorii misji”):
--   P1 widoczność wg tierów samolotów we flocie gracza (bez floty: wszystko, jako zachęta)
--   P2 MEDEVAC / AOG / RELIEF = rodzina Cargo; CHARTER = rodzina pasażerska; T1 dostaje misje GA w rozmiarze T1
--   P3 misje OPEN sprzed migracji dostają pigułkę tą samą regułą (przyjęte / ukończone: bez zmian)
--   P4 Local Ops zostają małe (pigułka nadawana przy wstawieniu), Relay / Airlift / Special Ops bez pigułek
--   P5 6 misji na pigułkę; pigułka jest aktywna tylko, gdy ktoś ma we flocie samolot z jej zakresu tierów
-- Pigułki (special_missions.aircraft_class):
--   GA_T1_T3 "General Aviation - T1-T3" · BIZJET_T4 "Bizjet - T4" · REGIONAL_T5 "Regional - T5" · MEDIUM_T6 "Medium Range - T6"
--   LONGHAUL_T7 "Long Haul - T7" · CARGO_T2_T3 "Cargo - T2-T3" · CARGO_T4_T5 "Cargo - T4-T5" · CARGO_T6_T7 "Cargo - T6-T7"
-- Zakres:
--   1) kolumna + CHECK, klucze economy_config (cele, dystanse, wygasanie, mnożniki wypłat — wszystko z Admin → Rules)
--   2) mission_class_tier_ok / mission_class_type_ok / mission_class_for (najniższy tier katalogu, który wykona misję)
--   3) trigger BEFORE INSERT: każda nowa misja bez pigułki (Local Ops, kryzys) dostaje ją automatycznie
--   4) refresh_class_missions(): generator per pigułka; rozmiar z samolotu referencyjnego = losowy TYP z aktywnych flot
--      graczy w zakresie pigułki (nie z danych realnych); refresh_special_missions woła go zamiast starej pętli (/*CR71:gen*/)
--   5) get_mission_board: filtr pigułek po tierach floty gracza + pole aircraft_class + powód TIER (/*CR71:board*/)
--   6) accept_special_mission: samolot na miejscu musi mieć tier z zakresu pigułki (/*CR71:accept*/)
--   7) flight_quote_cargo: misja leci tylko samolotem z zakresu pigułki (/*CR71:quote*/) — zamyka „przyjmij tanim T2, leć T7”
--   8) backfill pigułek dla misji OPEN
-- Nie zmienia: zamrożonych wycen, rozliczonych lotów, misji ACCEPTED / COMPLETED (aircraft_class NULL = jak dotąd),
--   wzorów wypłat (charter_mission_payout, special_mission_payout), Relay / Airlift / Special Ops, ACARS.
-- ROLLBACK: kolumna `src` z PROD_readonly_Q1_cr71.sql (CREATE OR REPLACE pięciu funkcji), potem
--   DROP TRIGGER special_missions_cr71_class ON public.special_missions;
--   DROP FUNCTION public.refresh_class_missions(), public.special_missions_cr71_class(), public.mission_class_for(text,numeric,integer,text,numeric),
--                 public.mission_class_type_ok(text,text), public.mission_class_tier_ok(text,integer), public.mission_class_cfg(text,text,numeric);
--   (kolumnę aircraft_class można zostawić: NULL = brak ograniczeń).
BEGIN;

-- 0) Pre-check ------------------------------------------------------------------------------------------------------------
DO $$ BEGIN
  IF to_regprocedure('public.mission_type_block(text,text,numeric,integer,text,numeric,numeric)') IS NULL
     OR to_regprocedure('public.mission_runway_ok(text,text,boolean)') IS NULL THEN RAISE EXCEPTION '0163 needs 0151 (CR-62) first'; END IF;
  IF position('/*CR62:board*/' IN pg_get_functiondef('public.get_mission_board()'::regprocedure)) = 0
    THEN RAISE EXCEPTION '0163 needs CR-62 get_mission_board (0151)'; END IF;
  IF position('/*CR62:accept*/' IN pg_get_functiondef('public.accept_special_mission(uuid)'::regprocedure)) = 0
    THEN RAISE EXCEPTION '0163 needs CR-62 accept_special_mission (0151)'; END IF;
  IF position('/*CR50:count*/' IN pg_get_functiondef('public.refresh_special_missions()'::regprocedure)) = 0
    THEN RAISE EXCEPTION '0163 needs CR-50 refresh_special_missions (0132)'; END IF;
  IF to_regprocedure('public.flight_quote_cargo(uuid,text)') IS NULL THEN RAISE EXCEPTION '0163 needs flight_quote_cargo'; END IF;
END $$;

-- 1) Kolumna + konfiguracja -------------------------------------------------------------------------------------------------
ALTER TABLE public.special_missions ADD COLUMN IF NOT EXISTS aircraft_class text;
ALTER TABLE public.special_missions DROP CONSTRAINT IF EXISTS special_missions_aircraft_class_check;
ALTER TABLE public.special_missions ADD CONSTRAINT special_missions_aircraft_class_check CHECK (aircraft_class IS NULL OR aircraft_class IN
  ('GA_T1_T3','BIZJET_T4','REGIONAL_T5','MEDIUM_T6','LONGHAUL_T7','CARGO_T2_T3','CARGO_T4_T5','CARGO_T6_T7'));
CREATE INDEX IF NOT EXISTS special_missions_open_class_idx ON public.special_missions (aircraft_class)
  WHERE status = 'OPEN' AND world_event_id IS NULL AND local_template_id IS NULL;

-- Wartości startowe to parametry gry (do strojenia w Admin → Rules), nie dane ze świata realnego.
INSERT INTO public.economy_config(key, value, description) VALUES
  ('mission_class_enabled', 'true',
   'CR-71: generator per pill (refresh_class_missions) replaces the legacy single-target loop'),
  ('mission_class_open_target', '{"GA_T1_T3":6,"BIZJET_T4":6,"REGIONAL_T5":6,"MEDIUM_T6":6,"LONGHAUL_T7":6,"CARGO_T2_T3":6,"CARGO_T4_T5":6,"CARGO_T6_T7":6}',
   'CR-71: OPEN world missions kept per pill (a pill spawns only while some airline fleet has an aircraft of its tiers)'),
  ('mission_class_min_nm', '{"GA_T1_T3":60,"BIZJET_T4":300,"REGIONAL_T5":150,"MEDIUM_T6":400,"LONGHAUL_T7":2500,"CARGO_T2_T3":60,"CARGO_T4_T5":200,"CARGO_T6_T7":800}',
   'CR-71: minimum mission distance per pill (NM)'),
  ('mission_class_max_nm', '{"GA_T1_T3":500,"BIZJET_T4":1800,"REGIONAL_T5":900,"MEDIUM_T6":2200,"LONGHAUL_T7":6000,"CARGO_T2_T3":500,"CARGO_T4_T5":1500,"CARGO_T6_T7":4000}',
   'CR-71: maximum mission distance per pill (NM); also capped at mission_class_range_share x range of the reference type'),
  ('mission_class_min_size', '{"GA_T1_T3":1,"BIZJET_T4":3,"REGIONAL_T5":3,"MEDIUM_T6":4,"LONGHAUL_T7":5,"CARGO_T2_T3":1,"CARGO_T4_T5":3,"CARGO_T6_T7":4}',
   'CR-71: minimum airport size (1-7) for both ends of a mission per pill'),
  ('mission_class_expiry_hours', '{"GA_T1_T3":24,"BIZJET_T4":24,"REGIONAL_T5":24,"MEDIUM_T6":48,"LONGHAUL_T7":72,"CARGO_T2_T3":24,"CARGO_T4_T5":36,"CARGO_T6_T7":72}',
   'CR-71: board lifetime of an unaccepted mission per pill (hours)'),
  ('mission_class_payout_mult', '{"GA_T1_T3":1,"BIZJET_T4":1,"REGIONAL_T5":1,"MEDIUM_T6":1,"LONGHAUL_T7":1,"CARGO_T2_T3":1,"CARGO_T4_T5":1,"CARGO_T6_T7":1}',
   'CR-71: multiplier on the standard mission payout per pill (frozen at creation)'),
  ('mission_class_t1_share', '0.34',
   'CR-71: share of new General Aviation missions sized for T1 aircraft (when a T1 aircraft is in any fleet)'),
  ('mission_class_near_fleet_share', '0.5',
   'CR-71: share of new missions whose origin is picked near an active aircraft of the pill (rest: anywhere)'),
  ('mission_class_per_run', '12',
   'CR-71: at most this many missions are created per board refresh (keeps one refresh short; the board fills over a few refreshes)'),
  ('mission_class_range_share', '0.8',
   'CR-71: mission distance <= this share of the reference aircraft range')
ON CONFLICT (key) DO NOTHING;

-- Odczyt jednej wartości z obiektu JSON w economy_config (klucz pigułki), z wartością domyślną.
CREATE OR REPLACE FUNCTION public.mission_class_cfg(p_key text, p_class text, p_default numeric)
 RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ SELECT coalesce((SELECT (value->>p_class)::numeric FROM economy_config WHERE key = p_key AND jsonb_typeof(value) = 'object'), p_default) $$;

-- 2) Reguły pigułek ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mission_class_tier_ok(p_class text, p_tier integer)
 RETURNS boolean LANGUAGE sql IMMUTABLE
AS $$ SELECT CASE p_class
  WHEN 'GA_T1_T3'    THEN p_tier BETWEEN 1 AND 3
  WHEN 'BIZJET_T4'   THEN p_tier = 4
  WHEN 'REGIONAL_T5' THEN p_tier = 5
  WHEN 'MEDIUM_T6'   THEN p_tier = 6
  WHEN 'LONGHAUL_T7' THEN p_tier = 7
  WHEN 'CARGO_T2_T3' THEN p_tier BETWEEN 2 AND 3
  WHEN 'CARGO_T4_T5' THEN p_tier BETWEEN 4 AND 5
  WHEN 'CARGO_T6_T7' THEN p_tier BETWEEN 6 AND 7
  ELSE true END $$;                                             -- NULL / brak pigułki: bez ograniczeń (misje sprzed CR-71)

CREATE OR REPLACE FUNCTION public.mission_class_type_ok(p_class text, p_type text)
 RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public'
AS $$ SELECT p_class IS NULL OR coalesce((SELECT public.mission_class_tier_ok(p_class, t.tier) FROM aircraft_types t WHERE t.id = p_type), false) $$;

-- Pigułka misji bez niej (Local Ops, kryzys, backfill): najniższy tier aktywnego katalogu, który ją wykona
-- (ładunek → zasięg → pas celu, CR-62). Rodzina: CHARTER = pasażerska, reszta = Cargo. NULL, gdy nic w katalogu nie pasuje.
CREATE OR REPLACE FUNCTION public.mission_class_for(p_category text, p_cargo_kg numeric, p_pax integer, p_dest text, p_nm numeric)
 RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE lo int; bonus numeric := coalesce((SELECT all_cargo_capacity_bonus FROM operating_rules LIMIT 1), 0.5);
BEGIN
  SELECT min(t.tier) INTO lo FROM aircraft_types t
   WHERE coalesce(t.active, true) AND (p_category <> 'CHARTER' OR coalesce(t.pax, 0) > 0)
     AND public.mission_type_block(t.id, p_category, p_cargo_kg, p_pax, p_dest, p_nm, bonus) IS NULL;
  IF lo IS NULL THEN RETURN NULL; END IF;
  IF p_category = 'CHARTER' THEN
    RETURN CASE WHEN lo <= 3 THEN 'GA_T1_T3' WHEN lo = 4 THEN 'BIZJET_T4' WHEN lo = 5 THEN 'REGIONAL_T5' WHEN lo = 6 THEN 'MEDIUM_T6' ELSE 'LONGHAUL_T7' END;
  END IF;
  RETURN CASE WHEN lo <= 3 THEN 'CARGO_T2_T3' WHEN lo <= 5 THEN 'CARGO_T4_T5' ELSE 'CARGO_T6_T7' END;
END $function$;

-- 3) Każda nowa misja dostaje pigułkę (Local Ops, kryzys, przyszłe generatory) --------------------------------------------
CREATE OR REPLACE FUNCTION public.special_missions_cr71_class() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.aircraft_class IS NULL THEN
    NEW.aircraft_class := public.mission_class_for(NEW.category, NEW.cargo_kg, NEW.passengers, NEW.destination_icao, NEW.distance_nm);
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS special_missions_cr71_class ON public.special_missions;
CREATE TRIGGER special_missions_cr71_class BEFORE INSERT ON public.special_missions
  FOR EACH ROW EXECUTE FUNCTION public.special_missions_cr71_class();

-- 4) Generator per pigułka ----------------------------------------------------------------------------------------------------
-- Wołany z refresh_special_missions (pod jej advisory lockiem). Pigułka bez samolotu we flotach graczy nie generuje nic.
CREATE OR REPLACE FUNCTION public.refresh_class_missions()
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  cls text; lo int; hi int; is_cargo boolean; target int; open_n int; made jsonb := '{}'::jsonb; n_made int; tries int; total int := 0;
  per_run int := least(60, greatest(1, economy_number_or('mission_class_per_run', 12)::int));
  ref aircraft_types%ROWTYPE; anchor_icao text; a airports%ROWTYPE; b airports%ROWTYPE; cand record;
  bonus numeric := coalesce((SELECT all_cargo_capacity_bonus FROM operating_rules LIMIT 1), 0.5);
  t1_share numeric := economy_number_or('mission_class_t1_share', 0.34);
  near_share numeric := economy_number_or('mission_class_near_fleet_share', 0.5);
  rng_share numeric := least(1, greatest(0.1, economy_number_or('mission_class_range_share', 0.8)));
  min_nm numeric; max_nm numeric; min_size int; nm numeric; cat text; pax int; kg numeric; cap numeric; pay numeric; dl numeric;
  thr numeric; fac numeric; eff numeric; dlat numeric; dlon numeric; anc_lat double precision; anc_lon double precision; near_nm numeric;
BEGIN
  FOR cls, lo, hi, is_cargo IN SELECT * FROM (VALUES
      ('GA_T1_T3',1,3,false),('BIZJET_T4',4,4,false),('REGIONAL_T5',5,5,false),('MEDIUM_T6',6,6,false),('LONGHAUL_T7',7,7,false),
      ('CARGO_T2_T3',2,3,true),('CARGO_T4_T5',4,5,true),('CARGO_T6_T7',6,7,true)) v(c, l, h, k)
  LOOP
    target := least(50, greatest(0, mission_class_cfg('mission_class_open_target', cls, 6)::int));
    SELECT count(*) INTO open_n FROM special_missions
     WHERE status = 'OPEN' AND world_event_id IS NULL AND local_template_id IS NULL AND aircraft_class = cls;
    EXIT WHEN total >= per_run;
    n_made := 0; tries := 0;
    min_nm := mission_class_cfg('mission_class_min_nm', cls, 100);
    min_size := mission_class_cfg('mission_class_min_size', cls, 1)::int;
    WHILE open_n + n_made < target AND total < per_run AND tries < (target - open_n) * 6 LOOP
      tries := tries + 1;
      -- samolot referencyjny: losowy TYP z aktywnych flot graczy w zakresie pigułki (GA: część misji w rozmiarze T1)
      ref := NULL;
      IF cls = 'GA_T1_T3' AND random() < t1_share THEN
        SELECT t.* INTO ref FROM aircraft_types t
         WHERE t.tier = 1 AND coalesce(t.pax, 0) > 0
           AND EXISTS (SELECT 1 FROM fleet_aircraft fa JOIN companies c ON c.id = fa.company_id AND NOT c.is_personal
                        WHERE fa.aircraft_type_id = t.id AND fa.returned_at IS NULL)
         ORDER BY random() LIMIT 1;
      END IF;
      IF ref.id IS NULL THEN
        SELECT t.* INTO ref FROM aircraft_types t
         WHERE t.tier BETWEEN lo AND hi AND (is_cargo OR coalesce(t.pax, 0) > 0) AND (NOT is_cargo OR coalesce(t.cargo_kg, 0) > 0)
           AND EXISTS (SELECT 1 FROM fleet_aircraft fa JOIN companies c ON c.id = fa.company_id AND NOT c.is_personal
                        WHERE fa.aircraft_type_id = t.id AND fa.returned_at IS NULL)
         ORDER BY random() LIMIT 1;
      END IF;
      EXIT WHEN ref.id IS NULL;                                  -- pigułka nieaktywna: nikt nie ma takiego samolotu

      max_nm := least(mission_class_cfg('mission_class_max_nm', cls, 1000), floor(coalesce(ref.range_nm, 0) * rng_share));
      IF max_nm <= min_nm THEN CONTINUE; END IF;

      -- odbiór: część misji w pobliżu aktywnego samolotu pigułki, reszta w dowolnym miejscu
      a := NULL; anchor_icao := NULL;
      IF random() < near_share THEN
        SELECT fa.location_icao INTO anchor_icao FROM fleet_aircraft fa
          JOIN companies c ON c.id = fa.company_id AND NOT c.is_personal
          JOIN aircraft_types t ON t.id = fa.aircraft_type_id
         WHERE fa.returned_at IS NULL AND t.tier BETWEEN lo AND hi ORDER BY random() LIMIT 1;
      END IF;
      IF anchor_icao IS NOT NULL THEN
        SELECT lat, lon INTO anc_lat, anc_lon FROM airports WHERE icao = anchor_icao;
        near_nm := greatest(150, max_nm);
        dlat := near_nm / 60.0;
        dlon := CASE WHEN abs(anc_lat) < 70 THEN near_nm / (60.0 * cos(radians(anc_lat))) ELSE 360 END;
        FOR cand IN SELECT x.icao FROM airports x
          WHERE x.size >= min_size AND x.airport_type NOT IN ('closed','heliport','seaplane_base')
            AND coalesce(x.longest_runway_ft, 4000) >= ref.minimum_runway_ft
            AND x.lat BETWEEN anc_lat - dlat AND anc_lat + dlat AND (dlon >= 180 OR x.lon BETWEEN anc_lon - dlon AND anc_lon + dlon)
            AND local_ops_nm(x.lat, x.lon, anc_lat, anc_lon) <= near_nm
          ORDER BY random() LIMIT 15
        LOOP
          IF mission_runway_ok(ref.id, cand.icao, false) AND mission_runway_ok(ref.id, cand.icao, true) THEN
            SELECT * INTO a FROM airports WHERE icao = cand.icao; EXIT;
          END IF;
        END LOOP;
      END IF;
      IF a.icao IS NULL THEN
        FOR cand IN SELECT x.icao FROM airports x
          WHERE x.size >= min_size AND x.airport_type NOT IN ('closed','heliport','seaplane_base')
            AND coalesce(x.longest_runway_ft, 4000) >= ref.minimum_runway_ft
          ORDER BY random() LIMIT 15
        LOOP
          IF mission_runway_ok(ref.id, cand.icao, false) AND mission_runway_ok(ref.id, cand.icao, true) THEN
            SELECT * INTO a FROM airports WHERE icao = cand.icao; EXIT;
          END IF;
        END LOOP;
      END IF;
      IF a.icao IS NULL THEN CONTINUE; END IF;

      -- cel: pierścień min_nm..max_nm, pas celu przyjmuje samolot referencyjny
      b := NULL;
      dlat := max_nm / 60.0;
      dlon := CASE WHEN abs(a.lat) < 70 THEN max_nm / (60.0 * cos(radians(a.lat))) ELSE 360 END;
      FOR cand IN SELECT x.icao FROM airports x
        WHERE x.icao <> a.icao AND x.size >= min_size AND x.airport_type NOT IN ('closed','heliport','seaplane_base')
          AND coalesce(x.longest_runway_ft, 4000) >= ref.minimum_runway_ft
          AND x.lat BETWEEN a.lat - dlat AND a.lat + dlat AND (dlon >= 180 OR x.lon BETWEEN a.lon - dlon AND a.lon + dlon)
          AND local_ops_nm(x.lat, x.lon, a.lat, a.lon) BETWEEN min_nm AND max_nm
        ORDER BY random() LIMIT 15
      LOOP
        IF mission_runway_ok(ref.id, cand.icao, true) THEN SELECT * INTO b FROM airports WHERE icao = cand.icao; EXIT; END IF;
      END LOOP;
      IF b.icao IS NULL THEN CONTINUE; END IF;
      nm := round(local_ops_nm(a.lat, a.lon, b.lat, b.lon)::numeric, 1);

      -- ładunek z katalogu samolotu referencyjnego; wypłaty z istniejących wzorów
      IF NOT is_cargo THEN
        cat := 'CHARTER';
        pax := greatest(1, ceil(ref.pax * (0.5 + random() * 0.45))::int);
        kg := least(pax * CASE WHEN cls IN ('GA_T1_T3','BIZJET_T4') THEN 25 ELSE 18 END, coalesce(ref.cargo_kg, 0));
        pay := charter_mission_payout(pax, nm);
        dl := round(round((CASE WHEN pax <= 20 THEN 2 ELSE 3 END + nm / (0.7 * greatest(coalesce(ref.cruise_kts, 150), 90))) * 2) / 2, 1);
      ELSE
        pax := 0;
        cap := floor(ref.cargo_kg * (1 + CASE WHEN coalesce(ref.is_freighter, false) THEN 0 ELSE bonus END));
        IF cls = 'CARGO_T2_T3' AND random() < 0.4 THEN
          cat := 'MEDEVAC'; kg := least(150 + floor(random() * 151), cap);
        ELSE
          cat := 'AOG'; kg := greatest(1, floor(cap * (0.4 + random() * 0.5)));
        END IF;
        -- ciężkie ładunki: ta sama degresja co CR-43 / CR-47 (próg i współczynnik z konfiguracji relay)
        thr := coalesce((SELECT (value#>>'{}')::numeric FROM economy_config WHERE key = 'freighter_degressive_threshold_kg'), 25000);
        fac := coalesce((SELECT (value#>>'{}')::numeric FROM economy_config WHERE key = 'freighter_degressive_factor'), 0.475);
        eff := least(kg, thr) + fac * greatest(0, kg - thr);
        pay := special_mission_payout(cat, nm, eff);
        dl := round((CASE WHEN cat = 'MEDEVAC' THEN greatest(2 + floor(random() * 3) / 2, round((1.5 + nm / (0.7 * greatest(coalesce(ref.cruise_kts, 150), 90))) * 2) / 2)
                         ELSE round((3 + nm / (0.7 * greatest(coalesce(ref.cruise_kts, 150), 90))) * 2) / 2 END)::numeric, 1);
      END IF;
      IF mission_type_block(ref.id, cat, kg, pax, b.icao, nm, bonus) IS NOT NULL THEN CONTINUE; END IF;

      INSERT INTO special_missions(category, origin_icao, destination_icao, distance_nm, cargo_kg, passengers, payout, deadline_hours,
                                   expires_at, aircraft_class)
      VALUES (cat, a.icao, b.icao, nm, kg, pax,
              round(pay * mission_class_cfg('mission_class_payout_mult', cls, 1) * (0.9 + random() * 0.2)), dl,
              now() + make_interval(hours => mission_class_cfg('mission_class_expiry_hours', cls, 24)::int), cls);
      n_made := n_made + 1; total := total + 1;
    END LOOP;
    IF n_made > 0 THEN made := made || jsonb_build_object(cls, n_made); END IF;
  END LOOP;
  RETURN made;
END $function$;

REVOKE ALL ON FUNCTION public.mission_class_cfg(text, text, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mission_class_for(text, numeric, integer, text, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mission_class_type_ok(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refresh_class_missions() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.special_missions_cr71_class() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mission_class_cfg(text, text, numeric), public.mission_class_for(text, numeric, integer, text, numeric),
                          public.mission_class_type_ok(text, text), public.refresh_class_missions() TO service_role;
GRANT EXECUTE ON FUNCTION public.mission_class_tier_ok(text, integer) TO authenticated, service_role;

-- 5–7) Łatki na kotwicach (jak CR-47 / CR-62): każda sprawdza unikalność kotwicy, ponowne uruchomienie = NOTICE ---------
DO $cr71$
DECLARE src text; anchor text; alt text; fn text;
BEGIN
  -- 4b) refresh_special_missions: generator per pigułka zamiast starej pętli jednego celu
  fn := 'public.refresh_special_missions()';
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR71:gen*/' IN src) > 0 THEN RAISE NOTICE 'CR71: refresh_special_missions already patched';
  ELSE
    anchor := 'WHILE open_count < target AND added < 3 AND tries < 15 LOOP';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR71: % — anchor % missing or not unique (send PROD_readonly_Q1_cr71.sql)', fn, 'gen'; END IF;
    src := replace(src, anchor,
      '/*CR71:gen*/ IF coalesce((SELECT (value#>>''{}'')::boolean FROM economy_config WHERE key = ''mission_class_enabled''), true) THEN '
      || 'PERFORM public.refresh_class_missions(); target := 0; END IF; ' || anchor);
    EXECUTE src;
  END IF;

  -- 5) get_mission_board: filtr pigułek po tierach floty + powód TIER + pole aircraft_class
  fn := 'public.get_mission_board()';
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR71:board*/' IN src) > 0 THEN RAISE NOTICE 'CR71: get_mission_board already patched';
  ELSE
    anchor := 'SELECT m.id, m.category, m.cargo_kg, m.passengers, m.origin_icao, m.destination_icao, m.distance_nm, o.lat, o.lon';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR71: % — anchor % missing or not unique (send PROD_readonly_Q1_cr71.sql)', fn, 'cand select'; END IF;
    src := replace(src, anchor, anchor || ', m.aircraft_class');

    anchor := 'WHERE m.status = ''OPEN'' AND m.expires_at > now()),';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR71: % — anchor % missing or not unique (send PROD_readonly_Q1_cr71.sql)', fn, 'cand where'; END IF;
    src := replace(src, anchor,
      'WHERE m.status = ''OPEN'' AND m.expires_at > now() /*CR71:board*/ '
      || 'AND (m.aircraft_class IS NULL OR NOT EXISTS (SELECT 1 FROM types) '
      ||   'OR EXISTS (SELECT 1 FROM types ty2 JOIN aircraft_types t2 ON t2.id = ty2.type_id WHERE public.mission_class_tier_ok(m.aircraft_class, t2.tier)))),');

    anchor := 'mission_type_block(ty.type_id, c.category, c.cargo_kg, c.passengers, c.destination_icao, c.distance_nm, bonus) AS blk';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR71: % — anchor % missing or not unique (send PROD_readonly_Q1_cr71.sql)', fn, 'mt blk'; END IF;
    src := replace(src, anchor,
      'CASE WHEN NOT public.mission_class_type_ok(c.aircraft_class, ty.type_id) THEN ''TIER'' ELSE '
      || replace(anchor, ' AS blk', '') || ' END AS blk');

    anchor := 'ARRAY[''RUNWAY_ORIGIN'', ''RUNWAY_DEST'', ''RANGE'', ''LOAD'']';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR71: % — anchor % missing or not unique (send PROD_readonly_Q1_cr71.sql)', fn, 'why order'; END IF;
    src := replace(src, anchor, 'ARRAY[''RUNWAY_ORIGIN'', ''RUNWAY_DEST'', ''RANGE'', ''LOAD'', ''TIER'']');

    anchor := '''fit_block'', b.fit_block)';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR71: % — anchor % missing or not unique (send PROD_readonly_Q1_cr71.sql)', fn, 'json'; END IF;
    src := replace(src, anchor, '''fit_block'', b.fit_block, ''aircraft_class'', b.aircraft_class)');
    EXECUTE src;
  END IF;

  -- 6) accept_special_mission: tylko samolot z zakresu pigułki (komunikat zanim CR-62 oceni ładunek / pas)
  fn := 'public.accept_special_mission(uuid)';
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR71:accept*/' IN src) > 0 THEN RAISE NOTICE 'CR71: accept_special_mission already patched';
  ELSE
    anchor := 'AND fa.location_icao = m.origin_icao AND fa.status = ''AVAILABLE'') s';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR71: % — anchor % missing or not unique (send PROD_readonly_Q1_cr71.sql)', fn, 'CR62 subquery'; END IF;
    src := replace(src, anchor,
      'AND fa.location_icao = m.origin_icao AND fa.status = ''AVAILABLE'' AND public.mission_class_type_ok(m.aircraft_class, fa.aircraft_type_id)) s');

    anchor := '/*CR62:accept*/';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR71: % — anchor % missing or not unique (send PROD_readonly_Q1_cr71.sql)', fn, 'CR62 marker'; END IF;
    src := replace(src, anchor,
      '/*CR71:accept*/ IF m.aircraft_class IS NOT NULL AND NOT EXISTS (SELECT 1 FROM fleet_aircraft fa JOIN companies c ON c.id = fa.company_id '
      || 'JOIN aircraft_types t ON t.id = fa.aircraft_type_id WHERE c.user_id = auth.uid() AND NOT c.is_personal AND fa.returned_at IS NULL '
      || 'AND fa.location_icao = m.origin_icao AND fa.status = ''AVAILABLE'' AND public.mission_class_tier_ok(m.aircraft_class, t.tier)) THEN '
      || 'RAISE EXCEPTION ''This mission is for % aircraft — you have none available at %'', '
      || 'CASE m.aircraft_class WHEN ''GA_T1_T3'' THEN ''General Aviation (T1-T3)'' WHEN ''BIZJET_T4'' THEN ''Bizjet (T4)'' '
      || 'WHEN ''REGIONAL_T5'' THEN ''Regional (T5)'' WHEN ''MEDIUM_T6'' THEN ''Medium Range (T6)'' WHEN ''LONGHAUL_T7'' THEN ''Long Haul (T7)'' '
      || 'WHEN ''CARGO_T2_T3'' THEN ''Cargo T2-T3'' WHEN ''CARGO_T4_T5'' THEN ''Cargo T4-T5'' ELSE ''Cargo T6-T7'' END, m.origin_icao; END IF; '
      || anchor);
    EXECUTE src;
  END IF;

  -- 7) flight_quote_cargo: misja leci samolotem z zakresu pigułki
  fn := 'public.flight_quote_cargo(uuid,text)';
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR71:quote*/' IN src) > 0 THEN RAISE NOTICE 'CR71: flight_quote_cargo already patched';
  ELSE
    anchor := 'IF NOT FOUND OR m.status<>''ACCEPTED'' THEN RAISE EXCEPTION ''Mission not accepted by you''; END IF;';
    alt    := 'IF NOT FOUND OR m.status <> ''ACCEPTED'' THEN RAISE EXCEPTION ''Mission not accepted by you''; END IF;';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN anchor := alt; END IF;
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR71: % — anchor % missing or not unique (send PROD_readonly_Q1_cr71.sql)', fn, 'mission accepted'; END IF;
    src := replace(src, anchor, anchor
      || ' /*CR71:quote*/ IF NOT public.mission_class_tier_ok(m.aircraft_class, t.tier) THEN '
      || 'RAISE EXCEPTION ''This mission must be flown by an aircraft of its class (T% is outside it)'', t.tier; END IF;');
    EXECUTE src;
  END IF;
END $cr71$;

-- 8) Backfill: misje OPEN sprzed CR-71 dostają pigułkę (przyjęte / ukończone / wygasłe zostają bez niej) -----------------------
UPDATE public.special_missions
   SET aircraft_class = public.mission_class_for(category, cargo_kg, passengers, destination_icao, distance_nm)
 WHERE status = 'OPEN' AND aircraft_class IS NULL;

COMMIT;

-- Weryfikacja (tylko odczyt):
--   SELECT position('/*CR71:gen*/'    IN pg_get_functiondef('public.refresh_special_missions()'::regprocedure)) > 0 AS gen,
--          position('/*CR71:board*/'  IN pg_get_functiondef('public.get_mission_board()'::regprocedure)) > 0        AS board,
--          position('/*CR71:accept*/' IN pg_get_functiondef('public.accept_special_mission(uuid)'::regprocedure)) > 0 AS accept,
--          position('/*CR71:quote*/'  IN pg_get_functiondef('public.flight_quote_cargo(uuid,text)'::regprocedure)) > 0 AS quote;
--   SELECT aircraft_class, status, count(*) FROM special_missions WHERE status IN ('OPEN','ACCEPTED') GROUP BY 1, 2 ORDER BY 1, 2;
--   -- pierwsze uzupełnienie tablicy (normalnie robi to pierwszy gracz, który ją otworzy):
--   SELECT public.refresh_class_missions();
