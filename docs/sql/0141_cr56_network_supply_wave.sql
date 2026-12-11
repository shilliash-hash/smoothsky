-- 0141 · CR-56 Globalna fala popytu + wpływ kryzysów CR-47 na ruch + ujednolicenie development_level
-- Ręczna, powtarzalna migracja (PROD, Supabase SQL Editor). Jedna transakcja: brak którejkolwiek kotwicy = RAISE, nic się nie zmienia.
-- Wymaga: 0084 (saturation), 0126 (world_events), 0133 (Airlift), 0139 (CR-55: /*CR55:quote*/ w flight_quote_without_fobs).
-- Po ponownym uruchomieniu 0084 lub 0139 (nadpisują wycenę) uruchom 0141 jeszcze raz.
--
-- Decyzje Maćka (11.12.2026, raport audits/cr56-supply-wave-2026-12-11, sekcje 10–11):
--   * Fala działa na OBŁOŻENIE lotu (dfac PAX i saturation.cargo.factor), nie na pojemność pul. Pule, refill i burnout bez zmian.
--   * Deterministyczna sinusoida (tydzień + „sezon”), czytelna i planowalna. Bez członu „aktywni gracze”.
--   * Cargo i freightery reagują słabiej: W_cargo = 1 − supply_cargo_weight × (1 − W).
--   * Kryzysy CR-47: strefy (promień, rdzeń, siła per rodzaj/tier), globalna kara (suma, sufit), trasy przez pył wulkaniczny.
--     Bez blokady dispatchu, tylko popyt + ostrzeżenie w Dispatch. Override admina per zdarzenie (impact_level 0–3).
--   * Airlift (lot z/do lotniska strefy aktywnego Airliftu), misje i transze relay: CAŁKOWICIE bez kar (W = 1, kryzys = 1).
--   * development_level = 1 dla wszystkich lotnisk (kopia w airports_dev_level_backup_0141), BEZ kompensacji paliwa.
--
-- Co robi:
--   1) economy_config: supply_* i crisis_impact_* (zakresy pilnowane CHECK supply_config_bounds).
--   2) world_events.impact_level (override admina), indeks pod strefy w odbudowie.
--   3) development_level → 1 (z kopią; drugi przebieg nic nie zmienia).
--   4) Funkcje: supply_wave_at, gc_segment_distance_nm, crisis_impact_strength, supply_terms, get_supply_zones, crisis_set_impact.
--   5) Wycena (flight_quote_without_fobs): quote.supply (zamrażane z estimate), dfac × pax_mult, saturation.cargo.factor × cargo_mult
--      (freighter, belly cargo i coop czytają ten sam czynnik). Kotwice /*CR56:*/.
-- Nie zmienia: pul pasażerów/cargo/freighterów ani ich funkcji, rozliczonych lotów, zamrożonych wycen, settle_flight, ledgera, ACARS, misji.
-- Nie dodaje crona ani tabel stanu: W(t) to wzór od czasu, kryzysy czytane z ≤ kilku wierszy world_events.
--
-- Wyłączniki bez cofania kodu:
--   UPDATE economy_config SET value='false' WHERE key='supply_enabled';          -- fala = 1 (kryzysy dalej działają)
--   UPDATE economy_config SET value='false' WHERE key='crisis_impact_enabled';   -- kryzysy = 1
-- Rollback (pełny):
--   flight_quote_without_fobs: uruchomić definicję sprzed 0141 zapisaną z PROD 11.12.2026
--   (audits/cr56-supply-wave-2026-12-11/rollback/flight_quote_without_fobs_PRE_0141_2026-12-11.csv),
--   GRANT EXECUTE ON FUNCTION public.radar_airport_metrics() TO authenticated;   -- tylko jeśli D13 ma być cofnięte
--   UPDATE airports a SET development_level=b.development_level FROM airports_dev_level_backup_0141 b WHERE b.icao=a.icao;
--   ALTER TABLE economy_config DROP CONSTRAINT supply_config_bounds;
--   DELETE FROM economy_config WHERE key LIKE 'supply\_%' OR key LIKE 'crisis\_impact\_%';

BEGIN;

-- 1) Ustawienia --------------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('supply_enabled',              'true',  'CR-56: global demand wave on new quotes (load factor). Off = W 1.'),
 ('supply_base',                 '0.93',  'CR-56: wave centre (mean load multiplier before the sine terms).'),
 ('supply_amp_week',             '0.05',  'CR-56: amplitude of the weekly sine (fraction of base).'),
 ('supply_period_week_days',     '7',     'CR-56: period of the short sine (days).'),
 ('supply_amp_season',           '0.07',  'CR-56: amplitude of the seasonal sine (fraction of base).'),
 ('supply_period_season_days',   '29',    'CR-56: period of the long sine (days).'),
 ('supply_min',                  '0.5',   'CR-56: lower clamp of the wave.'),
 ('supply_max',                  '1',     'CR-56: upper clamp of the wave (1 = never above today''s demand).'),
 ('supply_cargo_weight',         '0.6',   'CR-56: cargo/freighter sensitivity: W_cargo = 1 - weight x (1 - W).'),
 ('crisis_impact_enabled',       'true',  'CR-56: CR-47 crisis zones lower demand on new quotes.'),
 ('crisis_impact_global_cap',    '0.10',  'CR-56: maximum total network-wide crisis penalty.'),
 ('crisis_impact_ramp_in_hours', '6',     'CR-56: hours from event creation to full strength.'),
 ('crisis_impact_recovery_hours','72',    'CR-56: hours after the event ENDED until demand is back to normal.'),
 ('crisis_impact_core_pct',      '0.4',   'CR-56: core radius as a fraction of the zone radius (full strength inside).'),
 ('crisis_impact_ash_route_factor','0.6', 'CR-56: demand on routes whose great circle crosses a volcanic ash core.'),
 ('crisis_impact_floor',         '0.05',  'CR-56: lowest local demand factor (never zero).'),
 ('crisis_impact_kinds', '{"VOLCANO":{"radius":[250,250,250],"out":[0.15,0.15,0.15],"in":[0.15,0.15,0.15],"cargo":[0.15,0.15,0.15],"global":[0.04,0.04,0.04],"ash":true},"EARTHQUAKE":{"radius":[60,120,200],"out":[1,1,1],"in":[0.7,0.5,0.3],"cargo":[1,1,1],"global":[0,0,0.015],"ash":false},"STORM":{"radius":[150,150,250],"out":[0.5,0.5,0.3],"in":[0.5,0.5,0.3],"cargo":[0.5,0.5,0.3],"global":[0,0,0.015],"ash":false},"WILDFIRE":{"radius":[40,40,40],"out":[1,1,1],"in":[0.8,0.8,0.8],"cargo":[1,1,1],"global":[0,0,0],"ash":false},"FLOOD":{"radius":[80,80,80],"out":[1,1,1],"in":[0.7,0.7,0.7],"cargo":[1,1,1],"global":[0,0,0],"ash":false}}',
  'CR-56: crisis zone per kind, arrays per tier 1-3: radius NM, factor at the core for departures (out), arrivals (in), cargo, network-wide penalty (global); ash = routes across the core are penalised.')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.supply_kinds_ok(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT jsonb_typeof(p) = 'object'
     AND (SELECT bool_and(p ? k) FROM unnest(ARRAY['VOLCANO','EARTHQUAKE','STORM','WILDFIRE','FLOOD']) k)
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_each(p) e
        WHERE jsonb_typeof(e.value) <> 'object'
           OR jsonb_typeof(e.value->'ash') IS DISTINCT FROM 'boolean'
           OR EXISTS (SELECT 1 FROM unnest(ARRAY['radius','out','in','cargo','global']) f
                       WHERE jsonb_typeof(e.value->f) IS DISTINCT FROM 'array' OR jsonb_array_length(e.value->f) <> 3
                          OR EXISTS (SELECT 1 FROM jsonb_array_elements(e.value->f) x
                                      WHERE jsonb_typeof(x) <> 'number'
                                         OR (x #>> '{}')::numeric < 0
                                         OR (x #>> '{}')::numeric > CASE f WHEN 'radius' THEN 1500 WHEN 'global' THEN 0.2 ELSE 1 END))) $$;

CREATE OR REPLACE FUNCTION public.supply_config_ok(p_key text, p_value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE
    WHEN p_key NOT LIKE 'supply\_%' AND p_key NOT LIKE 'crisis\_impact\_%' THEN true
    WHEN p_key IN ('supply_enabled','crisis_impact_enabled') THEN jsonb_typeof(p_value) = 'boolean'
    WHEN p_key = 'crisis_impact_kinds' THEN public.supply_kinds_ok(p_value)
    WHEN jsonb_typeof(p_value) <> 'number' THEN false
    ELSE (p_value #>> '{}')::numeric BETWEEN
      CASE WHEN p_key IN ('supply_base','supply_min','supply_max') THEN 0.1
           WHEN p_key IN ('supply_period_week_days','supply_period_season_days') THEN 1
           WHEN p_key = 'crisis_impact_floor' THEN 0.01
           ELSE 0 END
    AND
      CASE WHEN p_key IN ('supply_base','supply_min','supply_max','supply_cargo_weight','crisis_impact_core_pct',
                          'crisis_impact_ash_route_factor','crisis_impact_floor') THEN 1
           WHEN p_key IN ('supply_amp_week','supply_amp_season') THEN 0.3
           WHEN p_key IN ('supply_period_week_days','supply_period_season_days') THEN 365
           WHEN p_key = 'crisis_impact_global_cap' THEN 0.3
           WHEN p_key IN ('crisis_impact_ramp_in_hours','crisis_impact_recovery_hours') THEN 336
           ELSE 0 END
  END $$;

DO $bounds$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'supply_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT supply_config_bounds CHECK (public.supply_config_ok(key, value));
  END IF;
END $bounds$;

-- 2) world_events: override admina + indeks pod strefy (ACTIVE i niedawno ENDED) -------------------------------------------------
ALTER TABLE public.world_events ADD COLUMN IF NOT EXISTS impact_level smallint;
DO $lvl$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'world_events_impact_level_check') THEN
    ALTER TABLE public.world_events ADD CONSTRAINT world_events_impact_level_check CHECK (impact_level BETWEEN 0 AND 3);
  END IF;
END $lvl$;
CREATE INDEX IF NOT EXISTS world_events_impact_idx ON public.world_events (updated_at DESC) WHERE status IN ('ACTIVE','ENDED');

-- 3) development_level = 1 wszędzie (kopia przed zmianą; drugi przebieg nic nie robi) ------------------------------------------
CREATE TABLE IF NOT EXISTS public.airports_dev_level_backup_0141 (
  icao text PRIMARY KEY,
  development_level integer NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.airports_dev_level_backup_0141 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.airports_dev_level_backup_0141 FROM PUBLIC, anon, authenticated;
INSERT INTO public.airports_dev_level_backup_0141 (icao, development_level)
SELECT icao, development_level FROM public.airports WHERE development_level <> 1
ON CONFLICT (icao) DO NOTHING;
UPDATE public.airports SET development_level = 1 WHERE development_level <> 1;

-- 4) Funkcje -------------------------------------------------------------------------------------------------------------------
-- Fala W(t) przed kryzysami. Czysta funkcja czasu i ustawień: ta sama formuła działa w przeglądarce (prognoza w UI).
CREATE OR REPLACE FUNCTION public.supply_wave_at(p_at timestamptz, p_rules jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  WITH c AS (SELECT
      extract(epoch FROM p_at)::double precision / 86400.0 AS d,
      coalesce((p_rules->>'supply_base')::double precision, 1) AS base,
      coalesce((p_rules->>'supply_amp_week')::double precision, 0) AS a1,
      greatest(1, coalesce((p_rules->>'supply_period_week_days')::double precision, 7)) AS p1,
      coalesce((p_rules->>'supply_amp_season')::double precision, 0) AS a2,
      greatest(1, coalesce((p_rules->>'supply_period_season_days')::double precision, 29)) AS p2,
      coalesce((p_rules->>'supply_min')::numeric, 0.1) AS lo,
      coalesce((p_rules->>'supply_max')::numeric, 1) AS hi)
  SELECT CASE WHEN coalesce((p_rules->>'supply_enabled')::boolean, false) THEN
           round(least(hi, greatest(lo, (base * (1 + a1 * sin(2 * pi() * d / p1) + a2 * sin(2 * pi() * d / p2 + 1.3)))::numeric)), 4)
         ELSE 1 END
    FROM c $$;

-- Najmniejsza odległość (NM) punktu P od odcinka ortodromy A→B (cross-track / along-track).
CREATE OR REPLACE FUNCTION public.gc_segment_distance_nm(a_lat double precision, a_lon double precision, b_lat double precision,
  b_lon double precision, p_lat double precision, p_lon double precision) RETURNS double precision
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE r double precision := 3440.065; d13 double precision; d12 double precision; t13 double precision; t12 double precision;
  xt double precision; at double precision;
BEGIN
  d13 := public.airport_distance_nm(a_lat, a_lon, p_lat, p_lon) / r;
  d12 := public.airport_distance_nm(a_lat, a_lon, b_lat, b_lon) / r;
  IF d12 < 1e-9 THEN RETURN d13 * r; END IF;
  t13 := atan2(sin(radians(p_lon - a_lon)) * cos(radians(p_lat)),
               cos(radians(a_lat)) * sin(radians(p_lat)) - sin(radians(a_lat)) * cos(radians(p_lat)) * cos(radians(p_lon - a_lon)));
  t12 := atan2(sin(radians(b_lon - a_lon)) * cos(radians(b_lat)),
               cos(radians(a_lat)) * sin(radians(b_lat)) - sin(radians(a_lat)) * cos(radians(b_lat)) * cos(radians(b_lon - a_lon)));
  xt := asin(least(1, greatest(-1, sin(d13) * sin(t13 - t12))));
  at := acos(least(1, greatest(-1, cos(d13) / greatest(1e-12, cos(xt)))));
  IF cos(t13 - t12) < 0 THEN at := -at; END IF;
  IF at <= 0 OR at >= d12 THEN
    RETURN least(d13 * r, public.airport_distance_nm(b_lat, b_lon, p_lat, p_lon));
  END IF;
  RETURN abs(xt) * r;
END $$;

-- Siła zdarzenia w chwili p_at (0..1.5): narost od utworzenia, pełna siła gdy ACTIVE, wygaszanie po ENDED, HIDDEN/SKIPPED = 0.
CREATE OR REPLACE FUNCTION public.crisis_impact_strength(p_status text, p_created timestamptz, p_updated timestamptz,
  p_level smallint, p_rules jsonb, p_at timestamptz) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT round(CASE coalesce(p_level, 2) WHEN 0 THEN 0 WHEN 1 THEN 0.5 WHEN 3 THEN 1.5 ELSE 1 END
    * CASE
        WHEN p_status = 'ACTIVE' THEN
          least(1, greatest(0, extract(epoch FROM p_at - p_created) / 3600.0
                               / greatest(0.01, coalesce((p_rules->>'crisis_impact_ramp_in_hours')::numeric, 6))))
        WHEN p_status = 'ENDED' THEN
          greatest(0, 1 - extract(epoch FROM p_at - p_updated) / 3600.0
                          / greatest(0.01, coalesce((p_rules->>'crisis_impact_recovery_hours')::numeric, 72)))
        ELSE 0 END, 4) $$;

-- Czynnik lokalny strefy: f w rdzeniu, liniowo do 1 na krawędzi, siła s skaluje deficyt, podłoga crisis_impact_floor.
CREATE OR REPLACE FUNCTION public.crisis_zone_factor(p_dist double precision, p_radius numeric, p_core_pct numeric,
  p_core_factor numeric, p_strength numeric, p_floor numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN p_radius <= 0 OR p_dist IS NULL OR p_dist >= p_radius OR p_strength <= 0 OR p_core_factor >= 1 THEN 1
    ELSE greatest(p_floor, 1 - p_strength * (1 - p_core_factor)
         * CASE WHEN p_dist <= p_radius * p_core_pct THEN 1
                ELSE (p_radius - p_dist) / greatest(0.001, p_radius * (1 - p_core_pct)) END)
  END $$;

-- Wszystkie składowe CR-56 dla jednej wyceny. p_neutral = misja / noga relay → wszystko 1.
CREATE OR REPLACE FUNCTION public.supply_terms(p_origin text, p_destination text, p_rules jsonb, p_neutral boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  o airports%ROWTYPE; d airports%ROWTYPE; ev record; k jsonb; ti int; s numeric;
  wave numeric; glob numeric := 0; cap numeric; cw numeric; core_pct numeric; flo numeric; ash_f numeric;
  out_o numeric := 1; in_d numeric := 1; cargo_od numeric := 1; route numeric := 1; f numeric;
  dist_o double precision; dist_d double precision; dist_r double precision; rad numeric;
  hits jsonb := '[]'::jsonb; crisis_on boolean; w numeric; w_cargo numeric; local_pax numeric; local_cargo numeric;
BEGIN
  IF p_neutral THEN
    RETURN jsonb_build_object('wave', 1, 'crisis_global', 1, 'pax_mult', 1, 'cargo_mult', 1, 'exempt', 'MISSION', 'zones', hits);
  END IF;
  IF EXISTS (SELECT 1 FROM crisis_airlift_zone_airports z JOIN crisis_airlifts c ON c.id = z.airlift_id AND c.status = 'ACTIVE'
              WHERE z.icao IN (p_origin, p_destination)) THEN
    RETURN jsonb_build_object('wave', 1, 'crisis_global', 1, 'pax_mult', 1, 'cargo_mult', 1, 'exempt', 'AIRLIFT', 'zones', hits);
  END IF;

  wave := public.supply_wave_at(now(), p_rules);
  crisis_on := coalesce((p_rules->>'crisis_impact_enabled')::boolean, false);
  IF crisis_on THEN
    SELECT * INTO o FROM airports WHERE icao = p_origin;
    SELECT * INTO d FROM airports WHERE icao = p_destination;
    core_pct := coalesce((p_rules->>'crisis_impact_core_pct')::numeric, 0.4);
    flo := coalesce((p_rules->>'crisis_impact_floor')::numeric, 0.05);
    ash_f := coalesce((p_rules->>'crisis_impact_ash_route_factor')::numeric, 0.6);
    FOR ev IN
      SELECT w.id, w.kind, w.tier, w.title, w.lat, w.lon, w.status, w.created_at, w.updated_at, w.impact_level
        FROM world_events w
       WHERE w.status IN ('ACTIVE','ENDED')
         AND w.updated_at > now() - make_interval(hours => greatest(1, coalesce((p_rules->>'crisis_impact_recovery_hours')::int, 72)))
                               - make_interval(days => 60)
    LOOP
      s := public.crisis_impact_strength(ev.status, ev.created_at, ev.updated_at, ev.impact_level, p_rules, now());
      CONTINUE WHEN s <= 0;
      k := p_rules->'crisis_impact_kinds'->ev.kind;
      CONTINUE WHEN k IS NULL;
      ti := least(3, greatest(1, coalesce(ev.tier, 1))) - 1;
      glob := glob + s * coalesce((k->'global'->>ti)::numeric, 0);
      rad := coalesce((k->'radius'->>ti)::numeric, 0);
      CONTINUE WHEN rad <= 0 OR o.icao IS NULL OR d.icao IS NULL;
      dist_o := public.airport_distance_nm(o.lat, o.lon, ev.lat, ev.lon);
      dist_d := public.airport_distance_nm(d.lat, d.lon, ev.lat, ev.lon);
      IF dist_o < rad THEN
        f := public.crisis_zone_factor(dist_o, rad, core_pct, (k->'out'->>ti)::numeric, s, flo);
        out_o := least(out_o, f);
        cargo_od := least(cargo_od, public.crisis_zone_factor(dist_o, rad, core_pct, (k->'cargo'->>ti)::numeric, s, flo));
        hits := hits || jsonb_build_object('id', ev.id, 'kind', ev.kind, 'title', ev.title, 'where', 'ORIGIN', 'factor', f,
                                           'distance_nm', round(dist_o::numeric));
      END IF;
      IF dist_d < rad THEN
        f := public.crisis_zone_factor(dist_d, rad, core_pct, (k->'in'->>ti)::numeric, s, flo);
        in_d := least(in_d, f);
        cargo_od := least(cargo_od, public.crisis_zone_factor(dist_d, rad, core_pct, (k->'cargo'->>ti)::numeric, s, flo));
        hits := hits || jsonb_build_object('id', ev.id, 'kind', ev.kind, 'title', ev.title, 'where', 'DESTINATION', 'factor', f,
                                           'distance_nm', round(dist_d::numeric));
      END IF;
      -- Trasa przez rdzeń pyłu (tylko gdy żaden koniec nie leży w rdzeniu: wtedy działa już czynnik końca).
      IF coalesce((k->>'ash')::boolean, false) AND dist_o > rad * core_pct AND dist_d > rad * core_pct THEN
        dist_r := public.gc_segment_distance_nm(o.lat, o.lon, d.lat, d.lon, ev.lat, ev.lon);
        IF dist_r <= rad * core_pct THEN
          f := greatest(flo, 1 - s * (1 - ash_f));
          route := least(route, f);
          hits := hits || jsonb_build_object('id', ev.id, 'kind', ev.kind, 'title', ev.title, 'where', 'ROUTE', 'factor', f,
                                             'distance_nm', round(dist_r::numeric));
        END IF;
      END IF;
    END LOOP;
  END IF;

  cap := coalesce((p_rules->>'crisis_impact_global_cap')::numeric, 0.10);
  glob := least(cap, glob);
  w := round(wave * (1 - glob), 4);
  cw := coalesce((p_rules->>'supply_cargo_weight')::numeric, 0.6);
  w_cargo := round(1 - cw * (1 - w), 4);
  local_pax := least(out_o, in_d, route);
  local_cargo := least(cargo_od, route);
  RETURN jsonb_build_object(
    'wave', wave, 'crisis_global', round(1 - glob, 4), 'w', w, 'w_cargo', w_cargo,
    'origin_factor', round(out_o, 4), 'destination_factor', round(in_d, 4), 'route_factor', round(route, 4),
    'cargo_zone_factor', round(cargo_od, 4),
    'pax_mult', round(w * local_pax, 4), 'cargo_mult', round(w_cargo * local_cargo, 4),
    'zones', hits);
END $$;
REVOKE ALL ON FUNCTION public.supply_terms(text, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;

-- Strefy dla UI (Radar, Dispatch, BREAKING): ≤ kilka wierszy, cache 30 min po stronie klienta, bez pollingu.
CREATE OR REPLACE FUNCTION public.get_supply_zones() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb; zones jsonb := '[]'::jsonb; ev record; k jsonb; ti int; s numeric; glob numeric := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501'; END IF;
  SELECT jsonb_object_agg(key, value) INTO r FROM economy_config WHERE key LIKE 'supply\_%' OR key LIKE 'crisis\_impact\_%';
  IF coalesce((r->>'crisis_impact_enabled')::boolean, false) THEN
    FOR ev IN SELECT w.id, w.kind, w.tier, w.title, w.headline, w.lat, w.lon, w.status, w.created_at, w.updated_at, w.impact_level
                FROM world_events w
               WHERE w.status IN ('ACTIVE','ENDED') AND w.updated_at > now() - interval '60 days'
               ORDER BY w.created_at DESC LOOP
      s := public.crisis_impact_strength(ev.status, ev.created_at, ev.updated_at, ev.impact_level, r, now());
      CONTINUE WHEN s <= 0;
      k := r->'crisis_impact_kinds'->ev.kind;
      CONTINUE WHEN k IS NULL;
      ti := least(3, greatest(1, coalesce(ev.tier, 1))) - 1;
      glob := glob + s * coalesce((k->'global'->>ti)::numeric, 0);
      zones := zones || jsonb_build_object(
        'id', ev.id, 'kind', ev.kind, 'tier', ev.tier, 'title', ev.title, 'headline', ev.headline, 'status', ev.status,
        'lat', round(ev.lat::numeric, 3), 'lon', round(ev.lon::numeric, 3),
        'radius_nm', (k->'radius'->>ti)::numeric,
        'core_nm', round((k->'radius'->>ti)::numeric * coalesce((r->>'crisis_impact_core_pct')::numeric, 0.4)),
        'strength', s,
        'out', (k->'out'->>ti)::numeric, 'in', (k->'in'->>ti)::numeric, 'cargo', (k->'cargo'->>ti)::numeric,
        'ash', coalesce((k->>'ash')::boolean, false),
        'ash_route', CASE WHEN coalesce((k->>'ash')::boolean, false)
                          THEN round(greatest(coalesce((r->>'crisis_impact_floor')::numeric, 0.05),
                                     1 - s * (1 - coalesce((r->>'crisis_impact_ash_route_factor')::numeric, 0.6))), 4) END,
        'global', round(s * coalesce((k->'global'->>ti)::numeric, 0), 4));
    END LOOP;
  END IF;
  RETURN jsonb_build_object('as_of', now(),
    'wave', public.supply_wave_at(now(), r),
    'crisis_global', round(1 - least(coalesce((r->>'crisis_impact_global_cap')::numeric, 0.10), glob), 4),
    'zones', zones);
END $$;
REVOKE ALL ON FUNCTION public.get_supply_zones() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_supply_zones() TO authenticated;

-- Admin: siła wpływu zdarzenia (EONET nie podaje siły erupcji). NULL = domyślnie (2), 0 = bez wpływu, 1 = połowa, 3 = ×1,5.
CREATE OR REPLACE FUNCTION public.crisis_set_impact(p_id uuid, p_level smallint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_level IS NOT NULL AND p_level NOT BETWEEN 0 AND 3 THEN RAISE EXCEPTION 'Impact level must be 0-3'; END IF;
  -- updated_at celowo bez zmian: od niego liczy się odbudowa po ENDED.
  UPDATE world_events SET impact_level = p_level WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Event not found'; END IF;
  RETURN jsonb_build_object('id', p_id, 'impact_level', p_level);
END $$;
REVOKE ALL ON FUNCTION public.crisis_set_impact(uuid, smallint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crisis_set_impact(uuid, smallint) TO authenticated;

-- Admin: lista zdarzeń z 14 dni do panelu „Supply wave” (bez danych graczy).
CREATE OR REPLACE FUNCTION public.admin_crisis_impacts() RETURNS TABLE(id uuid, kind text, tier smallint, title text, status text,
  created_at timestamptz, updated_at timestamptz, impact_level smallint, strength numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  SELECT jsonb_object_agg(key, value) INTO r FROM economy_config WHERE key LIKE 'crisis\_impact\_%';
  RETURN QUERY SELECT w.id, w.kind, w.tier, w.title, w.status, w.created_at, w.updated_at, w.impact_level,
    public.crisis_impact_strength(w.status, w.created_at, w.updated_at, w.impact_level, r, now())
    FROM world_events w WHERE w.status IN ('ACTIVE','ENDED','HIDDEN') AND w.created_at > now() - interval '14 days'
    ORDER BY w.created_at DESC LIMIT 30;
END $$;
REVOKE ALL ON FUNCTION public.admin_crisis_impacts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_crisis_impacts() TO authenticated;

-- D13 (Maciek, 11.12): wersja radar_airport_metrics() bez argumentów liczy wszystkie ok. 31 tys. lotnisk z pulami i pełnym
-- skanem lotów z 7 dni. Front używa tylko wersji z p_icaos, więc graczom ją odbieramy (service_role zostaje).
REVOKE EXECUTE ON FUNCTION public.radar_airport_metrics() FROM PUBLIC, anon, authenticated;

-- 5) Kotwice w wycenie ---------------------------------------------------------------------------------------------------------
DO $patch$
DECLARE src text; anchor text;
  mission_expr text := $m$(nullif(current_setting('smoothsky.cargo',true),'')::jsonb->>'mission' IS NOT NULL OR nullif(coalesce(nullif(current_setting('smoothsky.cargo',true),'')::jsonb->>'coop_leg',''),'') IS NOT NULL)$m$;
BEGIN
  src := pg_get_functiondef('public.flight_quote_without_fobs(uuid,text)'::regprocedure);
  IF position('/*CR56:quote*/' IN src) = 0 THEN
    IF position('/*CR55:quote*/' IN src) = 0 THEN RAISE EXCEPTION 'CR56: 0139 (CR55:quote) must be deployed first'; END IF;

    -- a) składowe CR-56 przed blokiem CR-55 (reputacja widzi już obniżony saturation.cargo.factor).
    anchor := 'rules:=rules || jsonb_build_object(''reputation'',';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR56: reputation anchor missing'; END IF;
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR56: reputation anchor not unique'; END IF;
    src := replace(src, anchor,
      'rules:=rules || jsonb_build_object(''supply'',public.supply_terms(a.icao,b.icao,rules,' || mission_expr || ')); /*CR56:quote*/'
      || ' IF (rules->''supply''->>''cargo_mult'')::numeric<>1 AND rules->''saturation''->''cargo'' ? ''factor'' THEN'
      || ' rules:=jsonb_set(rules,''{saturation,cargo}'',(rules->''saturation''->''cargo'') || jsonb_build_object('
      || '''factor'',round((rules->''saturation''->''cargo''->>''factor'')::numeric*(rules->''supply''->>''cargo_mult'')::numeric,6),'
      || '''factor_before_supply'',rules->''saturation''->''cargo''->''factor'')); END IF; '
      || anchor);

    -- b) popyt PAX: dfac × pax_mult (przed reputation_demand, więc dobra reputacja odrabia spadek do 1).
    anchor := 'hub:=greatest(0,coalesce((rules->''hub_fare_bonus_by_size''';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR56: hub/dfac anchor missing'; END IF;
    IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR56: hub/dfac anchor not unique'; END IF;
    src := replace(src, anchor, 'dfac:=dfac*(rules->''supply''->>''pax_mult'')::numeric; /*CR56:dfac*/ ' || anchor);

    -- c) quote.supply w zwracanym JSON (zamrażane z estimate przy dispatchu; Dispatch pokazuje ostrzeżenie).
    anchor := 'RETURN jsonb_build_object(''reputation'',rules->''reputation'',';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR56: return JSON anchor missing'; END IF;
    src := replace(src, anchor, 'RETURN jsonb_build_object(''supply'',rules->''supply'',''reputation'',rules->''reputation'',');
    EXECUTE src;
  END IF;
END $patch$;

COMMIT;

-- Kontrola po wdrożeniu (tylko odczyt):
--   SELECT position('/*CR56:quote*/' IN pg_get_functiondef('public.flight_quote_without_fobs(uuid,text)'::regprocedure)) > 0 AS cr56_quote,
--          position('/*CR56:dfac*/'  IN pg_get_functiondef('public.flight_quote_without_fobs(uuid,text)'::regprocedure)) > 0 AS cr56_dfac;
--   SELECT count(*) FILTER (WHERE development_level <> 1) AS dev_not_1, (SELECT count(*) FROM airports_dev_level_backup_0141) AS backed_up FROM airports;
--   SELECT public.supply_wave_at(now(), (SELECT jsonb_object_agg(key,value) FROM economy_config)) AS wave_now;
