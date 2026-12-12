-- 0144 — CR-59: automatyczny feed zdarzeń gry na Discorda (#world-ops, #airline-news).
-- Ręczna, powtarzalna migracja (Supabase SQL Editor: DEV, potem PROD). Drugie uruchomienie niczego nie zmienia.
-- WYMAGA: 0126 (world_events), 0128 (flight_career_facts), 0129 (relocate_hq), 0133 (crisis_airlifts),
--         0143 (CR-58 companies.hiring_mode), rozszerzeń pg_net + pg_cron + supabase_vault (są na PROD)
--         oraz sekretów Vault 'discord_feed_webhook_world' i 'discord_feed_webhook_airlines' (bez sekretu kanał milczy).
-- Nie patchuje żadnej istniejącej funkcji (brak anchorów): replay innych migracji nie usuwa triggerów CR-59.
-- Każdy UPDATE/DELETE ma WHERE (pg_safeupdate na PROD).
--
-- Przepływ (bez pollingu z przeglądarki, bez Workera, bez egressu do klientów):
--   triggery (AFTER, jednowierszowy INSERT, błąd = WARNING, nigdy nie blokują rozliczenia lotu)
--        └─► discord_feed_outbox (PENDING)
--   cron 'smoothsky-discord-digest' (0 9,21 * * *) → discord_feed_digest_enqueue() → DIGEST okna 12 h
--   cron 'smoothsky-discord-feed'   (*/5 * * * *)  → discord_feed_flush():
--        1) rozlicza poprzednie wysyłki z net._http_response (2xx SENT, 429/5xx/timeout ponowienie, inne 4xx FAILED)
--        2) renderuje PENDING w chwili wysyłki (aktualne nazwy, opt-out pilota, ponowna weryfikacja lotu/eventu)
--        3) cap D8 na firmę / dobę UTC, ≤ 10 embedów i ≤ 2 wiadomości na kanał na przebieg
--        4) net.http_post na webhook z Vault, allowed_mentions: parse [] (żadnych @everyone/@here/ról)
--
-- Decyzje (Maciek, 2026-12-12, audits/cr59-discord-feed-2026-12-12/RAPORT_CR59_discord_feed.md):
--   D1 dwa kanały (world, airlines; 'logbook' zarezerwowany), D2 MVP + LANDING_RECORD, D3 rekord per typ i globalny
--   (≥ 20 NM), D4 digest 09Z/21Z, D5 callsign + opt-out, D6 EN, D7 */5, D8 3 wpisy / firma / doba, D9 HIRING (CR-58).
--
-- Test webhooka po wdrożeniu (SQL Editor):  SELECT public.discord_feed_test('world'); SELECT public.discord_feed_flush();
-- Rollback (ręczny):
--   SELECT cron.unschedule('smoothsky-discord-feed'); SELECT cron.unschedule('smoothsky-discord-digest');
--   UPDATE public.discord_feed_config SET value = 'false' WHERE key = 'enabled';     -- albo tylko wyłączenie
--   DROP TRIGGER IF EXISTS cr59_feed_fact ON public.flight_career_facts; DROP TRIGGER IF EXISTS cr59_feed_world_event ON public.world_events;
--   DROP TRIGGER IF EXISTS cr59_feed_airlift_ins ON public.crisis_airlifts; DROP TRIGGER IF EXISTS cr59_feed_airlift_upd ON public.crisis_airlifts;
--   DROP TRIGGER IF EXISTS cr59_feed_fbo ON public.company_fobs; DROP TRIGGER IF EXISTS cr59_feed_hq ON public.companies;
--   DROP TRIGGER IF EXISTS cr59_feed_hiring ON public.companies;
--   (0145: DROP TRIGGER IF EXISTS cr59_feed_flight ON public.flight_career_facts;)
--   (tabele discord_feed_outbox / discord_feed_config i kolumna profiles.discord_feed_opt_out mogą zostać)

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.world_events') IS NULL THEN RAISE EXCEPTION '0144 needs 0126 (CR-47) first'; END IF;
  IF to_regclass('public.flight_career_facts') IS NULL THEN RAISE EXCEPTION '0144 needs 0128 first'; END IF;
  IF to_regclass('public.crisis_airlifts') IS NULL THEN RAISE EXCEPTION '0144 needs 0133 (CR-49) first'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='companies' AND column_name='hiring_mode')
    THEN RAISE EXCEPTION '0144 needs 0143 (CR-58) first'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='companies' AND column_name='hq_relocated_at')
    THEN RAISE EXCEPTION '0144 needs 0129 (CR-46) first'; END IF;
  IF to_regnamespace('net') IS NULL THEN RAISE EXCEPTION '0144 needs pg_net'; END IF;
  IF to_regnamespace('cron') IS NULL THEN RAISE EXCEPTION '0144 needs pg_cron'; END IF;
  IF to_regclass('vault.decrypted_secrets') IS NULL THEN RAISE EXCEPTION '0144 needs supabase_vault (vault.decrypted_secrets)'; END IF;
END $$;

-- 1) Konfiguracja (tylko serwer; NIE w economy_config, bo ta trafia do klientów) ------------------------------------------
CREATE TABLE IF NOT EXISTS public.discord_feed_config (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  description text
);
ALTER TABLE public.discord_feed_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_feed_config FROM PUBLIC, anon, authenticated;

INSERT INTO public.discord_feed_config(key, value, description) VALUES
  ('enabled',                   'true',  'CR-59: master switch (enqueue + flush)'),
  ('kinds', '{"CRISIS_NEW":true,"AIRLIFT_OPEN":true,"AIRLIFT_MILESTONE":true,"AIRLIFT_DONE":true,"AIRLINE_DEBUT":true,"FBO_OPEN":true,"HQ_MOVE":true,"HIRING":true,"LANDING_RECORD":true,"DIGEST":true,"FLEET_DELIVERY":false,"TEST":true}',
                                          'CR-59: per-kind switches (FLEET_DELIVERY = step 2, no hook yet)'),
  ('channels', '{"CRISIS_NEW":"world","AIRLIFT_OPEN":"world","AIRLIFT_MILESTONE":"world","AIRLIFT_DONE":"world","AIRLINE_DEBUT":"airlines","FBO_OPEN":"airlines","HQ_MOVE":"airlines","HIRING":"airlines","LANDING_RECORD":"airlines","DIGEST":"airlines","FLEET_DELIVERY":"airlines"}',
                                          'CR-59: kind -> channel (world | airlines | logbook); Vault secret discord_feed_webhook_<channel>'),
  ('site_url',                  '"https://smoothsky.shilliash.workers.dev"', 'CR-59: base URL for embed links (https only)'),
  ('bot_name',                  '"SmoothSky Ops"', 'CR-59: webhook display name'),
  ('flight_delay_min',          '30',    'CR-59: delay before flight-based posts (re-verified at send, R4)'),
  ('hiring_delay_min',          '10',    'CR-59: delay before HIRING (re-verified at send: still not closed)'),
  ('max_per_company_day',       '3',     'CR-59 D8: max posts per company per UTC day; overflow is DROPPED'),
  ('record_min_nm',             '20',    'CR-59 D3: minimum flight distance for landing records'),
  ('record_min_vs',             '5',     'CR-59 D3: minimum |V/S| (fpm) counted for records (0128 ingest floor)'),
  ('record_grades',             '["BUTTER","SMOOTH"]', 'CR-59 D3: landing grades eligible for a record'),
  ('fbo_cooldown_hours',        '24',    'CR-59: FBO_OPEN / HQ_MOVE cooldown per company'),
  ('hiring_cooldown_days',      '7',     'CR-59 D9: HIRING cooldown per company'),
  ('debut_owner_cooldown_days', '30',    'CR-59: no second AIRLINE_DEBUT for the same owner within N days'),
  ('max_messages_per_channel',  '2',     'CR-59: Discord messages per channel per flush (10 embeds each)'),
  ('max_attempts',              '5',     'CR-59: retries for 429 / 5xx / timeout'),
  ('keep_days',                 '30',    'CR-59: finished outbox rows kept for N days')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.discord_feed_cfg(p_key text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT value FROM public.discord_feed_config WHERE key = p_key
$$;

-- 2) Skrzynka nadawcza --------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.discord_feed_outbox (
  id           bigserial PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('CRISIS_NEW','AIRLIFT_OPEN','AIRLIFT_MILESTONE','AIRLIFT_DONE','AIRLINE_DEBUT',
                                             'FBO_OPEN','HQ_MOVE','HIRING','LANDING_RECORD','DIGEST','FLEET_DELIVERY','TEST','FLIGHT')),
  channel      text NOT NULL CHECK (channel IN ('world','airlines','logbook')),
  dedup_key    text NOT NULL UNIQUE,
  company_id   uuid,                       -- do capu D8 (NULL = wpis świata / digest, bez capu)
  subject_user uuid,                       -- pilot pokazywany we wpisie (opt-out sprawdzany przy wysyłce)
  ref_id       uuid,                       -- flight / world_event / airlift / fob / company
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,   -- tylko wąskie pola, renderowanie przy wysyłce
  not_before   timestamptz NOT NULL DEFAULT now(),
  status       text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENDING','SENT','DROPPED','FAILED')),
  reason       text,
  attempts     smallint NOT NULL DEFAULT 0,
  request_id   bigint,
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz
);
CREATE INDEX IF NOT EXISTS discord_feed_outbox_pending ON public.discord_feed_outbox (not_before, id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS discord_feed_outbox_sending ON public.discord_feed_outbox (request_id) WHERE status = 'SENDING';
CREATE INDEX IF NOT EXISTS discord_feed_outbox_company ON public.discord_feed_outbox (company_id, kind, created_at DESC) WHERE company_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS discord_feed_outbox_done ON public.discord_feed_outbox (created_at) WHERE status IN ('SENT','DROPPED','FAILED');
ALTER TABLE public.discord_feed_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discord_feed_outbox FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.discord_feed_outbox_id_seq FROM PUBLIC, anon, authenticated;

-- 3) Opt-out pilota (D5) i indeksy pod rekordy / digest (flight_career_facts to mała, wąska tabela) ------------------------
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS discord_feed_opt_out boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS flight_career_facts_cr59_type_vs ON public.flight_career_facts (aircraft_type_id, landing_vs_abs)
  WHERE is_acars AND landing_vs_abs IS NOT NULL;
CREATE INDEX IF NOT EXISTS flight_career_facts_cr59_vs ON public.flight_career_facts (landing_vs_abs)
  WHERE is_acars AND landing_vs_abs IS NOT NULL;
CREATE INDEX IF NOT EXISTS flight_career_facts_cr59_completed ON public.flight_career_facts (completed_at);

CREATE OR REPLACE FUNCTION public.set_discord_feed_opt_out(p_opt_out boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  UPDATE public.profiles SET discord_feed_opt_out = coalesce(p_opt_out, false) WHERE id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found'; END IF;
  RETURN coalesce(p_opt_out, false);
END $$;

-- 4) Tekst bezpieczny dla Discorda (R1): bez znaków sterujących, markdown escapowany, @ i linki rozbrojone -----------------
CREATE OR REPLACE FUNCTION public.discord_escape(p text, p_max integer DEFAULT 60) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE s text;
BEGIN
  s := btrim(regexp_replace(coalesce(p, ''), '[[:cntrl:]]+', ' ', 'g'));
  IF char_length(s) > p_max THEN s := left(s, greatest(p_max - 1, 1)) || '…'; END IF;
  s := regexp_replace(s, '([\\*_~`>|\[\]()#:<])', '\\\1', 'g');
  s := replace(s, '@', '@' || chr(8203));
  RETURN s;
END $$;

-- 5) Etykiety (renderowane przy wysyłce, więc opt-out działa także na wpisy w kolejce) ------------------------------------
CREATE OR REPLACE FUNCTION public.discord_feed_who(p_user uuid, p_company uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE cs text; co text;
BEGIN
  SELECT CASE WHEN NOT p.discord_feed_opt_out AND nullif(btrim(p.callsign), '') IS NOT NULL THEN public.discord_escape(p.callsign, 24) END
    INTO cs FROM public.profiles p WHERE p.id = p_user;
  SELECT CASE WHEN NOT c.is_personal THEN public.discord_escape(c.name, 40) || ' (' || public.discord_escape(c.icao_code, 4) || ')' END
    INTO co FROM public.companies c WHERE c.id = p_company;
  RETURN CASE
    WHEN cs IS NOT NULL AND co IS NOT NULL THEN '**' || cs || '** · ' || co
    WHEN co IS NOT NULL THEN co
    WHEN cs IS NOT NULL THEN '**' || cs || '** (independent)'
    ELSE 'A SmoothSky pilot' END;
END $$;

CREATE OR REPLACE FUNCTION public.discord_feed_type_label(p_type text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT public.discord_escape(t.manufacturer || ' ' || t.model, 40) FROM public.aircraft_types t WHERE t.id = p_type),
                  public.discord_escape(p_type, 12), 'aircraft')
$$;

CREATE OR REPLACE FUNCTION public.discord_feed_airport_label(p_icao text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.discord_escape(p_icao, 8) || coalesce(' — ' || (SELECT public.discord_escape(a.name, 40) FROM public.airports a WHERE a.icao = p_icao), '')
$$;

-- Lot nadal ważny w chwili wysyłki (R4): COMPLETED, bez flag review i bez unieważnienia ACARS.
-- CR-60 (0146): Override & Settle zostawia cancellation_reason w telemetrii — lot zatwierdzony przez admina (review.state
-- = OVERRIDDEN) jest ważny (0148 / CR-59c; ta sama definicja tutaj, żeby replay 0144 jej nie cofnął).
CREATE OR REPLACE FUNCTION public.discord_feed_flight_ok(p_flight uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((
    SELECT f.status = 'COMPLETED'
       AND (NOT coalesce(f.telemetry ? 'cancellation_reason', false) OR coalesce(f.telemetry->'review'->>'state', '') = 'OVERRIDDEN')
       AND CASE WHEN jsonb_typeof(f.telemetry->'review_flags') = 'array' THEN jsonb_array_length(f.telemetry->'review_flags') = 0 ELSE true END
      FROM public.flights f WHERE f.id = p_flight), false)
$$;

-- 6) Jedyny punkt wejścia do skrzynki: nigdy nie rzuca wyjątku --------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.discord_feed_enqueue(p_kind text, p_dedup text, p_company uuid, p_subject uuid, p_ref uuid,
                                                       p_payload jsonb DEFAULT '{}'::jsonb, p_delay_min numeric DEFAULT 0)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ch text; n integer;
BEGIN
  IF coalesce((public.discord_feed_cfg('enabled'))::text, 'false') <> 'true' THEN RETURN false; END IF;
  IF coalesce(public.discord_feed_cfg('kinds')->>p_kind, 'false') <> 'true' THEN RETURN false; END IF;
  ch := coalesce(public.discord_feed_cfg('channels')->>p_kind, CASE WHEN p_kind = 'TEST' THEN coalesce(p_payload->>'channel', 'world') END);
  IF ch IS NULL THEN RETURN false; END IF;
  INSERT INTO public.discord_feed_outbox(kind, channel, dedup_key, company_id, subject_user, ref_id, payload, not_before)
  VALUES (p_kind, ch, p_dedup, p_company, p_subject, p_ref, coalesce(p_payload, '{}'::jsonb),
          now() + greatest(coalesce(p_delay_min, 0), 0) * interval '1 minute')
  ON CONFLICT (dedup_key) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'discord_feed_enqueue(%, %) failed: %', p_kind, p_dedup, SQLERRM;
  RETURN false;
END $$;

-- Cooldown na firmę i rodzaj (wpisy DROPPED się nie liczą)
CREATE OR REPLACE FUNCTION public.discord_feed_recent(p_company uuid, p_kind text, p_window interval) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.discord_feed_outbox o
                  WHERE o.company_id = p_company AND o.kind = p_kind AND o.created_at > now() - p_window AND o.status <> 'DROPPED')
$$;

-- 7) Hooki -------------------------------------------------------------------------------------------------------------
-- 7a) Fakt lądowania (0128 wstawia go przy COMMIT rozliczenia): AIRLINE_DEBUT i LANDING_RECORD
CREATE OR REPLACE FUNCTION public.cr59_fact_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.companies; delay numeric; min_nm integer; min_vs integer; prev_type integer; prev_all integer;
BEGIN
  BEGIN
    -- backfill 0128 (stare loty) nie generuje wpisów
    IF NEW.completed_at IS NULL OR NEW.completed_at < now() - interval '6 hours' OR NOT NEW.is_acars THEN RETURN NULL; END IF;
    SELECT * INTO c FROM public.companies WHERE id = NEW.company_id;
    delay := coalesce((public.discord_feed_cfg('flight_delay_min'))::text::numeric, 30);

    -- Debiut linii: pierwszy lot ACARS firmy nie-osobistej; ten sam właściciel najwyżej raz na N dni (R5)
    IF c.id IS NOT NULL AND NOT c.is_personal
       AND NOT EXISTS (SELECT 1 FROM public.flight_career_facts x WHERE x.company_id = NEW.company_id AND x.is_acars AND x.flight_id <> NEW.flight_id)
       AND NOT EXISTS (SELECT 1 FROM public.discord_feed_outbox o
                        WHERE o.kind = 'AIRLINE_DEBUT' AND o.payload->>'owner' = c.user_id::text AND o.status <> 'DROPPED'
                          AND o.created_at > now() - coalesce((public.discord_feed_cfg('debut_owner_cooldown_days'))::text::numeric, 30) * interval '1 day')
    THEN
      PERFORM public.discord_feed_enqueue('AIRLINE_DEBUT', 'debut:' || NEW.company_id, NEW.company_id, NEW.operator_id, NEW.flight_id,
        jsonb_build_object('owner', c.user_id, 'flight_id', NEW.flight_id), delay);
    END IF;

    -- Rekord lądowania (D3): per typ i/lub globalny, tylko BUTTER/SMOOTH, ≥ record_min_nm
    min_nm := coalesce((public.discord_feed_cfg('record_min_nm'))::text::integer, 20);
    min_vs := coalesce((public.discord_feed_cfg('record_min_vs'))::text::integer, 5);
    IF NEW.landing_vs_abs IS NOT NULL AND NEW.landing_vs_abs >= min_vs AND NEW.distance_nm >= min_nm
       AND coalesce(public.discord_feed_cfg('record_grades'), '["BUTTER","SMOOTH"]'::jsonb) ? NEW.landing_grade THEN
      SELECT min(x.landing_vs_abs) INTO prev_type FROM public.flight_career_facts x
       WHERE x.is_acars AND x.landing_vs_abs IS NOT NULL AND x.aircraft_type_id IS NOT DISTINCT FROM NEW.aircraft_type_id
         AND x.landing_vs_abs >= min_vs AND x.distance_nm >= min_nm AND x.flight_id <> NEW.flight_id;
      SELECT min(x.landing_vs_abs) INTO prev_all FROM public.flight_career_facts x
       WHERE x.is_acars AND x.landing_vs_abs IS NOT NULL AND x.landing_vs_abs >= min_vs AND x.distance_nm >= min_nm AND x.flight_id <> NEW.flight_id;
      IF prev_type IS NULL OR NEW.landing_vs_abs < prev_type THEN
        PERFORM public.discord_feed_enqueue('LANDING_RECORD', 'record:' || NEW.flight_id, NEW.company_id, NEW.operator_id, NEW.flight_id,
          jsonb_build_object('flight_id', NEW.flight_id, 'vs', NEW.landing_vs_abs, 'type', NEW.aircraft_type_id, 'prev_type', prev_type,
                             'prev_all', prev_all, 'global', (prev_all IS NULL OR NEW.landing_vs_abs < prev_all),
                             'origin', NEW.origin_icao, 'dest', NEW.dest_icao, 'nm', NEW.distance_nm, 'grade', NEW.landing_grade), delay);
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'cr59_fact_trigger(%) failed: %', NEW.flight_id, SQLERRM;
  END;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS cr59_feed_fact ON public.flight_career_facts;
CREATE TRIGGER cr59_feed_fact AFTER INSERT ON public.flight_career_facts FOR EACH ROW EXECUTE FUNCTION public.cr59_fact_trigger();

-- 7b) Kryzys CR-47 (tylko ACTIVE; SKIPPED/CLUSTER nie)
CREATE OR REPLACE FUNCTION public.cr59_world_event_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'ACTIVE' THEN
    PERFORM public.discord_feed_enqueue('CRISIS_NEW', 'crisis:' || NEW.id, NULL, NULL, NEW.id, '{}'::jsonb, 0);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'cr59_world_event_trigger(%) failed: %', NEW.id, SQLERRM; RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS cr59_feed_world_event ON public.world_events;
CREATE TRIGGER cr59_feed_world_event AFTER INSERT ON public.world_events FOR EACH ROW EXECUTE FUNCTION public.cr59_world_event_trigger();

-- 7c) Airlift CR-49: otwarcie, progi 50/75/100 % (tylko najwyższy przekroczony), przedłużenie, finał
CREATE OR REPLACE FUNCTION public.cr59_airlift_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE o numeric; n numeric; m integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'ACTIVE' THEN
      PERFORM public.discord_feed_enqueue('AIRLIFT_OPEN', 'airlift:' || NEW.id || ':open', NULL, NULL, NEW.id, '{}'::jsonb, 0);
    END IF;
    RETURN NULL;
  END IF;
  IF NEW.status = 'HIDDEN' THEN RETURN NULL; END IF;
  IF NEW.goal > 0 AND OLD.status = 'ACTIVE' THEN
    o := coalesce(OLD.delivered, 0) / NEW.goal * 100; n := coalesce(NEW.delivered, 0) / NEW.goal * 100;
    m := CASE WHEN o < 100 AND n >= 100 THEN 100 WHEN o < 75 AND n >= 75 THEN 75 WHEN o < 50 AND n >= 50 THEN 50 END;
    IF m IS NOT NULL THEN
      PERFORM public.discord_feed_enqueue('AIRLIFT_MILESTONE', 'airlift:' || NEW.id || ':m' || m, NULL, NULL, NEW.id,
        jsonb_build_object('milestone', m), 0);
    END IF;
  END IF;
  IF NEW.extended AND NOT coalesce(OLD.extended, false) THEN
    PERFORM public.discord_feed_enqueue('AIRLIFT_MILESTONE', 'airlift:' || NEW.id || ':ext', NULL, NULL, NEW.id,
      jsonb_build_object('extended', true), 0);
  END IF;
  IF OLD.status = 'ACTIVE' AND NEW.status IN ('SUCCEEDED','PARTIAL','FAILED') THEN
    PERFORM public.discord_feed_enqueue('AIRLIFT_DONE', 'airlift:' || NEW.id || ':done', NULL, NULL, NEW.id, '{}'::jsonb, 0);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'cr59_airlift_trigger(%) failed: %', NEW.id, SQLERRM; RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS cr59_feed_airlift_ins ON public.crisis_airlifts;
CREATE TRIGGER cr59_feed_airlift_ins AFTER INSERT ON public.crisis_airlifts FOR EACH ROW EXECUTE FUNCTION public.cr59_airlift_trigger();
DROP TRIGGER IF EXISTS cr59_feed_airlift_upd ON public.crisis_airlifts;
CREATE TRIGGER cr59_feed_airlift_upd AFTER UPDATE OF delivered, extended, status ON public.crisis_airlifts
  FOR EACH ROW EXECUTE FUNCTION public.cr59_airlift_trigger();

-- 7d) Nowa baza satelicka FBO (MAIN zakładany z firmą pomijany, Q6)
CREATE OR REPLACE FUNCTION public.cr59_fbo_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.base_type = 'SATELLITE' AND NEW.closed_at IS NULL
     AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = NEW.company_id AND NOT c.is_personal)
     AND NOT public.discord_feed_recent(NEW.company_id, 'FBO_OPEN',
           coalesce((public.discord_feed_cfg('fbo_cooldown_hours'))::text::numeric, 24) * interval '1 hour') THEN
    PERFORM public.discord_feed_enqueue('FBO_OPEN', 'fbo:' || NEW.id, NEW.company_id, NULL, NEW.id,
      jsonb_build_object('icao', NEW.airport_icao), 0);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'cr59_fbo_trigger(%) failed: %', NEW.id, SQLERRM; RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS cr59_feed_fbo ON public.company_fobs;
CREATE TRIGGER cr59_feed_fbo AFTER INSERT ON public.company_fobs FOR EACH ROW EXECUTE FUNCTION public.cr59_fbo_trigger();

-- 7e) Przeniesienie HQ (relocate_hq z 0129 zmienia home_base_icao + hq_relocated_at)
CREATE OR REPLACE FUNCTION public.cr59_hq_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.discord_feed_recent(NEW.id, 'HQ_MOVE',
       coalesce((public.discord_feed_cfg('fbo_cooldown_hours'))::text::numeric, 24) * interval '1 hour') THEN
    PERFORM public.discord_feed_enqueue('HQ_MOVE', 'hq:' || NEW.id || ':' || floor(extract(epoch FROM NEW.hq_relocated_at))::bigint, NEW.id, NULL, NEW.id,
      jsonb_build_object('from', OLD.home_base_icao, 'to', NEW.home_base_icao), 0);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'cr59_hq_trigger(%) failed: %', NEW.id, SQLERRM; RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS cr59_feed_hq ON public.companies;
CREATE TRIGGER cr59_feed_hq AFTER UPDATE OF home_base_icao ON public.companies
  FOR EACH ROW WHEN (OLD.home_base_icao IS DISTINCT FROM NEW.home_base_icao AND NOT NEW.is_personal
                     AND NEW.hq_relocated_at IS NOT NULL AND NEW.hq_relocated_at IS DISTINCT FROM OLD.hq_relocated_at)
  EXECUTE FUNCTION public.cr59_hq_trigger();

-- 7f) Rekrutacja (D9, CR-58): hiring_mode 'closed' → 'approval'/'open'. UPDATE OF obejmuje is_hiring, bo stare
--     set_company_hiring zmienia is_hiring, a hiring_mode ustawia BEFORE trigger cr58_company_hiring_sync.
CREATE OR REPLACE FUNCTION public.cr59_hiring_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.discord_feed_recent(NEW.id, 'HIRING',
       coalesce((public.discord_feed_cfg('hiring_cooldown_days'))::text::numeric, 7) * interval '1 day') THEN
    PERFORM public.discord_feed_enqueue('HIRING', 'hiring:' || NEW.id || ':' || to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSUS'),
      NEW.id, NULL, NEW.id, '{}'::jsonb, coalesce((public.discord_feed_cfg('hiring_delay_min'))::text::numeric, 10));
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'cr59_hiring_trigger(%) failed: %', NEW.id, SQLERRM; RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS cr59_feed_hiring ON public.companies;
CREATE TRIGGER cr59_feed_hiring AFTER UPDATE OF hiring_mode, is_hiring ON public.companies
  FOR EACH ROW WHEN (OLD.hiring_mode = 'closed' AND NEW.hiring_mode <> 'closed' AND NOT NEW.is_personal)
  EXECUTE FUNCTION public.cr59_hiring_trigger();

-- 8) Digest 09Z / 21Z (D4): okno 12 h [slot - 12 h, slot), pusty okres = brak wpisu ------------------------------------------
CREATE OR REPLACE FUNCTION public.discord_feed_digest_enqueue(p_slot timestamptz DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE slot timestamptz := date_trunc('hour', coalesce(p_slot, now())); n integer;
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'server job only'; END IF;
  SELECT count(*) INTO n FROM public.flight_career_facts x
   WHERE x.completed_at >= slot - interval '12 hours' AND x.completed_at < slot AND public.discord_feed_flight_ok(x.flight_id);
  IF n = 0 THEN RETURN false; END IF;
  RETURN public.discord_feed_enqueue('DIGEST', 'digest:' || to_char(slot AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24"Z"'), NULL, NULL, NULL,
    jsonb_build_object('from', slot - interval '12 hours', 'to', slot), 0);
END $$;

-- Loty okna digestu (ważne w chwili wysyłki)
CREATE OR REPLACE FUNCTION public.discord_feed_digest_rows(p_from timestamptz, p_to timestamptz) RETURNS SETOF public.flight_career_facts
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT x.* FROM public.flight_career_facts x
   WHERE x.completed_at >= p_from AND x.completed_at < p_to AND public.discord_feed_flight_ok(x.flight_id)
$$;

-- 9) Renderowanie embedu w chwili wysyłki: NULL + reason = DROPPED ----------------------------------------------------------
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

-- 10) Wysyłka (tylko cron / SQL Editor) ------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.discord_feed_flush() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.discord_feed_outbox; rr record; resp record; rend record;
        max_attempts integer; cap integer; per_ch integer; keep integer; bot text;
        used jsonb := '{}'::jsonb;           -- company_id -> wpisy przyjęte w tym przebiegu
        batch jsonb := '{}'::jsonb;          -- channel -> [[{id, embed}...], ...]
        msgs jsonb := '{}'::jsonb;           -- channel -> liczba wiadomości
        ch text; url text; req bigint; arr jsonb; ids bigint[]; k integer; n_sent integer := 0; n_drop integer := 0; n_ok integer := 0; n_retry integer := 0;
        today timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'server job only'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('cr59_discord_feed_flush')) THEN RETURN jsonb_build_object('skipped', 'locked'); END IF;
  max_attempts := coalesce((public.discord_feed_cfg('max_attempts'))::text::integer, 5);
  cap          := coalesce((public.discord_feed_cfg('max_per_company_day'))::text::integer, 3);
  per_ch       := coalesce((public.discord_feed_cfg('max_messages_per_channel'))::text::integer, 2);
  keep         := coalesce((public.discord_feed_cfg('keep_days'))::text::integer, 30);
  bot          := left(coalesce(public.discord_feed_cfg('bot_name')#>>'{}', 'SmoothSky Ops'), 80);

  -- 1) Rozliczenie poprzednich wysyłek
  FOR rr IN SELECT DISTINCT o.request_id FROM public.discord_feed_outbox o WHERE o.status = 'SENDING' AND o.request_id IS NOT NULL LOOP
    SELECT x.status_code, x.timed_out, x.error_msg INTO resp FROM net._http_response x WHERE x.id = rr.request_id;
    IF FOUND AND resp.status_code BETWEEN 200 AND 299 THEN
      UPDATE public.discord_feed_outbox SET status = 'SENT' WHERE status = 'SENDING' AND request_id = rr.request_id;
      n_ok := n_ok + 1;
    ELSIF FOUND AND (resp.status_code IS NULL OR resp.status_code = 429 OR resp.status_code >= 500 OR coalesce(resp.timed_out, false)) THEN
      UPDATE public.discord_feed_outbox
         SET status = CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'PENDING' END,
             reason = left('HTTP ' || coalesce(resp.status_code::text, 'ERR') || coalesce(' ' || resp.error_msg, ''), 200),
             not_before = now() + attempts * interval '5 minutes', request_id = NULL
       WHERE status = 'SENDING' AND request_id = rr.request_id;
      n_retry := n_retry + 1;
    ELSIF FOUND THEN
      UPDATE public.discord_feed_outbox SET status = 'FAILED', reason = 'HTTP ' || resp.status_code
       WHERE status = 'SENDING' AND request_id = rr.request_id;
      RAISE WARNING 'CR-59 Discord webhook answered HTTP % (check the Vault secret / webhook)', resp.status_code;
    ELSE
      -- brak odpowiedzi po 30 min (pg_net czyści odpowiedzi po kilku godzinach): uznajemy za wysłane, bez duplikatów
      UPDATE public.discord_feed_outbox SET status = 'SENT', reason = 'NO_RESPONSE'
       WHERE status = 'SENDING' AND request_id = rr.request_id AND sent_at < now() - interval '30 minutes';
    END IF;
  END LOOP;

  -- 2) Sprzątanie
  DELETE FROM public.discord_feed_outbox WHERE status IN ('SENT','DROPPED','FAILED') AND created_at < now() - keep * interval '1 day';

  IF coalesce((public.discord_feed_cfg('enabled'))::text, 'false') <> 'true' THEN
    RETURN jsonb_build_object('disabled', true, 'acked', n_ok, 'retry', n_retry);
  END IF;

  -- 3) Renderowanie i grupowanie
  FOR r IN SELECT * FROM public.discord_feed_outbox WHERE status = 'PENDING' AND not_before <= now() ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED LOOP
    IF batch ? r.channel AND (msgs->>r.channel)::integer >= per_ch AND jsonb_array_length(batch->r.channel->-1) >= 10 THEN
      CONTINUE;  -- kanał pełny w tym przebiegu, wpis czeka na następny
    END IF;
    IF r.company_id IS NOT NULL AND cap > 0 AND
       (SELECT count(*) FROM public.discord_feed_outbox o WHERE o.company_id = r.company_id AND o.status IN ('SENDING','SENT') AND o.sent_at >= today)
       + coalesce((used->>r.company_id::text)::integer, 0) >= cap THEN
      UPDATE public.discord_feed_outbox SET status = 'DROPPED', reason = 'CAP' WHERE id = r.id; n_drop := n_drop + 1; CONTINUE;
    END IF;
    SELECT * INTO rend FROM public.discord_feed_render(r);
    IF rend.embed IS NULL THEN
      UPDATE public.discord_feed_outbox SET status = 'DROPPED', reason = coalesce(rend.drop_reason, 'RENDER') WHERE id = r.id; n_drop := n_drop + 1; CONTINUE;
    END IF;
    IF NOT batch ? r.channel THEN batch := batch || jsonb_build_object(r.channel, '[[]]'::jsonb); msgs := msgs || jsonb_build_object(r.channel, 1); END IF;
    IF jsonb_array_length(batch->r.channel->-1) >= 10 THEN
      batch := jsonb_set(batch, ARRAY[r.channel], (batch->r.channel) || '[[]]'::jsonb);
      msgs := jsonb_set(msgs, ARRAY[r.channel], to_jsonb((msgs->>r.channel)::integer + 1));
    END IF;
    k := jsonb_array_length(batch->r.channel) - 1;
    batch := jsonb_set(batch, ARRAY[r.channel, k::text], (batch->r.channel->k) || jsonb_build_array(jsonb_build_object('id', r.id, 'embed', rend.embed)));
    IF r.company_id IS NOT NULL THEN
      used := used || jsonb_build_object(r.company_id::text, coalesce((used->>r.company_id::text)::integer, 0) + 1);
    END IF;
  END LOOP;

  -- 4) Wysyłka: jedna wiadomość = ≤ 10 embedów; webhook tylko z Vault, tylko discord.com
  FOR ch IN SELECT jsonb_object_keys(batch) LOOP
    SELECT s.decrypted_secret INTO url FROM vault.decrypted_secrets s WHERE s.name = 'discord_feed_webhook_' || ch ORDER BY s.created_at DESC LIMIT 1;
    IF url IS NULL OR url !~ '^https://(discord\.com|discordapp\.com|canary\.discord\.com|ptb\.discord\.com)/api/webhooks/[0-9]+/[A-Za-z0-9_-]+$' THEN
      UPDATE public.discord_feed_outbox SET status = 'DROPPED', reason = 'NO_WEBHOOK'
       WHERE status = 'PENDING' AND id IN (SELECT (e->>'id')::bigint FROM jsonb_array_elements(batch->ch) m, jsonb_array_elements(m) e);
      CONTINUE;
    END IF;
    FOR arr IN SELECT m FROM jsonb_array_elements(batch->ch) m WHERE jsonb_array_length(m) > 0 LOOP
      SELECT array_agg((e->>'id')::bigint) INTO ids FROM jsonb_array_elements(arr) e;
      req := net.http_post(
        url := url,
        body := jsonb_build_object('username', bot, 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb),
                                   'embeds', (SELECT jsonb_agg(e->'embed') FROM jsonb_array_elements(arr) e)),
        headers := jsonb_build_object('Content-Type', 'application/json', 'User-Agent', 'SmoothSky-DiscordFeed/1.0'),
        timeout_milliseconds := 8000);
      UPDATE public.discord_feed_outbox SET status = 'SENDING', request_id = req, sent_at = now(), attempts = attempts + 1, reason = NULL
       WHERE status = 'PENDING' AND id = ANY (ids);
      n_sent := n_sent + coalesce(array_length(ids, 1), 0);
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object('sent', n_sent, 'dropped', n_drop, 'acked', n_ok, 'retry', n_retry);
END $$;

-- 11) Test webhooka i podgląd dla admina -----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.discord_feed_test(p_channel text DEFAULT 'world') RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'server job only'; END IF;
  IF p_channel NOT IN ('world','airlines','logbook') THEN RAISE EXCEPTION 'unknown channel %', p_channel; END IF;
  RETURN public.discord_feed_enqueue('TEST', 'test:' || p_channel || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS'), NULL, NULL, NULL,
    jsonb_build_object('channel', p_channel), 0);
END $$;

CREATE OR REPLACE FUNCTION public.discord_feed_preview(p_limit integer DEFAULT 20)
RETURNS TABLE (id bigint, kind text, channel text, status text, not_before timestamptz, reason text, embed jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN RAISE EXCEPTION 'admin only'; END IF;
  RETURN QUERY
    SELECT o.id, o.kind, o.channel, o.status, o.not_before, coalesce(o.reason, (public.discord_feed_render(o)).drop_reason),
           CASE WHEN o.status = 'PENDING' THEN (public.discord_feed_render(o)).embed END
      FROM public.discord_feed_outbox o ORDER BY o.id DESC LIMIT least(greatest(coalesce(p_limit, 20), 1), 100);
END $$;

-- 12) Uprawnienia: wszystko serwerowe, poza opt-out (gracz) i podglądem (admin) ------------------------------------------------
REVOKE ALL ON FUNCTION public.discord_feed_cfg(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_escape(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_who(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_type_label(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_airport_label(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_flight_ok(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_enqueue(text, text, uuid, uuid, uuid, jsonb, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_recent(uuid, text, interval) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cr59_fact_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cr59_world_event_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cr59_airlift_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cr59_fbo_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cr59_hq_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cr59_hiring_trigger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_digest_rows(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_digest_enqueue(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_render(public.discord_feed_outbox) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_flush() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_test(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.discord_feed_preview(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discord_feed_preview(integer) TO authenticated;
REVOKE ALL ON FUNCTION public.set_discord_feed_opt_out(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_discord_feed_opt_out(boolean) TO authenticated;

-- 13) Harmonogram (cron.schedule z istniejącą nazwą aktualizuje job, więc replay nie duplikuje) --------------------------------
DO $$ BEGIN
  PERFORM cron.schedule('smoothsky-discord-feed',   '*/5 * * * *', 'SELECT public.discord_feed_flush()');
  PERFORM cron.schedule('smoothsky-discord-digest', '0 9,21 * * *', 'SELECT public.discord_feed_digest_enqueue(); SELECT public.discord_feed_flush()');
END $$;

COMMIT;
