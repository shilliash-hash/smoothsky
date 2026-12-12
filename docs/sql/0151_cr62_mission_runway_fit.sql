-- 0151 · CR-62 Mission fit = load + range + runway (Community Board, /missions, accept, Local Ops spawner)
-- Ręczna, powtarzalna migracja (DEV → PROD). Jedna transakcja: jeśli którakolwiek kotwica nie pasuje, nic się nie zmienia.
-- Wymaga: 0132 (CR-50 get_mission_board / local_ops_spawn), 0089 (accept_special_mission), 0128 (flight_career_facts),
--         0150 (CR-61 runway_class_for + klucze gravel_kit_min_tier / unpaved_fallback_max_tier).
-- Decyzje Maćka (2026-12-12, wątek „Sprawdzaj pas przy doborze samolotu do misji”):
--   D1 liczy serwer (jedna reguła w SQL, klient jej nie powiela) · D2 misji niewykonalnych nie pokazujemy na tablicy
--   · D3 accept_special_mission sprawdza pas odbioru (start) i celu (lądowanie) + zasięg · D4 fallback T1–T3 (sąsiednie
--   utwardzone lotnisko) traktowany optymistycznie, wycena i tak go sprawdza · D5 spawner Local Ops dobiera lotniska pod
--   pas samolotu, który wylądował w hotspocie · D6 (override'y pasa w wycenie T1–T3) osobno, później.
-- Zakres:
--   1) mission_runway_ok(type, icao, landing) — ta sama reguła pasa co flight_quote_without_fobs (PROD po 0150):
--      start: longest_runway_ft ≥ min (NULL = OK); lądowanie: + CR-61 (T4+: żwir tylko z kitem i ≥ min × 1,1)
--      + „Unpaved runway — aircraft has no gravel kit” dla tieru > unpaved_fallback_max_tier. Fallback T1–T3 → OK (D4).
--   2) mission_type_block(type, misja…) — pierwszy powód odrzucenia typu: LOAD → RANGE → RUNWAY_DEST (NULL = pasuje).
--      Ładunek jak /missions (lib/missions.ts): cargo × (1 + bonus All-Cargo), freightery (CR-43) bez bonusu;
--      czarter: fotele ≥ PAX i luk ≥ bagaż.
--   3) get_mission_board: near_nm / near_registration = najbliższy samolot linii, który NAPRAWDĘ może wykonać misję
--      (ładunek, zasięg odcinka misji, pas celu, pas odbioru: start jeśli stoi na miejscu, lądowanie jeśli musi przelecieć);
--      nowe pole fit_block (LOAD / RANGE / RUNWAY_DEST / RUNWAY_ORIGIN, tylko gdy nic nie pasuje). Misje wykonalne
--      sortowane przed niewykonalnymi (limit 80 nie odcina już tych, które gracz może polecieć). Liczone raz na
--      (misja × typ floty), nie na samolot; bez nowych zapytań z przeglądarki.
--   4) accept_special_mission (kotwica /*CR62:accept*/): samolot na miejscu musi przejść te same testy + start z pasa odbioru.
--   5) local_ops_spawn (kotwice /*CR62:spawn*/): odbiór i cel muszą przyjąć typ samolotu z ostatniego lądowania ACARS
--      gracza (flight_career_facts.aircraft_type_id); brak typu = jak dotąd. Tylko nowe misje.
-- Nie zmienia: zamrożonych wycen, rozliczonych lotów, flight_quote_without_fobs, misji już przyjętych, Airlift / Relay, ACARS.
-- ROLLBACK: CREATE OR REPLACE z definicji zapisanych przed migracją (PROD_readonly_Q1_functions.sql → rollback/),
--   potem DROP FUNCTION public.mission_type_block(text,text,numeric,integer,text,numeric,numeric), public.mission_runway_ok(text,text,boolean).
BEGIN;

-- 0) Pre-check ------------------------------------------------------------------------------------------------------------
DO $$ BEGIN
  IF to_regprocedure('public.runway_class_for(text,integer)') IS NULL THEN RAISE EXCEPTION '0151 needs 0150 (CR-61) first'; END IF;
  IF to_regprocedure('public.get_mission_board()') IS NULL OR to_regprocedure('public.local_ops_spawn()') IS NULL
    THEN RAISE EXCEPTION '0151 needs 0132 (CR-50) first'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'flight_career_facts' AND column_name = 'aircraft_type_id')
    THEN RAISE EXCEPTION '0151 needs flight_career_facts.aircraft_type_id (0128)'; END IF;
END $$;

-- 1) Reguła pasa (lustro flight_quote_without_fobs) ---------------------------------------------------------------------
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
  IF a.longest_runway_ft IS NOT NULL AND a.longest_runway_ft < t.minimum_runway_ft THEN RETURN false; END IF;
  IF NOT p_landing THEN RETURN true; END IF;                    -- start ze żwiru nie blokuje odlotu (CR-61)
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

-- 2) Pierwszy powód, dla którego typ nie wykona misji (bez pasa odbioru — zależy od tego, gdzie stoi samolot) -----------
CREATE OR REPLACE FUNCTION public.mission_type_block(p_type text, p_category text, p_cargo_kg numeric, p_pax integer,
                                                     p_dest text, p_nm numeric, p_bonus numeric)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE t aircraft_types%ROWTYPE;
BEGIN
  SELECT * INTO t FROM aircraft_types WHERE id = p_type;
  IF NOT FOUND THEN RETURN 'LOAD'; END IF;
  IF p_category = 'CHARTER' THEN
    IF coalesce(t.pax, 0) < coalesce(p_pax, 0) OR coalesce(t.cargo_kg, 0) < coalesce(p_cargo_kg, 0) THEN RETURN 'LOAD'; END IF;
  ELSIF floor(coalesce(t.cargo_kg, 0) * (1 + CASE WHEN coalesce(t.is_freighter, false) THEN 0 ELSE coalesce(p_bonus, 0.5) END))
        < coalesce(p_cargo_kg, 0) THEN RETURN 'LOAD';
  END IF;
  IF coalesce(p_nm, 0) > t.range_nm THEN RETURN 'RANGE'; END IF;
  IF NOT mission_runway_ok(t.id, p_dest, true) THEN RETURN 'RUNWAY_DEST'; END IF;
  RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.mission_runway_ok(text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mission_type_block(text, text, numeric, integer, text, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mission_runway_ok(text, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.mission_type_block(text, text, numeric, integer, text, numeric, numeric) TO service_role;

-- 3) Tablica misji: najbliższy PASUJĄCY samolot + powód, gdy nic nie pasuje ------------------------------------------------
DO $$
DECLARE src text := pg_get_functiondef('public.get_mission_board()'::regprocedure);
BEGIN
  IF position('/*CR62:board*/' IN src) = 0
     AND (position('ORDER BY m.is_crisis DESC, n.near_nm ASC NULLS LAST, m.created_at DESC' IN src) = 0
          OR position('''near_nm'', b.near_nm, ''near_registration'', b.near_registration' IN src) = 0)
    THEN RAISE EXCEPTION 'CR62: get_mission_board differs from 0132 on this database — send its definition (Q1) first'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.get_mission_board() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $function$
DECLARE uid uuid := auth.uid(); lim int := least(200, greatest(10, local_ops_cfg('mission_board_open_limit', 80)::int)); rows jsonb;
        bonus numeric := coalesce((SELECT all_cargo_capacity_bonus FROM operating_rules LIMIT 1), 0.5);
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  -- Throttled refresh: the first caller after the interval takes the row lock and refreshes; others skip it.
  UPDATE mission_board_state SET refreshed_at = now()
   WHERE singleton AND refreshed_at < now() - make_interval(secs => local_ops_cfg('mission_board_refresh_seconds', 120)::double precision);
  IF FOUND THEN PERFORM refresh_special_missions(); END IF;

  /*CR62:board*/
  WITH fleet AS (
    SELECT fa.registration, fa.aircraft_type_id AS type_id, fa.location_icao, ap.lat, ap.lon
      FROM fleet_aircraft fa
      JOIN companies c ON c.id = fa.company_id AND c.user_id = uid AND NOT c.is_personal
      JOIN airports ap ON ap.icao = fa.location_icao
     WHERE fa.returned_at IS NULL),
  types AS (SELECT DISTINCT type_id FROM fleet),
  cand AS (
    SELECT m.id, m.category, m.cargo_kg, m.passengers, m.origin_icao, m.destination_icao, m.distance_nm, o.lat, o.lon
      FROM special_missions m JOIN airports o ON o.icao = m.origin_icao
     WHERE m.status = 'OPEN' AND m.expires_at > now()),
  -- one rule evaluation per (mission × aircraft type), never per aircraft
  mt AS MATERIALIZED (
    SELECT x.id, x.type_id, x.blk,
           CASE WHEN x.blk IS NULL THEN mission_runway_ok(x.type_id, x.origin_icao, true)  END AS land_ok,
           CASE WHEN x.blk IS NULL THEN mission_runway_ok(x.type_id, x.origin_icao, false) END AS dep_ok
      FROM (SELECT c.id, c.origin_icao, ty.type_id,
                   mission_type_block(ty.type_id, c.category, c.cargo_kg, c.passengers, c.destination_icao, c.distance_nm, bonus) AS blk
              FROM cand c CROSS JOIN types ty) x),
  per_ac AS (
    SELECT c.id, f.registration, round(local_ops_nm(f.lat, f.lon, c.lat, c.lon)) AS nm,
           CASE WHEN mt.blk IS NOT NULL THEN mt.blk
                WHEN f.location_icao = c.origin_icao THEN CASE WHEN mt.dep_ok THEN NULL ELSE 'RUNWAY_ORIGIN' END
                WHEN mt.land_ok THEN NULL ELSE 'RUNWAY_ORIGIN' END AS blk
      FROM cand c JOIN mt ON mt.id = c.id JOIN fleet f ON f.type_id = mt.type_id),
  fit AS (SELECT DISTINCT ON (id) id, nm AS near_nm, registration AS near_registration
            FROM per_ac WHERE blk IS NULL ORDER BY id, nm, registration),
  -- the furthest stage any aircraft reached: runway at origin > runway at destination > range > load
  why AS (SELECT DISTINCT ON (id) id, blk
            FROM per_ac WHERE blk IS NOT NULL
           ORDER BY id, array_position(ARRAY['RUNWAY_ORIGIN', 'RUNWAY_DEST', 'RANGE', 'LOAD'], blk)),
  open_rows AS (
    SELECT m.*, fit.near_nm, fit.near_registration, CASE WHEN fit.id IS NULL THEN why.blk END AS fit_block
      FROM special_missions m
      JOIN cand c ON c.id = m.id
      LEFT JOIN fit ON fit.id = m.id
      LEFT JOIN why ON why.id = m.id
     ORDER BY m.is_crisis DESC, (fit.id IS NULL), fit.near_nm ASC NULLS LAST, m.created_at DESC
     LIMIT lim),
  mine AS (
    (SELECT m.*, NULL::numeric AS near_nm, NULL::text AS near_registration, NULL::text AS fit_block
       FROM special_missions m WHERE m.accepted_by = uid AND m.status = 'ACCEPTED')
    UNION ALL
    (SELECT m.*, NULL::numeric, NULL::text, NULL::text
       FROM special_missions m WHERE m.accepted_by = uid AND m.status = 'COMPLETED'
      ORDER BY m.completed_at DESC NULLS LAST LIMIT 10)),
  board AS (SELECT * FROM open_rows UNION ALL SELECT * FROM mine)
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id, 'category', b.category, 'status', b.status,
           'origin_icao', b.origin_icao, 'destination_icao', b.destination_icao, 'distance_nm', b.distance_nm,
           'cargo_kg', b.cargo_kg, 'passengers', b.passengers, 'payout', b.payout, 'deadline_hours', b.deadline_hours,
           'expires_at', b.expires_at, 'deadline_at', b.deadline_at, 'accepted_by', b.accepted_by, 'flight_id', b.flight_id,
           'final_payout', b.final_payout, 'delivered_late', b.delivered_late,
           'is_crisis', b.is_crisis, 'crisis_tag', b.crisis_tag,
           'is_local', b.local_template_id IS NOT NULL, 'local_title', b.local_title, 'local_story', b.local_story,
           'near_nm', b.near_nm, 'near_registration', b.near_registration, 'fit_block', b.fit_block)), '[]'::jsonb)
    INTO rows FROM board b;
  RETURN jsonb_build_object('missions', rows, 'server_time', floor(extract(epoch FROM clock_timestamp()) * 1000));
END $function$;
REVOKE ALL ON FUNCTION public.get_mission_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_mission_board() TO authenticated, service_role;

-- 4) Akceptacja: samolot na miejscu musi wystartować z odbioru i wylądować u celu --------------------------------------------
DO $$
DECLARE src text; anchor text; fn text := 'public.accept_special_mission(uuid)';
BEGIN
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR62:accept*/' IN src) > 0 THEN
    RAISE NOTICE 'CR62: accept_special_mission already patched';
  ELSE
    anchor := 'DECLARE m special_missions%ROWTYPE;';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR62: accept declare anchor missing or not unique'; END IF;
    src := replace(src, anchor, anchor || ' cr62 text; cr62_reg text;');

    anchor := 'UPDATE special_missions SET status=''ACCEPTED''';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR62: accept update anchor missing or not unique'; END IF;
    src := replace(src, anchor,
      '/*CR62:accept*/ '
      || 'SELECT s.b, s.reg INTO cr62, cr62_reg FROM ('
      ||   'SELECT fa.registration AS reg, coalesce(public.mission_type_block(fa.aircraft_type_id, m.category, m.cargo_kg, m.passengers, m.destination_icao, m.distance_nm, '
      ||     'coalesce((SELECT r.all_cargo_capacity_bonus FROM operating_rules r LIMIT 1), 0.5)), '
      ||     'CASE WHEN public.mission_runway_ok(fa.aircraft_type_id, m.origin_icao, false) THEN NULL ELSE ''RUNWAY_ORIGIN'' END) AS b '
      ||   'FROM fleet_aircraft fa JOIN companies c ON c.id = fa.company_id '
      ||   'WHERE c.user_id = auth.uid() AND NOT c.is_personal AND fa.returned_at IS NULL '
      ||     'AND fa.location_icao = m.origin_icao AND fa.status = ''AVAILABLE'') s '
      || 'ORDER BY s.b IS NOT NULL, array_position(ARRAY[''RUNWAY_ORIGIN'',''RUNWAY_DEST'',''RANGE'',''LOAD''], s.b), s.reg LIMIT 1; '
      || 'IF cr62 = ''RUNWAY_DEST'' THEN RAISE EXCEPTION ''Destination runway at % is too short for % — this mission cannot be flown with it'', m.destination_icao, cr62_reg; '
      || 'ELSIF cr62 = ''RUNWAY_ORIGIN'' THEN RAISE EXCEPTION ''Runway at % is too short for % to depart'', m.origin_icao, cr62_reg; '
      || 'ELSIF cr62 = ''RANGE'' THEN RAISE EXCEPTION ''Mission distance (% NM) is beyond the range of %'', round(m.distance_nm), cr62_reg; '
      || 'ELSIF cr62 = ''LOAD'' THEN RAISE EXCEPTION ''No available aircraft at % can carry this load (dedicated freighters fly catalogue capacity)'', m.origin_icao; '
      || 'END IF; '
      || anchor);
    EXECUTE src;
  END IF;
END $$;

-- 5) Spawner Local Ops: lotniska, które przyjmą samolot z hotspotu --------------------------------------------------------
DO $$
DECLARE src text; anchor text; fn text := 'public.local_ops_spawn()';
BEGIN
  src := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR62:spawn*/' IN src) > 0 THEN
    RAISE NOTICE 'CR62: local_ops_spawn already patched';
  ELSE
    anchor := 'SELECT DISTINCT ON (c.user_id) c.user_id, c.id AS company_id, c.home_base_icao, f.dest_icao, a.lat, a.lon';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR62: spawn hotspot anchor missing or not unique'; END IF;
    src := replace(src, anchor, anchor || ', f.aircraft_type_id AS cr62_type /*CR62:spawn*/');

    anchor := 'AND a.size <= t.origin_size_max AND coalesce(a.longest_runway_ft, 0) >= t.min_rwy_ft';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR62: spawn origin anchor missing or not unique'; END IF;
    src := replace(src, anchor, anchor || ' AND (h.cr62_type IS NULL OR public.mission_runway_ok(h.cr62_type, a.icao, true))');

    anchor := 'AND b.size >= t.dest_size_min AND coalesce(b.longest_runway_ft, 0) >= t.min_rwy_ft';
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR62: spawn destination anchor missing or not unique'; END IF;
    src := replace(src, anchor, anchor || ' AND (h.cr62_type IS NULL OR public.mission_runway_ok(h.cr62_type, b.icao, true))');
    EXECUTE src;
  END IF;
END $$;

COMMIT;

-- Weryfikacja (tylko odczyt):
--   SELECT position('/*CR62:board*/'  IN pg_get_functiondef('public.get_mission_board()'::regprocedure)) > 0      AS cr62_board,
--          position('/*CR62:accept*/' IN pg_get_functiondef('public.accept_special_mission(uuid)'::regprocedure)) > 0 AS cr62_accept,
--          position('/*CR62:spawn*/'  IN pg_get_functiondef('public.local_ops_spawn()'::regprocedure)) > 0       AS cr62_spawn;
--   -- przykład z wątku: LN-VAF na EGPK, misja EGPG → EGQL
--   SELECT t.id, t.minimum_runway_ft, a.longest_runway_ft,
--          public.mission_runway_ok(t.id, 'EGPG', true) AS egpg_landing_ok
--     FROM fleet_aircraft fa JOIN aircraft_types t ON t.id = fa.aircraft_type_id JOIN airports a ON a.icao = 'EGPG'
--    WHERE fa.registration = 'LN-VAF';
