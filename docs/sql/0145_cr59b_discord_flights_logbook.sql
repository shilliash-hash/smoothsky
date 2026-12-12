-- 0145 — CR-59b: kanał #flights-logbook (Discord) — wpis dla każdego rozliczonego lotu.
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). WYMAGA 0144 (CR-59). Drugie uruchomienie niczego nie zmienia.
-- Decyzja (Maciek, 2026-12-12): kanał lotów od razu (wolumen PROD ~7 lotów/dobę), kto nie chce, wycisza kanał.
-- Sekret Vault: 'discord_feed_webhook_logbook' (kanał wewnętrznie 'logbook'; bez sekretu wpisy → DROPPED NO_WEBHOOK).
--
-- Zasady:
--   * jeden wpis na lot z flight_career_facts (rozliczony COMPLETED), opóźnienie flight_delay_min (30) i ponowna weryfikacja
--     przy wysyłce (flagi review / unieważnienie ACARS → DROPPED FLIGHT_INVALID); backfill 0128 (>6 h) nie generuje wpisów;
--   * NIE liczy się do capu D8 (company_id w skrzynce = NULL; firma i pilot czytani z faktu przy renderowaniu);
--   * pilot: callsign wg D5 (opt-out), linia, typ, trasa, NM, czas bloku, lotnisko docelowe, przyziemienie w fpm i ocena;
--     HARD landing bez liczby fpm (flight_hide_hard_landing = true, zmiana jednym UPDATE);
--   * render jest identyczny z 0144 (0144 w repo zawiera już gałąź FLIGHT), więc replay 0144 po 0145 niczego nie psuje.
-- Rollback: DROP TRIGGER IF EXISTS cr59_feed_flight ON public.flight_career_facts;  (albo kinds.FLIGHT = false)

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.discord_feed_outbox') IS NULL THEN RAISE EXCEPTION '0145 needs 0144 (CR-59) first'; END IF;
END $$;

ALTER TABLE public.discord_feed_outbox DROP CONSTRAINT IF EXISTS discord_feed_outbox_kind_check;
ALTER TABLE public.discord_feed_outbox ADD CONSTRAINT discord_feed_outbox_kind_check
  CHECK (kind IN ('CRISIS_NEW','AIRLIFT_OPEN','AIRLIFT_MILESTONE','AIRLIFT_DONE','AIRLINE_DEBUT','FBO_OPEN','HQ_MOVE','HIRING',
                  'LANDING_RECORD','DIGEST','FLEET_DELIVERY','TEST','FLIGHT'));

UPDATE public.discord_feed_config SET value = value || '{"FLIGHT":true}'::jsonb      WHERE key = 'kinds'    AND NOT value ? 'FLIGHT';
UPDATE public.discord_feed_config SET value = value || '{"FLIGHT":"logbook"}'::jsonb WHERE key = 'channels' AND NOT value ? 'FLIGHT';
INSERT INTO public.discord_feed_config(key, value, description) VALUES
  ('flight_hide_hard_landing', 'true', 'CR-59b: #flights-logbook shows no fpm for HARD landings')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.cr59_flight_log_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.completed_at IS NOT NULL AND NEW.completed_at >= now() - interval '6 hours' THEN
    PERFORM public.discord_feed_enqueue('FLIGHT', 'flight:' || NEW.flight_id, NULL, NEW.operator_id, NEW.flight_id, '{}'::jsonb,
      coalesce((public.discord_feed_cfg('flight_delay_min'))::text::numeric, 30));
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'cr59_flight_log_trigger(%) failed: %', NEW.flight_id, SQLERRM; RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS cr59_feed_flight ON public.flight_career_facts;
CREATE TRIGGER cr59_feed_flight AFTER INSERT ON public.flight_career_facts FOR EACH ROW EXECUTE FUNCTION public.cr59_flight_log_trigger();

-- Renderowanie (kopia 1:1 z 0144, z gałęzią FLIGHT) w chwili wysyłki: NULL + reason = DROPPED ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.discord_feed_render(r public.discord_feed_outbox, OUT embed jsonb, OUT drop_reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE site text; ev public.world_events; al public.crisis_airlifts; c public.companies; fx public.flight_career_facts;
        unit text; pct numeric; d jsonb; who text; t0 timestamptz; t1 timestamptz; s record; lng record; best record; busy record;
        lines text[] := '{}';
BEGIN
  site := coalesce(public.discord_feed_cfg('site_url')#>>'{}', '');
  IF site !~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?$' THEN site := NULL; END IF;

  IF r.kind = 'TEST' THEN
    embed := jsonb_build_object('title', 'SmoothSky feed connected', 'description', 'Channel `' || r.channel || '` is wired up. This is a one-time test post.', 'color', 9147813);

  ELSIF r.kind = 'CRISIS_NEW' THEN
    SELECT * INTO ev FROM public.world_events WHERE id = r.ref_id;
    IF NOT FOUND OR ev.status NOT IN ('ACTIVE','ENDED') THEN drop_reason := 'EVENT_NOT_ACTIVE'; RETURN; END IF;
    embed := jsonb_build_object(
      'title', left('Crisis · ' || public.discord_escape(coalesce(ev.headline, ev.title), 180), 250),
      'description', concat_ws(E'\n',
         initcap(lower(public.discord_escape(ev.kind, 20))) || coalesce(' · ' || ev.magnitude::text || ' ' || public.discord_escape(ev.magnitude_unit, 10), '') || ' · source ' || upper(public.discord_escape(ev.source, 10)),
         CASE WHEN ev.strip_icao IS NOT NULL THEN 'Forward strip: ' || public.discord_feed_airport_label(ev.strip_icao) END,
         CASE WHEN ev.gateway_icao IS NOT NULL THEN 'Gateway: ' || public.discord_feed_airport_label(ev.gateway_icao) END,
         CASE WHEN coalesce(ev.missions_count, 0) > 0 THEN '**' || ev.missions_count || '** relief missions are open on the Missions board.' END),
      'color', 15026253);
    IF site IS NOT NULL THEN embed := embed || jsonb_build_object('url', site || '/missions'); END IF;

  ELSIF r.kind IN ('AIRLIFT_OPEN','AIRLIFT_MILESTONE','AIRLIFT_DONE') THEN
    SELECT * INTO al FROM public.crisis_airlifts WHERE id = r.ref_id;
    IF NOT FOUND OR al.status = 'HIDDEN' THEN drop_reason := 'AIRLIFT_HIDDEN'; RETURN; END IF;
    unit := CASE WHEN al.direction = 'EVAC_PAX' THEN 'evacuees' ELSE 't of supplies' END;
    pct := CASE WHEN al.goal > 0 THEN least(round(coalesce(al.delivered, 0) / al.goal * 100), 999) ELSE 0 END;
    IF r.kind = 'AIRLIFT_OPEN' THEN
      embed := jsonb_build_object('title', left('Disaster Relief Airlift · ' || public.discord_escape(al.title, 160), 250),
        'description', concat_ws(E'\n', public.discord_escape(al.headline, 300),
          'Goal: **' || CASE WHEN al.direction = 'EVAC_PAX' THEN round(al.goal)::text ELSE round(al.goal / 1000.0, 1)::text END || ' ' || unit || '**',
          'Deadline: <t:' || floor(extract(epoch FROM al.deadline_at))::bigint || ':R>',
          'Every ACARS flight into the zone counts. Bonus pool shared on success.'),
        'color', 16098596);
    ELSIF r.kind = 'AIRLIFT_MILESTONE' THEN
      IF al.status <> 'ACTIVE' THEN drop_reason := 'AIRLIFT_CLOSED'; RETURN; END IF;
      embed := jsonb_build_object('title', left(CASE WHEN (r.payload->>'extended')::boolean THEN 'Airlift extended 24 h · ' ELSE 'Airlift ' || (r.payload->>'milestone') || '% · ' END
                                              || public.discord_escape(al.title, 160), 250),
        'description', concat_ws(E'\n', 'Progress: **' || pct || '%** · ' || coalesce(al.active_pilots, 0) || ' pilots in the air',
          'Deadline: <t:' || floor(extract(epoch FROM al.deadline_at))::bigint || ':R>'),
        'color', 16098596);
    ELSE
      SELECT count(DISTINCT f.company_id) AS companies, count(DISTINCT f.operator_id) AS pilots INTO s
        FROM public.crisis_airlift_flights f WHERE f.airlift_id = al.id AND f.status = 'CREDITED';
      SELECT string_agg(t.nm, ', ' ORDER BY t.cr DESC, t.nm) INTO who
        FROM (SELECT public.discord_escape(cc.name, 32) AS nm, sum(f.credit) AS cr
                FROM public.crisis_airlift_flights f JOIN public.companies cc ON cc.id = f.company_id AND NOT cc.is_personal
               WHERE f.airlift_id = al.id AND f.status = 'CREDITED'
               GROUP BY cc.id, cc.name ORDER BY sum(f.credit) DESC, cc.id LIMIT 3) t;
      embed := jsonb_build_object('title', left('Airlift ' || CASE al.status WHEN 'SUCCEEDED' THEN 'succeeded' WHEN 'PARTIAL' THEN 'closed (partial)' ELSE 'closed' END
                                              || ' · ' || public.discord_escape(al.title, 160), 250),
        'description', concat_ws(E'\n', 'Delivered: **' || pct || '%** of the goal',
          CASE WHEN coalesce(s.companies, 0) > 0 THEN s.companies || ' airlines · ' || s.pilots || ' pilots took part' END,
          'Top airlines: ' || who),
        'color', CASE WHEN al.status = 'SUCCEEDED' THEN 3394662 ELSE 9147813 END);
    END IF;
    IF site IS NOT NULL THEN embed := embed || jsonb_build_object('url', site || '/missions?tab=AIRLIFT'); END IF;

  ELSIF r.kind IN ('AIRLINE_DEBUT','FBO_OPEN','HQ_MOVE','HIRING') THEN
    SELECT * INTO c FROM public.companies WHERE id = r.company_id;
    IF NOT FOUND OR c.is_personal THEN drop_reason := 'COMPANY_GONE'; RETURN; END IF;
    who := public.discord_escape(c.name, 40) || ' (' || public.discord_escape(c.icao_code, 4) || ')';
    IF r.kind = 'AIRLINE_DEBUT' THEN
      SELECT * INTO fx FROM public.flight_career_facts WHERE flight_id = (r.payload->>'flight_id')::uuid;
      IF NOT FOUND OR NOT public.discord_feed_flight_ok(fx.flight_id) THEN drop_reason := 'FLIGHT_INVALID'; RETURN; END IF;
      embed := jsonb_build_object('title', left('New airline · ' || who, 250),
        'description', concat_ws(E'\n', 'HQ: ' || public.discord_feed_airport_label(c.home_base_icao),
          'First flight: ' || coalesce(public.discord_escape(fx.flight_number, 10) || ' · ', '') || public.discord_escape(fx.origin_icao, 8) || ' → '
            || public.discord_escape(fx.dest_icao, 8) || ' · ' || public.discord_feed_type_label(fx.aircraft_type_id),
          (SELECT 'Flown by **' || public.discord_escape(p.callsign, 24) || '**' FROM public.profiles p
            WHERE p.id = r.subject_user AND NOT p.discord_feed_opt_out AND nullif(btrim(p.callsign), '') IS NOT NULL)),
        'color', 4099806);
    ELSIF r.kind = 'FBO_OPEN' THEN
      IF NOT EXISTS (SELECT 1 FROM public.company_fobs b WHERE b.id = r.ref_id AND b.closed_at IS NULL) THEN drop_reason := 'FBO_CLOSED'; RETURN; END IF;
      embed := jsonb_build_object('title', left(who || ' opens a base', 250),
        'description', 'New FBO at ' || public.discord_feed_airport_label(r.payload->>'icao'), 'color', 4099806);
    ELSIF r.kind = 'HQ_MOVE' THEN
      embed := jsonb_build_object('title', left(who || ' moves its HQ', 250),
        'description', public.discord_escape(r.payload->>'from', 8) || ' → ' || public.discord_feed_airport_label(r.payload->>'to'), 'color', 4099806);
    ELSE
      IF c.hiring_mode = 'closed' THEN drop_reason := 'HIRING_CLOSED'; RETURN; END IF;
      embed := jsonb_build_object('title', left(who || ' is hiring pilots', 250),
        'description', concat_ws(E'\n', 'HQ: ' || public.discord_feed_airport_label(c.home_base_icao),
          CASE WHEN c.hiring_mode = 'open' THEN 'Open recruitment: join instantly.' ELSE 'Applications are reviewed by the airline.' END,
          'Apply from your Pilot profile.'),
        'color', 4099806);
      IF site IS NOT NULL THEN embed := embed || jsonb_build_object('url', site || '/profile'); END IF;
    END IF;
    IF site IS NOT NULL AND NOT embed ? 'url' THEN embed := embed || jsonb_build_object('url', site || '/leaderboard'); END IF;

  ELSIF r.kind = 'LANDING_RECORD' THEN
    IF NOT public.discord_feed_flight_ok((r.payload->>'flight_id')::uuid) THEN drop_reason := 'FLIGHT_INVALID'; RETURN; END IF;
    embed := jsonb_build_object(
      'title', left(CASE WHEN (r.payload->>'global')::boolean THEN 'All-time SmoothSky landing record' ELSE 'New landing record' END
                    || ' · ' || (r.payload->>'vs') || ' fpm', 250),
      'description', concat_ws(E'\n', public.discord_feed_who(r.subject_user, r.company_id),
         public.discord_feed_type_label(r.payload->>'type') || ' · ' || public.discord_escape(r.payload->>'origin', 8) || ' → '
           || public.discord_feed_airport_label(r.payload->>'dest') || ' · ' || (r.payload->>'nm') || ' NM',
         CASE WHEN r.payload->>'prev_type' IS NOT NULL THEN 'Previous best on type: ' || (r.payload->>'prev_type') || ' fpm'
              ELSE 'First record on this type' END),
      'color', 13938487);

  ELSIF r.kind = 'FLIGHT' THEN                -- CR-59b (0145): #logbook, każdy rozliczony lot
    SELECT * INTO fx FROM public.flight_career_facts WHERE flight_id = r.ref_id;
    IF NOT FOUND OR NOT public.discord_feed_flight_ok(fx.flight_id) THEN drop_reason := 'FLIGHT_INVALID'; RETURN; END IF;
    embed := jsonb_build_object(
      'title', left(coalesce(public.discord_escape(fx.flight_number, 10) || ' · ', '') || public.discord_escape(fx.origin_icao, 8) || ' → '
                    || public.discord_escape(fx.dest_icao, 8), 250),
      'description', concat_ws(E'\n', public.discord_feed_who(fx.operator_id, fx.company_id),
         public.discord_feed_type_label(fx.aircraft_type_id) || ' · ' || fx.distance_nm || ' NM · '
           || (fx.minutes / 60) || 'h ' || lpad((fx.minutes % 60)::text, 2, '0') || 'm',
         'Arrived at ' || public.discord_feed_airport_label(fx.dest_icao),
         CASE WHEN fx.landing_vs_abs IS NOT NULL
               AND NOT (fx.landing_grade = 'HARD' AND coalesce((public.discord_feed_cfg('flight_hide_hard_landing'))::text, 'true') = 'true')
              THEN 'Touchdown: ' || fx.landing_vs_abs || ' fpm' || coalesce(' · ' || initcap(lower(fx.landing_grade)), '') END),
      'color', CASE fx.landing_grade WHEN 'BUTTER' THEN 13938487 WHEN 'SMOOTH' THEN 3394662 WHEN 'NORMAL' THEN 4099806 ELSE 9147813 END);

  ELSIF r.kind = 'DIGEST' THEN
    t0 := (r.payload->>'from')::timestamptz; t1 := (r.payload->>'to')::timestamptz;
    SELECT count(*) AS n, round(sum(minutes) / 60.0, 1) AS h, sum(distance_nm) AS nm, count(DISTINCT operator_id) AS pilots INTO s FROM public.discord_feed_digest_rows(t0, t1);
    IF coalesce(s.n, 0) = 0 THEN drop_reason := 'EMPTY'; RETURN; END IF;
    SELECT * INTO lng FROM public.discord_feed_digest_rows(t0, t1) ORDER BY distance_nm DESC, completed_at LIMIT 1;
    SELECT * INTO best FROM public.discord_feed_digest_rows(t0, t1) WHERE is_acars AND landing_vs_abs >= coalesce((public.discord_feed_cfg('record_min_vs'))::text::integer, 5)
      AND distance_nm >= coalesce((public.discord_feed_cfg('record_min_nm'))::text::integer, 20) ORDER BY landing_vs_abs, completed_at LIMIT 1;
    SELECT icao, count(*) AS moves INTO busy FROM (SELECT origin_icao AS icao FROM public.discord_feed_digest_rows(t0, t1) UNION ALL SELECT dest_icao FROM public.discord_feed_digest_rows(t0, t1)) u
     GROUP BY icao ORDER BY count(*) DESC, icao LIMIT 1;
    lines := array_append(lines, '**' || s.n || '** flights · **' || coalesce(s.h, 0) || '** h · **' || coalesce(s.nm, 0) || '** NM · ' || s.pilots || ' pilots');
    lines := array_append(lines, 'Longest: ' || public.discord_feed_who(lng.operator_id, lng.company_id) || ' · ' || public.discord_escape(lng.origin_icao, 8)
              || ' → ' || public.discord_escape(lng.dest_icao, 8) || ' · ' || lng.distance_nm || ' NM · ' || public.discord_feed_type_label(lng.aircraft_type_id));
    IF best.flight_id IS NOT NULL THEN
      lines := array_append(lines, 'Smoothest: ' || public.discord_feed_who(best.operator_id, best.company_id) || ' · ' || best.landing_vs_abs || ' fpm at '
                || public.discord_escape(best.dest_icao, 8) || ' · ' || public.discord_feed_type_label(best.aircraft_type_id));
    END IF;
    lines := array_append(lines, 'Busiest airport: ' || public.discord_feed_airport_label(busy.icao) || ' (' || busy.moves || ' movements)');
    embed := jsonb_build_object('title', 'SmoothSky ops digest · ' || to_char(t0 AT TIME ZONE 'UTC', 'DD Mon HH24"Z"') || '–' || to_char(t1 AT TIME ZONE 'UTC', 'HH24"Z"'),
      'description', array_to_string(lines, E'\n'), 'color', 9147813);
    IF site IS NOT NULL THEN embed := embed || jsonb_build_object('url', site || '/leaderboard'); END IF;

  ELSE
    drop_reason := 'KIND_NOT_RENDERED'; RETURN;
  END IF;

  embed := embed || jsonb_build_object('timestamp', to_char(coalesce(r.created_at, now()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                                       'footer', jsonb_build_object('text', 'SmoothSky'));
  IF length(embed::text) > 2500 THEN drop_reason := 'TOO_LONG'; embed := NULL; END IF;
END $$;

REVOKE ALL ON FUNCTION public.cr59_flight_log_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_render(public.discord_feed_outbox) FROM PUBLIC, anon, authenticated;

COMMIT;
