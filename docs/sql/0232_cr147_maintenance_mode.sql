-- 0232 · CR-147 Maintenance mode: dispatch lock, flights in progress protected, notice for players, Discord posts
-- Ręczna, powtarzalna migracja. Jedna transakcja: jeśli któraś kotwica nie pasuje, nic się nie zmienia.
-- Wymaga: 0092, 0134 (CR-51), 0144/0145 (Discord), 0146, 0152 (CR-63), 0153, 0184, 0185, 0209, is_admin().
--
-- Co robi:
--   1) maintenance_windows: najwyżej jedno otwarte okno prac. Fazy liczone z czasu, bez crona:
--        zapowiedź (now < starts_at) → prace (starts_at .. aż admin kliknie „End maintenance").
--   2) Dispatch (trigger BEFORE INSERT ON flights, więc obejmuje każdą drogę odprawy):
--        zapowiedź        → tylko loty, które wylądują przed startem prac: now + estimated_minutes + buffer_min <= starts_at,
--        „lock" / prace   → nikt nie odprawi lotu. Admin może (test po wdrożeniu, zanim otworzy grę).
--      Loty w toku, PIREP, rozliczenie i kontynuacja po diversion (UPDATE tego samego lotu) działają bez zmian.
--   3) Ochrona lotów w toku, gdy baza lub serwer nie odpowiada:
--        * 20 min na wznowienie ACARS: lot, który żył na starcie prac, można wznowić do resume_grace_min (60) po ich końcu,
--        * automat CR-51 (3 h bez pozycji, limity dispatchu) stoi w czasie prac i resume_grace_min po nich,
--        * dziura w pozycjach z czasu prac liczy się do pokrycia trasy (inaczej PIREP byłby odrzucony: wymagane 80%),
--          o ile prędkość jest możliwa; nie dostaje też flagi TELEMETRY_GAP_EXCEEDED,
--        * czas prac nie psuje punktualności w reputacji.
--   4) site_public_settings() zwraca dodatkowo "maintenance" (ta sama, już istniejąca odpowiedź; bez nowych zapytań i pollingu).
--   5) Discord (#world-ops, istniejąca kolejka CR-59): zapowiedź, przypomnienie 1 h przed, start, nowy czas końca, koniec, odwołanie.
--   6) Opcjonalna wiadomość admina (do 280 znaków): w pasku na stronie i w postach na Discordzie.
-- Nie zmienia: company_ledger, zamrożonych wycen, rozliczonych lotów, terminów misji.
-- UWAGA REPLAY: po ponownym uruchomieniu 0134, 0144, 0145, 0152, 0153, 0184 lub 0185 uruchom 0232 jeszcze raz.
-- Awaryjne otwarcie gry z SQL Editora: UPDATE public.maintenance_windows SET ended_at = now() WHERE ended_at IS NULL AND cancelled_at IS NULL;
-- Rollback: DROP TRIGGER a00_maintenance_dispatch ON public.flights;  (reszta bez otwartego okna nic nie robi)
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$ BEGIN
  IF to_regclass('public.site_settings') IS NULL THEN RAISE EXCEPTION '0232 needs 0184/0185 (site_settings)'; END IF;
  IF to_regclass('public.discord_feed_outbox') IS NULL THEN RAISE EXCEPTION '0232 needs 0144/0145 (Discord feed)'; END IF;
  IF to_regprocedure('public.stale_flight_reason(public.flights)') IS NULL THEN RAISE EXCEPTION '0232 needs 0134 (CR-51)'; END IF;
END $$;

-- 1) Okna prac -------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.maintenance_windows (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  starts_at        timestamptz NOT NULL,
  expected_end_at  timestamptz NOT NULL,
  locked_at        timestamptz,                       -- dispatch zamknięty całkowicie jeszcze przed startem prac
  ended_at         timestamptz,                       -- koniec prac (kliknięcie admina)
  cancelled_at     timestamptz,                       -- odwołane przed startem
  buffer_min       integer NOT NULL DEFAULT 30 CHECK (buffer_min BETWEEN 0 AND 240),
  resume_grace_min integer NOT NULL DEFAULT 60 CHECK (resume_grace_min BETWEEN 20 AND 720),
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (expected_end_at > starts_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS maintenance_windows_one_open ON public.maintenance_windows ((true))
  WHERE ended_at IS NULL AND cancelled_at IS NULL;
ALTER TABLE public.maintenance_windows ADD COLUMN IF NOT EXISTS message text CHECK (char_length(message) <= 280);   -- opcjonalna wiadomość admina
ALTER TABLE public.maintenance_windows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.maintenance_windows FROM PUBLIC, anon, authenticated;   -- bez polityk: tylko RPC

-- 2) Pomocnicze --------------------------------------------------------------------------------------------------------------
-- "14:30 zulu (UTC)", a gdy to inny dzień UTC: "3 Jan 14:30 zulu (UTC)"
CREATE OR REPLACE FUNCTION public.maintenance_zulu(p timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN (p AT TIME ZONE 'UTC')::date = (now() AT TIME ZONE 'UTC')::date THEN '' ELSE to_char(p AT TIME ZONE 'UTC', 'FMDD Mon ') END
         || to_char(p AT TIME ZONE 'UTC', 'HH24:MI') || ' zulu (UTC)'
$$;

CREATE OR REPLACE FUNCTION public.maintenance_public_json() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('starts_at', w.starts_at, 'expected_end_at', w.expected_end_at, 'locked', w.locked_at IS NOT NULL OR w.starts_at <= now(), 'message', w.message)
    FROM public.maintenance_windows w WHERE w.ended_at IS NULL AND w.cancelled_at IS NULL LIMIT 1
$$;

-- Lot z ostatnią pozycją p_last: od kiedy liczyć 20 min na wznowienie. Dotyczy tylko lotów, które żyły na starcie prac.
CREATE OR REPLACE FUNCTION public.maintenance_resume_ref(p_last timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT greatest(p_last, (SELECT max(coalesce(w.ended_at, now()) + make_interval(mins => w.resume_grace_min - 20))
    FROM public.maintenance_windows w
   WHERE w.cancelled_at IS NULL AND w.starts_at <= now()
     AND p_last + interval '20 minutes' > w.starts_at AND p_last < coalesce(w.ended_at, now())))
$$;

-- Automat CR-51 stoi: trwają prace albo minęło mniej niż resume_grace_min od ich końca
CREATE OR REPLACE FUNCTION public.maintenance_hold() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.maintenance_windows w WHERE w.cancelled_at IS NULL AND w.starts_at <= now()
                    AND (w.ended_at IS NULL OR w.ended_at + make_interval(mins => w.resume_grace_min) > now()))
$$;

-- Minuty prac w przedziale
CREATE OR REPLACE FUNCTION public.maintenance_overlap_min(p_from timestamptz, p_to timestamptz) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum(extract(epoch FROM least(p_to, coalesce(w.ended_at, now())) - greatest(p_from, w.starts_at))) / 60.0, 0)
    FROM public.maintenance_windows w
   WHERE w.cancelled_at IS NULL AND w.starts_at < p_to AND coalesce(w.ended_at, now()) > p_from
$$;

-- Dziura w pozycjach przypada na prace, a dystans jest możliwy do przelecenia w tym czasie
CREATE OR REPLACE FUNCTION public.maintenance_gap_ok(p_last timestamptz, p_nm numeric, p_limit_kt numeric) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(p_nm <= extract(epoch FROM now() - p_last) / 3600.0 * p_limit_kt, false) AND public.maintenance_overlap_min(p_last, now()) > 0
$$;

-- 3) Blokada dispatchu ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_maintenance_window() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.maintenance_windows; mins numeric;
BEGIN
  SELECT * INTO w FROM public.maintenance_windows x WHERE x.ended_at IS NULL AND x.cancelled_at IS NULL LIMIT 1;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF coalesce(public.is_admin(), false) THEN RETURN NEW; END IF;
  IF w.locked_at IS NOT NULL OR w.starts_at <= now() THEN
    IF w.expected_end_at > now() THEN
      RAISE EXCEPTION 'System maintenance - estimated time of completion %. New flights cannot be dispatched until then.', public.maintenance_zulu(w.expected_end_at);
    END IF;
    RAISE EXCEPTION 'System maintenance is taking longer than planned. New flights cannot be dispatched yet.';
  END IF;
  mins := ceil(greatest(coalesce(NEW.estimated_minutes, 0), 0) + w.buffer_min);
  IF now() + mins * interval '1 minute' > w.starts_at THEN
    RAISE EXCEPTION 'System maintenance starts at % and this flight would not land in time (about % h % min with taxi). Pick a shorter flight, or dispatch it after %.',
      public.maintenance_zulu(w.starts_at), floor(mins / 60), mins - 60 * floor(mins / 60), public.maintenance_zulu(w.expected_end_at);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a00_maintenance_dispatch ON public.flights;
CREATE TRIGGER a00_maintenance_dispatch BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.enforce_maintenance_window();

-- 4) Discord ---------------------------------------------------------------------------------------------------------------------
DO $$ DECLARE d text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conrelid = 'public.discord_feed_outbox'::regclass AND conname = 'discord_feed_outbox_kind_check';
  IF d IS NULL OR position('''FLIGHT''::text' IN d) = 0 THEN RAISE EXCEPTION 'CR147: unexpected discord_feed_outbox_kind_check: %', d; END IF;
  IF position('''MAINTENANCE''' IN d) = 0 THEN
    ALTER TABLE public.discord_feed_outbox DROP CONSTRAINT discord_feed_outbox_kind_check;
    EXECUTE 'ALTER TABLE public.discord_feed_outbox ADD CONSTRAINT discord_feed_outbox_kind_check '
         || replace(d, '''FLIGHT''::text', '''FLIGHT''::text, ''MAINTENANCE''::text');
  END IF;
END $$;
UPDATE public.discord_feed_config SET value = value || '{"MAINTENANCE":true}'::jsonb    WHERE key = 'kinds'    AND NOT value ? 'MAINTENANCE';
UPDATE public.discord_feed_config SET value = value || '{"MAINTENANCE":"world"}'::jsonb WHERE key = 'channels' AND NOT value ? 'MAINTENANCE';

-- Render w chwili wysyłki: wpis nieaktualny (zmienione / odwołane okno) = NULL = DROPPED. <t:…> Discord pokazuje w czasie lokalnym gracza.
CREATE OR REPLACE FUNCTION public.discord_feed_maintenance_embed(r public.discord_feed_outbox) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.maintenance_windows; ev text := r.payload->>'event'; s text; e text; fresh boolean; note text;
BEGIN
  SELECT * INTO w FROM public.maintenance_windows WHERE id = (r.payload->>'window')::bigint;
  IF NOT FOUND THEN RETURN NULL; END IF;
  s := public.maintenance_zulu(w.starts_at) || ' (<t:' || floor(extract(epoch FROM w.starts_at))::bigint || ':f> your time)';
  e := public.maintenance_zulu(w.expected_end_at) || ' (<t:' || floor(extract(epoch FROM w.expected_end_at))::bigint || ':t> your time)';
  note := CASE WHEN w.message IS NOT NULL THEN '> ' || public.discord_escape(w.message, 280) END;
  fresh := w.version = (r.payload->>'version')::integer AND w.ended_at IS NULL AND w.cancelled_at IS NULL;
  IF ev IN ('ANNOUNCED', 'REMINDER') AND fresh AND w.starts_at > now() THEN
    RETURN jsonb_build_object('title', CASE WHEN ev = 'REMINDER' THEN 'System maintenance starts soon' ELSE 'Planned system maintenance' END, 'color', 16098851,
      'description', concat_ws(E'\n', 'Start: **' || s || '**', 'Estimated completion: **' || e || '**', note,
        CASE WHEN w.locked_at IS NOT NULL THEN 'Dispatch is already closed for new flights.'
             ELSE 'Until the start you can dispatch any flight that lands in time.' END,
        'Flights in progress are safe: finish them as usual.'));
  ELSIF ev IN ('STARTED', 'UPDATED') AND fresh AND w.starts_at <= now() THEN
    RETURN jsonb_build_object('title', CASE WHEN ev = 'UPDATED' THEN 'System maintenance update' ELSE 'System maintenance in progress' END, 'color', 15026253,
      'description', concat_ws(E'\n', 'Estimated completion: **' || e || '**', note, 'New flights cannot be dispatched until then.',
        'Already flying? Keep ACARS running. If it loses the connection, you can resume for ' || w.resume_grace_min || ' minutes after the maintenance ends.'));
  ELSIF ev = 'COMPLETED' AND w.ended_at IS NOT NULL THEN
    RETURN jsonb_build_object('title', 'System maintenance completed', 'color', 9147813, 'description', concat_ws(E'\n', 'Dispatch is open again. Thank you for your patience.',
      'Flight interrupted by the maintenance? Resume it in ACARS until **' || public.maintenance_zulu(w.ended_at + make_interval(mins => w.resume_grace_min)) || '**.'));
  ELSIF ev = 'CANCELLED' AND w.cancelled_at IS NOT NULL THEN
    RETURN jsonb_build_object('title', 'System maintenance cancelled', 'color', 9147813, 'description', 'The planned maintenance will not take place. Dispatch is open.');
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.maintenance_post(w public.maintenance_windows, p_event text, p_at timestamptz DEFAULT now()) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.discord_feed_enqueue('MAINTENANCE', 'maintenance:' || w.id || ':' || w.version || ':' || p_event, NULL, NULL, NULL,
    jsonb_build_object('window', w.id, 'version', w.version, 'event', p_event), greatest(0, extract(epoch FROM p_at - now()) / 60.0)::numeric);
END $$;

-- 5) RPC admina --------------------------------------------------------------------------------------------------------------------
-- Zakłada okno albo zmienia otwarte. p_starts_at NULL = teraz; w przeszłości (do 24 h) = awaria, która już trwa: chroni loty od tamtej chwili.
DROP FUNCTION IF EXISTS public.admin_maintenance_save(timestamptz, timestamptz, boolean);   -- pierwsza wersja tego pliku, bez wiadomości
CREATE OR REPLACE FUNCTION public.admin_maintenance_save(p_starts_at timestamptz, p_expected_end_at timestamptz, p_lock_now boolean DEFAULT false, p_message text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.maintenance_windows; was_started boolean; msg text := nullif(btrim(regexp_replace(coalesce(p_message, ''), '[[:space:][:cntrl:]]+', ' ', 'g')), '');
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  p_starts_at := coalesce(p_starts_at, now());
  IF p_expected_end_at IS NULL OR NOT isfinite(p_starts_at) OR NOT isfinite(p_expected_end_at) THEN RAISE EXCEPTION 'Start and estimated completion are required' USING ERRCODE = '22023'; END IF;
  IF p_expected_end_at <= now() OR p_expected_end_at <= p_starts_at THEN RAISE EXCEPTION 'Estimated completion must be in the future and after the start' USING ERRCODE = '22023'; END IF;
  IF p_starts_at < now() - interval '24 hours' OR p_starts_at > now() + interval '30 days' THEN RAISE EXCEPTION 'Start must be between 24 hours ago and 30 days from now' USING ERRCODE = '22023'; END IF;
  IF p_expected_end_at > greatest(p_starts_at, now()) + interval '72 hours' THEN RAISE EXCEPTION 'Maintenance can be planned for at most 72 hours' USING ERRCODE = '22023'; END IF;
  IF char_length(msg) > 280 THEN RAISE EXCEPTION 'Message can have at most 280 characters' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('cr147_maintenance'));
  SELECT * INTO w FROM public.maintenance_windows x WHERE x.ended_at IS NULL AND x.cancelled_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.maintenance_windows(starts_at, expected_end_at, locked_at, created_by, message)
    VALUES (p_starts_at, p_expected_end_at, CASE WHEN coalesce(p_lock_now, false) THEN now() END, auth.uid(), msg) RETURNING * INTO w;
    was_started := false;
  ELSE
    was_started := w.starts_at <= now();
    IF was_started AND p_starts_at > w.starts_at THEN RAISE EXCEPTION 'Maintenance has already started: change only the estimated completion, or end it' USING ERRCODE = '22023'; END IF;
    UPDATE public.maintenance_windows SET starts_at = p_starts_at, expected_end_at = p_expected_end_at,
           locked_at = CASE WHEN coalesce(p_lock_now, false) THEN coalesce(locked_at, now()) END, message = msg, version = version + 1, updated_at = now()
     WHERE id = w.id RETURNING * INTO w;
  END IF;
  IF w.starts_at > now() THEN
    PERFORM public.maintenance_post(w, 'ANNOUNCED');
    IF w.starts_at > now() + interval '90 minutes' THEN PERFORM public.maintenance_post(w, 'REMINDER', w.starts_at - interval '1 hour'); END IF;
    PERFORM public.maintenance_post(w, 'STARTED', w.starts_at);
  ELSE
    PERFORM public.maintenance_post(w, CASE WHEN was_started THEN 'UPDATED' ELSE 'STARTED' END);
  END IF;
  RETURN public.maintenance_public_json();
END $$;

-- Koniec prac (albo odwołanie, jeśli się nie zaczęły): dispatch otwiera się od razu.
CREATE OR REPLACE FUNCTION public.admin_maintenance_end() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.maintenance_windows;
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('cr147_maintenance'));
  UPDATE public.maintenance_windows SET ended_at = CASE WHEN starts_at <= now() THEN now() END,
         cancelled_at = CASE WHEN starts_at > now() THEN now() END, updated_at = now()
   WHERE ended_at IS NULL AND cancelled_at IS NULL RETURNING * INTO w;
  IF NOT FOUND THEN RAISE EXCEPTION 'No maintenance is planned or running' USING ERRCODE = 'P0002'; END IF;
  PERFORM public.maintenance_post(w, CASE WHEN w.ended_at IS NOT NULL THEN 'COMPLETED' ELSE 'CANCELLED' END);
  RETURN jsonb_build_object('ended', w.ended_at IS NOT NULL);
END $$;

-- Panel: okno + loty, na które warto poczekać (czytane tylko przy otwartej sekcji; indeks idx_flights_cr51_active).
CREATE OR REPLACE FUNCTION public.admin_maintenance_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.maintenance_windows; fl jsonb;
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO w FROM public.maintenance_windows x WHERE x.ended_at IS NULL AND x.cancelled_at IS NULL LIMIT 1;
  SELECT jsonb_build_object(
      'en_route',   count(*) FILTER (WHERE a.status = 'EN_ROUTE'),
      'dispatched', count(*) FILTER (WHERE a.status = 'DISPATCHED'),
      'diverted',   count(*) FILTER (WHERE a.status = 'DIVERTED'),
      'last_landing_at', max(a.eta) FILTER (WHERE a.status <> 'DIVERTED'),
      'list', coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'flight_number', a.flight_number, 'origin', a.origin_icao, 'destination', a.destination_icao,
                'status', a.status, 'eta', a.eta, 'last_position_at', a.seen) ORDER BY a.eta DESC) FILTER (WHERE a.status <> 'DIVERTED' AND a.rn <= 50), '[]'::jsonb))
    INTO fl
    FROM (SELECT f.id, f.flight_number, f.origin_icao, f.destination_icao, f.status, public.cr51_try_ts(f.telemetry->'live'->>'received_at') AS seen, t.eta,
                 row_number() OVER (PARTITION BY f.status = 'DIVERTED' ORDER BY t.eta DESC) AS rn
            FROM public.flights f
            CROSS JOIN LATERAL (SELECT coalesce(f.departed_at, f.created_at) + greatest(coalesce(f.estimated_minutes, 0), 0) * interval '1 minute' AS eta) t
           WHERE f.status IN ('DISPATCHED', 'EN_ROUTE', 'DIVERTED')) a;
  RETURN jsonb_build_object('now', now(),
    'window', CASE WHEN w.id IS NOT NULL THEN jsonb_build_object('starts_at', w.starts_at, 'expected_end_at', w.expected_end_at, 'locked_at', w.locked_at, 'message', w.message,
                 'started', w.starts_at <= now(), 'buffer_min', w.buffer_min, 'resume_grace_min', w.resume_grace_min) END,
    'flights', fl);
END $$;

-- 6) Publiczny odczyt: ta sama odpowiedź co dotąd + "maintenance" (null = brak) -------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_public_settings()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'donations_enabled',     coalesce((SELECT (value) = 'true'::jsonb FROM public.site_settings WHERE key = 'donations_enabled'), false),
    'beta_requests_enabled', coalesce((SELECT (value) = 'true'::jsonb FROM public.site_settings WHERE key = 'beta_requests_enabled'), false),
    'maintenance',           public.maintenance_public_json())
$$;
REVOKE ALL ON FUNCTION public.site_public_settings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.site_public_settings() TO anon, authenticated;

-- 7) Uprawnienia ------------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.maintenance_zulu(timestamptz), public.maintenance_public_json(),
  public.maintenance_resume_ref(timestamptz), public.maintenance_hold(), public.maintenance_overlap_min(timestamptz, timestamptz),
  public.maintenance_gap_ok(timestamptz, numeric, numeric), public.enforce_maintenance_window(),
  public.discord_feed_maintenance_embed(public.discord_feed_outbox), public.maintenance_post(public.maintenance_windows, text, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.maintenance_hold() TO service_role;   -- stale_flight_reason (0134) jest wywoływalna przez service_role
REVOKE ALL ON FUNCTION public.admin_maintenance_save(timestamptz, timestamptz, boolean, text), public.admin_maintenance_end(), public.admin_maintenance_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_maintenance_save(timestamptz, timestamptz, boolean, text), public.admin_maintenance_end(), public.admin_maintenance_status() TO authenticated;

-- 8) Łatki na żywych definicjach: znacznik → pomiń; kotwica musi wystąpić dokładnie raz ---------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr147_patch(fn text, marker text, anchor text, repl text) RETURNS void
LANGUAGE plpgsql AS $p$
DECLARE src text; found int;
BEGIN
  IF to_regprocedure('public.' || fn) IS NULL THEN RAISE EXCEPTION 'CR147: missing function %', fn; END IF;
  src := replace(pg_get_functiondef(('public.' || fn)::regprocedure), E'\r\n', E'\n');
  IF position('/*CR147:' || marker || '*/' IN src) > 0 THEN RETURN; END IF;
  found := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF found <> 1 THEN RAISE EXCEPTION 'CR147: % - anchor "%" found % times, expected 1', fn, marker, found; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;

DO $patch$
BEGIN
  PERFORM pg_temp.cr147_patch('acars_connect(text)', 'resume',
    $a$last_seen:=coalesce((f.telemetry->'live'->>'received_at')::timestamptz,f.departed_at,f.created_at);$a$,
    $r$last_seen:=coalesce((f.telemetry->'live'->>'received_at')::timestamptz,f.departed_at,f.created_at);
 /*CR147:resume*/ last_seen:=maintenance_resume_ref(last_seen);$r$);
  PERFORM pg_temp.cr147_patch('acars_position(text,jsonb)', 'resume',
    $a$now()>=coalesce((f.telemetry->'live'->>'received_at')::timestamptz,f.departed_at,f.created_at)+interval '20 minutes' THEN$a$,
    $r$now()>=coalesce((f.telemetry->'live'->>'received_at')::timestamptz,f.departed_at,f.created_at)+interval '20 minutes'
    /*CR147:resume*/ AND now()>=maintenance_resume_ref(coalesce((f.telemetry->'live'->>'received_at')::timestamptz,f.departed_at,f.created_at))+interval '20 minutes' THEN$r$);
  PERFORM pg_temp.cr147_patch('acars_position(text,jsonb)', 'gapflag',
    $a$IF nm > greatest(80, coalesce(f.distance_nm, (f.estimate->>'distance_nm')::numeric, 0) * 0.35) THEN$a$,
    $r$/*CR147:gapflag*/ IF nm > greatest(80, coalesce(f.distance_nm, (f.estimate->>'distance_nm')::numeric, 0) * 0.35)
        AND NOT maintenance_gap_ok((prev->>'received_at')::timestamptz, nm, segment_limit) THEN$r$);
  PERFORM pg_temp.cr147_patch('acars_position(text,jsonb)', 'track',
    $a$IF secs <= 300 AND nm <= 55 AND NOT coalesce((f.telemetry->>'gps_reconnect_pending')::boolean, false) THEN$a$,
    $r$/*CR147:track*/ IF (secs <= 300 AND nm <= 55 AND NOT coalesce((f.telemetry->>'gps_reconnect_pending')::boolean, false))
        OR (secs > 60 AND maintenance_gap_ok((prev->>'received_at')::timestamptz, nm, segment_limit)) THEN$r$);
  PERFORM pg_temp.cr147_patch('stale_flight_reason(public.flights)', 'hold',
    $a$IF f.status NOT IN ('DISPATCHED','EN_ROUTE','DIVERTED') THEN RETURN NULL; END IF;$a$,
    $r$IF f.status NOT IN ('DISPATCHED','EN_ROUTE','DIVERTED') THEN RETURN NULL; END IF;
  /*CR147:hold*/ IF public.maintenance_hold() THEN RETURN NULL; END IF;$r$);
  PERFORM pg_temp.cr147_patch('reputation_apply(uuid,text)', 'punct',
    $a$- coalesce((f.telemetry->>'tod_hold_used_sec')::numeric, 0) / 60.0);$a$,
    $r$- coalesce((f.telemetry->>'tod_hold_used_sec')::numeric, 0) / 60.0
                            /*CR147:punct*/ - public.maintenance_overlap_min(f.departed_at, f.completed_at));$r$);
  PERFORM pg_temp.cr147_patch('discord_feed_render(public.discord_feed_outbox)', 'render',
    $a$IF r.kind = 'TEST' THEN$a$,
    $r$/*CR147:render*/ IF r.kind = 'MAINTENANCE' THEN
    embed := public.discord_feed_maintenance_embed(r);
    IF embed IS NULL THEN drop_reason := 'MAINTENANCE_CHANGED'; END IF;

  ELSIF r.kind = 'TEST' THEN$r$);
END $patch$;

COMMIT;

-- Kontrola: patches = 7, trigger_on = true, maintenance = null
SELECT (SELECT count(*) FROM pg_proc p, unnest(ARRAY['resume','gapflag','track','hold','punct','render']) m
         WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' AND p.proname IN ('acars_connect','acars_position','stale_flight_reason','reputation_apply','discord_feed_render')
           AND position('/*CR147:' || m || '*/' IN p.prosrc) > 0) AS patches,
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.flights'::regclass AND tgname = 'a00_maintenance_dispatch' AND tgenabled <> 'D') AS trigger_on,
       public.site_public_settings()->'maintenance' AS maintenance;
