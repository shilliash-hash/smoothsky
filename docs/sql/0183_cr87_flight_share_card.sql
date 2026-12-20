-- 0183 — CR-87: Shareable Flight Card (publiczna karta lotu: link smoothsky.net/f/<slug> + obraz 1200x630 do podglądu na Discordzie / Reddicie).
-- Ręczna, powtarzalna migracja (uruchamiana ręcznie w Supabase SQL editor). Wymaga: 0128 (flight_career_facts), 0144/0148 (discord_feed_flight_ok),
-- 0146 (pirep_reviews), special_missions. Opcjonalnie: 0179 (flight_weather_ops: chip pogody), 0182 (usuwanie konta: anchor /*CR87:delete*/).
--
-- Decyzje (Maciek, 2026-12-20):
--   * kartę tworzy WYŁĄCZNIE pilot, który leciał (flight_career_facts.operator_id = auth.uid(); gdy operator_id jest NULL — właściciel firmy),
--   * kwot SC nie ma ani na karcie, ani w snapshocie (tabela nie ma takiej kolumny),
--   * callsign i "szczegóły lotu" (linia lotnicza, numer lotu, rejestracja, chipy misji i pogody) to przełączniki pilota, domyślnie włączone,
--   * bez nagród za udostępnianie (żadnych SC, odznak, reputacji).
-- Snapshot jest zamrożony przy tworzeniu karty (nigdy nie przelicza rozliczenia, nie pisze do flights / settlement / ledgera).
-- Rzeczy, których pilot NIE włączył, nie trafiają do snapshotu (tabela nie jest czytelna dla klientów, anon widzi tylko get_flight_share).
-- Rollback: UPDATE public.economy_config SET value='false' WHERE key='flight_share_enabled';  (create przestaje działać, istniejące karty nadal się wyświetlają)
--           pełne wyłączenie widoku: REVOKE EXECUTE ON FUNCTION public.get_flight_share(text) FROM anon, authenticated;

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.flight_career_facts') IS NULL THEN RAISE EXCEPTION '0183 needs flight_career_facts (0128)'; END IF;
  IF to_regprocedure('public.discord_feed_flight_ok(uuid)') IS NULL THEN RAISE EXCEPTION '0183 needs discord_feed_flight_ok (0144/0148)'; END IF;
  IF to_regclass('public.pirep_reviews') IS NULL THEN RAISE EXCEPTION '0183 needs pirep_reviews (0146)'; END IF;
  IF to_regclass('public.special_missions') IS NULL THEN RAISE EXCEPTION '0183 needs special_missions'; END IF;
  IF to_regprocedure('public.economy_number_or(text,numeric)') IS NULL THEN RAISE EXCEPTION '0183 needs economy_number_or'; END IF;
END $$;

-- 1) Ustawienia ----------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config(key, value, description) VALUES
  ('flight_share_enabled',      'true', 'CR-87: master switch tworzenia kart lotu (false = nowe karty niemożliwe, istniejące nadal widoczne)'),
  ('flight_share_require_acars','true', 'CR-87: karta tylko dla lotu śledzonego przez ACARS (false = także loty web)'),
  ('flight_share_min_nm',       '20',   'CR-87: najkrótszy lot (NM), dla którego można zrobić kartę'),
  ('flight_share_daily_limit',  '30',   'CR-87: ile NOWYCH kart na pilota na 24 h (aktualizacja istniejącej karty nie liczy się)')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.flight_share_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT (e.value #>> '{}') = 'true' FROM public.economy_config e WHERE e.key = 'flight_share_enabled'), false)
$$;
REVOKE ALL ON FUNCTION public.flight_share_on() FROM PUBLIC, anon, authenticated;

-- 2) Tabela kart (tylko serwerowa: RLS bez polityk, odczyt przez funkcje SECURITY DEFINER) -----------------------------------------
CREATE TABLE IF NOT EXISTS public.flight_shares (
  slug           text PRIMARY KEY CHECK (slug ~ '^[0-9A-Za-z]{10}$'),
  flight_id      uuid NOT NULL REFERENCES public.flights(id) ON DELETE CASCADE,
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  revoke_reason  text CHECK (revoke_reason IN ('OWNER','REVIEW','ACCOUNT_DELETED','ADMIN')),
  show_callsign  boolean NOT NULL DEFAULT true,
  show_details   boolean NOT NULL DEFAULT true,
  show_touchdown boolean NOT NULL DEFAULT true,
  image_version  smallint NOT NULL DEFAULT 1,
  -- zamrożony snapshot (bez kwot SC, bez identyfikatorów):
  callsign       text,
  airline_name   text,
  airline_icao   text,
  flight_number  text,
  registration   text,
  mission_chip   text,
  weather_chip   text,
  origin_icao    text NOT NULL,
  dest_icao      text NOT NULL,
  origin_name    text,
  dest_name      text,
  origin_lat     real,
  origin_lon     real,
  dest_lat       real,
  dest_lon       real,
  aircraft_name  text,
  minutes        integer,
  distance_nm    integer,
  passengers     integer,
  completed_at   timestamptz NOT NULL,
  is_acars       boolean NOT NULL,
  landing_vs_abs smallint,
  landing_grade  text,
  route_src      text NOT NULL DEFAULT 'GREAT_CIRCLE' CHECK (route_src IN ('SIMBRIEF','GREAT_CIRCLE')),
  route_pts      jsonb                 -- [[lat,lon],...] <= 60 punktów (2 miejsca po przecinku), NULL = ortodroma
);
CREATE UNIQUE INDEX IF NOT EXISTS flight_shares_active_flight ON public.flight_shares (flight_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS flight_shares_creator ON public.flight_shares (created_by, created_at DESC);
ALTER TABLE public.flight_shares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.flight_shares FROM PUBLIC, anon, authenticated;

-- 3) Chipy misji i pogody (zwykły tekst, bez Discord-markdown, bez tytułów wpisanych przez graczy, bez kwot) ------------------------
CREATE OR REPLACE FUNCTION public.flight_share_chips(p_flight uuid, OUT mission text, OUT weather text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE m public.special_missions; lbl text; mins integer; xw numeric; lvl integer;
BEGIN
  BEGIN
    SELECT * INTO m FROM public.special_missions WHERE flight_id = p_flight AND status = 'COMPLETED';
    IF FOUND THEN
      lbl := CASE WHEN m.world_event_id IS NOT NULL THEN 'Crisis relief'
                  WHEN m.category = 'MEDEVAC' THEN 'Medevac'
                  WHEN m.category = 'AOG'     THEN 'AOG parts run'
                  WHEN m.category = 'RELIEF'  THEN 'Relief'
                  WHEN m.category = 'CHARTER' THEN 'Charter'
                  ELSE 'Special mission' END;
      IF m.delivered_late THEN
        mission := '★ ' || lbl || ' · delivered late';
      ELSIF m.deadline_at IS NOT NULL AND m.completed_at IS NOT NULL AND m.completed_at <= m.deadline_at THEN
        mins := floor(extract(epoch FROM (m.deadline_at - m.completed_at)) / 60)::integer;
        mission := '★ ' || lbl || ' · ' || (mins / 60) || 'h ' || lpad((mins % 60)::text, 2, '0') || 'm before the deadline';
      ELSE
        mission := '★ ' || lbl || ' · on time';
      END IF;
    ELSIF EXISTS (SELECT 1 FROM public.flights f WHERE f.id = p_flight AND f.estimate ? 'coop_leg_id') THEN
      mission := '★ Relay freight leg';
    END IF;
  EXCEPTION WHEN OTHERS THEN mission := NULL;
  END;
  BEGIN
    IF to_regclass('public.flight_weather_ops') IS NOT NULL THEN
      EXECUTE 'SELECT xwind_kt, level FROM public.flight_weather_ops WHERE flight_id = $1 AND state = ''FINAL'' AND match = ''MATCH'' AND level >= 1'
        INTO xw, lvl USING p_flight;
      IF lvl IS NOT NULL THEN
        weather := 'Real METAR match' || CASE WHEN xw >= 15 THEN ' · ' || xw::integer || ' kt crosswind' ELSE '' END;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN weather := NULL;
  END;
END $$;
REVOKE ALL ON FUNCTION public.flight_share_chips(uuid) FROM PUBLIC, anon, authenticated;

-- 4) Tworzenie / aktualizacja karty (idempotentne: jedna aktywna karta na lot) ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_flight_share(p_flight uuid, p_show_callsign boolean DEFAULT true,
                                                      p_show_details boolean DEFAULT true, p_show_touchdown boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid(); fx public.flight_career_facts; sh public.flight_shares; f public.flights; co public.companies;
  v_call boolean := coalesce(p_show_callsign, true); v_det boolean := coalesce(p_show_details, true); v_touch boolean;
  v_callsign text; v_airline text; v_icao text; v_reg text; v_ac text; v_on text; v_dn text;
  v_olat real; v_olon real; v_dlat real; v_dlon real; v_mission text; v_weather text;
  v_pts jsonb; v_src text := 'GREAT_CIRCLE'; v_slug text; v_try integer := 0; v_bytes bytea; v_i integer;
  alphabet constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  v_new boolean;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000'; END IF;
  IF NOT public.flight_share_on() THEN RAISE EXCEPTION 'SHARE_DISABLED' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO fx FROM public.flight_career_facts WHERE flight_id = p_flight;
  IF NOT FOUND THEN RAISE EXCEPTION 'FLIGHT_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  -- tylko pilot, który leciał (loty sprzed P10 bez operator_id: właściciel firmy)
  IF NOT (coalesce(fx.operator_id = uid, false) OR (fx.operator_id IS NULL AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = fx.company_id AND c.user_id = uid))) THEN
    RAISE EXCEPTION 'NOT_PILOT' USING ERRCODE = '42501';
  END IF;
  IF NOT public.discord_feed_flight_ok(p_flight) THEN RAISE EXCEPTION 'FLIGHT_NOT_ELIGIBLE' USING ERRCODE = 'P0001'; END IF;
  IF NOT fx.is_acars AND coalesce((SELECT (e.value #>> '{}') = 'true' FROM public.economy_config e WHERE e.key = 'flight_share_require_acars'), true) THEN
    RAISE EXCEPTION 'ACARS_ONLY' USING ERRCODE = 'P0001';
  END IF;
  IF fx.distance_nm < public.economy_number_or('flight_share_min_nm', 20) THEN RAISE EXCEPTION 'TOO_SHORT' USING ERRCODE = 'P0001'; END IF;

  SELECT * INTO sh FROM public.flight_shares WHERE flight_id = p_flight AND revoked_at IS NULL;
  v_new := NOT FOUND;
  IF v_new AND (SELECT count(*) FROM public.flight_shares s WHERE s.created_by = uid AND s.created_at > now() - interval '24 hours')
               >= public.economy_number_or('flight_share_daily_limit', 30) THEN
    RAISE EXCEPTION 'DAILY_LIMIT' USING ERRCODE = 'P0001';
  END IF;

  v_touch := coalesce(p_show_touchdown, fx.landing_grade IS DISTINCT FROM 'HARD');
  SELECT * INTO f FROM public.flights WHERE id = p_flight;
  SELECT * INTO co FROM public.companies WHERE id = fx.company_id;

  IF v_call THEN SELECT nullif(btrim(p.callsign), '') INTO v_callsign FROM public.profiles p WHERE p.id = uid; END IF;
  IF v_det THEN
    IF NOT coalesce(co.is_personal, false) THEN v_airline := left(co.name, 40); v_icao := left(co.icao_code, 4); END IF;
    SELECT left(fa.registration, 12) INTO v_reg FROM public.fleet_aircraft fa WHERE fa.id = fx.aircraft_id;
    SELECT c.mission, c.weather INTO v_mission, v_weather FROM public.flight_share_chips(p_flight) c;
  END IF;
  SELECT left(CASE WHEN t.model ILIKE t.manufacturer || '%' THEN t.model ELSE btrim(t.manufacturer || ' ' || t.model) END, 40)
    INTO v_ac FROM public.aircraft_types t WHERE t.id = fx.aircraft_type_id;
  SELECT left(a.name, 48), a.lat, a.lon INTO v_on, v_olat, v_olon FROM public.airports a WHERE a.icao = fx.origin_icao;
  SELECT left(a.name, 48), a.lat, a.lon INTO v_dn, v_dlat, v_dlon FROM public.airports a WHERE a.icao = fx.dest_icao;

  -- trasa: waypointy SimBrief zapisane przy dyspozycji (jedyna zapisana trasa lotu); max 60 punktów
  IF jsonb_typeof(f.route_waypoints) = 'array' AND jsonb_array_length(f.route_waypoints) BETWEEN 2 AND 400 THEN
    SELECT jsonb_agg(jsonb_build_array(round(d.lat::numeric, 2), round(d.lon::numeric, 2)) ORDER BY d.i)
      INTO v_pts
      FROM (SELECT s.i, s.lat, s.lon, s.n
              FROM (SELECT row_number() OVER (ORDER BY t.ord) - 1 AS i, (t.e->>'lat')::float8 AS lat, (t.e->>'lon')::float8 AS lon, count(*) OVER () AS n
                      FROM jsonb_array_elements(f.route_waypoints) WITH ORDINALITY AS t(e, ord)
                     WHERE jsonb_typeof(t.e->'lat') = 'number' AND jsonb_typeof(t.e->'lon') = 'number'
                       AND abs((t.e->>'lat')::float8) <= 90 AND abs((t.e->>'lon')::float8) <= 180) s
             WHERE s.i % greatest(1, ceil(s.n / 60.0)::integer) = 0 OR s.i = s.n - 1) d;
    IF v_pts IS NOT NULL AND jsonb_array_length(v_pts) >= 2 THEN v_src := 'SIMBRIEF'; ELSE v_pts := NULL; END IF;
  END IF;

  IF NOT v_new THEN
    UPDATE public.flight_shares SET
        show_callsign = v_call, show_details = v_det, show_touchdown = v_touch,
        -- nowy numer wersji = nowy URL obrazu (cache Discorda / R2), tylko gdy zmienił się widoczny tekst
        image_version = CASE WHEN (show_callsign, show_details, show_touchdown, callsign, airline_name, flight_number, registration, mission_chip, weather_chip, landing_vs_abs, landing_grade)
                                  IS DISTINCT FROM (v_call, v_det, v_touch, v_callsign, v_airline, CASE WHEN v_det THEN left(fx.flight_number, 12) END, v_reg, v_mission, v_weather,
                                                    CASE WHEN v_touch AND fx.is_acars THEN fx.landing_vs_abs END, CASE WHEN v_touch AND fx.is_acars THEN fx.landing_grade END)
                             THEN image_version + 1 ELSE image_version END,
        updated_at = now(),
        callsign = v_callsign, airline_name = v_airline, airline_icao = v_icao,
        flight_number = CASE WHEN v_det THEN left(fx.flight_number, 12) END, registration = v_reg,
        mission_chip = v_mission, weather_chip = v_weather,
        landing_vs_abs = CASE WHEN v_touch AND fx.is_acars THEN fx.landing_vs_abs END,
        landing_grade  = CASE WHEN v_touch AND fx.is_acars THEN fx.landing_grade END
     WHERE slug = sh.slug RETURNING * INTO sh;
  ELSE
    -- slug: 10 znaków base62 z CSPRNG (gen_random_uuid), kolizja = ponów
    LOOP
      v_try := v_try + 1;
      v_bytes := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
      v_slug := '';
      FOR v_i IN 0..9 LOOP v_slug := v_slug || substr(alphabet, (get_byte(v_bytes, v_i) % 62) + 1, 1); END LOOP;
      BEGIN
        INSERT INTO public.flight_shares(slug, flight_id, created_by, show_callsign, show_details, show_touchdown,
               callsign, airline_name, airline_icao, flight_number, registration, mission_chip, weather_chip,
               origin_icao, dest_icao, origin_name, dest_name, origin_lat, origin_lon, dest_lat, dest_lon,
               aircraft_name, minutes, distance_nm, passengers, completed_at, is_acars, landing_vs_abs, landing_grade, route_src, route_pts)
        VALUES (v_slug, p_flight, uid, v_call, v_det, v_touch,
               v_callsign, v_airline, v_icao, CASE WHEN v_det THEN left(fx.flight_number, 12) END, v_reg, v_mission, v_weather,
               fx.origin_icao, fx.dest_icao, v_on, v_dn, v_olat, v_olon, v_dlat, v_dlon,
               v_ac, fx.minutes, fx.distance_nm, nullif(f.passengers, 0), fx.completed_at, fx.is_acars,
               CASE WHEN v_touch AND fx.is_acars THEN fx.landing_vs_abs END, CASE WHEN v_touch AND fx.is_acars THEN fx.landing_grade END,
               v_src, v_pts)
        RETURNING * INTO sh;
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        IF v_try >= 5 THEN RAISE; END IF;
        -- kolizja slugu: ponów; kolizja aktywnej karty tego lotu (wyścig dwóch kliknięć): zwróć istniejącą
        SELECT * INTO sh FROM public.flight_shares WHERE flight_id = p_flight AND revoked_at IS NULL;
        IF FOUND THEN EXIT; END IF;
      END;
    END LOOP;
  END IF;
  RETURN jsonb_build_object('slug', sh.slug, 'v', sh.image_version, 'show_callsign', sh.show_callsign,
                            'show_details', sh.show_details, 'show_touchdown', sh.show_touchdown);
END $$;
REVOKE ALL ON FUNCTION public.create_flight_share(uuid, boolean, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_flight_share(uuid, boolean, boolean, boolean) TO authenticated;

-- 5) Odczyt własnej aktywnej karty lotu (jedno małe zapytanie po indeksie częściowym) -----------------------------------------------
CREATE OR REPLACE FUNCTION public.my_flight_share_for(p_flight uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('slug', s.slug, 'v', s.image_version, 'show_callsign', s.show_callsign,
                            'show_details', s.show_details, 'show_touchdown', s.show_touchdown)
    FROM public.flight_shares s
   WHERE s.flight_id = p_flight AND s.revoked_at IS NULL AND s.created_by = auth.uid()
$$;
REVOKE ALL ON FUNCTION public.my_flight_share_for(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_flight_share_for(uuid) TO authenticated;

-- 6) Wycofanie karty przez pilota ---------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revoke_flight_share(p_slug text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000'; END IF;
  UPDATE public.flight_shares SET revoked_at = now(), revoke_reason = 'OWNER', updated_at = now()
   WHERE slug = p_slug AND created_by = auth.uid() AND revoked_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $$;
REVOKE ALL ON FUNCTION public.revoke_flight_share(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_flight_share(text) TO authenticated;

-- 7) Publiczny odczyt dla Workera (strona /f/<slug> i obraz): tylko pola snapshotu, zero identyfikatorów -----------------------------------
CREATE OR REPLACE FUNCTION public.get_flight_share(p_slug text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN s.revoked_at IS NOT NULL THEN jsonb_build_object('revoked', true)
    ELSE jsonb_build_object(
      'v', s.image_version, 'callsign', s.callsign, 'airline', s.airline_name, 'airline_icao', s.airline_icao,
      'flight_number', s.flight_number, 'registration', s.registration, 'mission', s.mission_chip, 'weather', s.weather_chip,
      'origin', jsonb_build_object('icao', s.origin_icao, 'name', s.origin_name, 'lat', s.origin_lat, 'lon', s.origin_lon),
      'dest',   jsonb_build_object('icao', s.dest_icao,   'name', s.dest_name,   'lat', s.dest_lat,   'lon', s.dest_lon),
      'aircraft', s.aircraft_name, 'minutes', s.minutes, 'distance_nm', s.distance_nm, 'passengers', s.passengers,
      'completed_at', s.completed_at, 'acars', s.is_acars, 'vs', s.landing_vs_abs, 'grade', s.landing_grade,
      'route_src', s.route_src, 'route', s.route_pts) END
    FROM public.flight_shares s
   WHERE s.slug = p_slug AND p_slug ~ '^[0-9A-Za-z]{10}$'
$$;
REVOKE ALL ON FUNCTION public.get_flight_share(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_flight_share(text) TO anon, authenticated;

-- 8) Automatyczne wycofanie: lot cofnięty / potwierdzony jako naruszenie w przeglądzie PIREP (CR-60) ------------------------------------
CREATE OR REPLACE FUNCTION public.cr87_review_revoke() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.flight_shares SET revoked_at = now(), revoke_reason = 'REVIEW', updated_at = now()
   WHERE flight_id = NEW.flight_id AND revoked_at IS NULL;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'cr87_review_revoke(%) failed: %', NEW.flight_id, SQLERRM; RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.cr87_review_revoke() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS cr87_review_revoke ON public.pirep_reviews;
CREATE TRIGGER cr87_review_revoke AFTER INSERT OR UPDATE OF state ON public.pirep_reviews
  FOR EACH ROW WHEN (NEW.state IN ('CLAWED_BACK', 'CONFIRMED')) EXECUTE FUNCTION public.cr87_review_revoke();

-- 9) Usunięcie konta (CR-86, 0182): karty pilota wycofane razem z anonimizacją. Idempotentny patch jednej linii (kotwica). ---------------
DO $$
DECLARE def text; anchor text := '  -- (f) access rows: beta allow-list e-mail and roles';
BEGIN
  IF to_regprocedure('public.account_deletion_execute(uuid)') IS NULL THEN
    RAISE NOTICE '0183: account_deletion_execute not found (0182 not applied yet) — run 0183 once more after 0182';
    RETURN;
  END IF;
  def := pg_get_functiondef('public.account_deletion_execute(uuid)'::regprocedure);
  IF position('/*CR87:delete*/' IN def) > 0 THEN RAISE NOTICE '0183: account_deletion_execute already patched'; RETURN; END IF;
  IF position(anchor IN def) = 0 THEN RAISE EXCEPTION '0183: anchor not found in account_deletion_execute (was it replaced?)'; END IF;
  def := replace(def, anchor, E'  /*CR87:delete*/ UPDATE public.flight_shares SET revoked_at = now(), revoke_reason = ''ACCOUNT_DELETED'', updated_at = now() WHERE created_by = p_user_id AND revoked_at IS NULL;\n' || anchor);
  EXECUTE def;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Weryfikacja (tylko odczyt):
-- SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('create_flight_share','get_flight_share','my_flight_share_for','revoke_flight_share');  -- 4 wiersze
-- SELECT position('/*CR87:delete*/' IN pg_get_functiondef('public.account_deletion_execute(uuid)'::regprocedure)) > 0;              -- true (po 0182)
-- SELECT has_function_privilege('anon', 'public.get_flight_share(text)', 'EXECUTE'), has_function_privilege('anon', 'public.create_flight_share(uuid,boolean,boolean,boolean)', 'EXECUTE');  -- true, false
