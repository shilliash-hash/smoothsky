-- 0174_cr81_alliances.sql — CR-81 etap 1: sojusze linii graczy (czysto społeczne, ZERO przepływu SC)
-- Ręczna, powtarzalna migracja (psql / Supabase SQL Editor). Wymaga: 0114/0118 (specialization_flight_facts), 0128 (flight_career_facts),
-- 0154 (league_seasons, league_season_exclusions), 0172 (CR-80: sc_flow_eligible, sc_flow_linked), company_fobs, is_admin(), pg_cron.
-- Funkcja jest WYŁĄCZONA: `alliances_enabled` = false; widzą ją tylko admin i testerzy z `alliance_beta_users`.
--
-- Decyzje (Maciek, 2026-12-17/18; raport audits/alliances-2026-12-17): D1 całość od razu (etap 2 = 0175), D2 maks. 6 linii,
-- D3 Alliance Cup = godziny ACARS × jakość lądowania, liczą się 3 najlepsze linie, D4 karencja 14 dni po odejściu,
-- D5 próg wiarygodnego konta = sc_flow_eligible (CR-80), D7 nigdy wspólny skarbiec, D8 nagrody kosmetyczne,
-- D10 dwie linie jednego sojuszu nie mogą mieć aktywnego FBO na tym samym lotnisku (odmowa, nigdy przymusowa przeprowadzka).
--
-- Czego ta migracja NIE robi: nie dotyka company_ledger, pilot_ledger, wycen, rozliczeń lotów, reguł lig CR-64 (Cup czyta te same fakty),
-- puli lotnisk, Airlift, reputacji. Żaden FK do companies (CR-80: KEY SHARE czekałby na FOR UPDATE w rozliczeniu).
--
-- Kolejność blokad (wszystkie ścieżki): wiersze companies (FOR UPDATE) → advisory lock sojuszu. Nigdy odwrotnie.
--
-- Rollback (dane = historia, wyeksportuj trofea jeśli chcesz je zachować):
--   SELECT cron.unschedule('smoothsky-alliance-cup');
--   DROP TRIGGER IF EXISTS alliance_fbo_guard ON public.company_fobs;
--   (Dossier: ponownie uruchom definicję get_public_company_profile z 0154)

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.specialization_flight_facts') IS NULL THEN RAISE EXCEPTION '0174 needs 0114/0118 first'; END IF;
  IF to_regclass('public.flight_career_facts') IS NULL THEN RAISE EXCEPTION '0174 needs 0128 first'; END IF;
  IF to_regclass('public.league_seasons') IS NULL OR to_regclass('public.league_season_exclusions') IS NULL THEN RAISE EXCEPTION '0174 needs 0154 (CR-64) first'; END IF;
  IF to_regprocedure('public.sc_flow_eligible(uuid)') IS NULL OR to_regprocedure('public.sc_flow_linked(uuid,uuid)') IS NULL THEN RAISE EXCEPTION '0174 needs 0172 (CR-80) first'; END IF;
  IF to_regclass('public.company_fobs') IS NULL THEN RAISE EXCEPTION '0174 needs company_fobs'; END IF;
  IF to_regprocedure('public.is_admin()') IS NULL THEN RAISE EXCEPTION '0174 needs public.is_admin()'; END IF;
END $$;

-- 1) Konfiguracja -----------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('alliances_enabled',               'false', 'CR-81: master switch. false = only admins and alliance_beta_users see alliances.'),
 ('alliance_max_members',            '6',     'CR-81 D2: maximum airlines in one alliance.'),
 ('alliance_cup_counted_members',    '3',     'CR-81 D3: the Alliance Cup score is the sum of the N best airlines.'),
 ('alliance_cup_min_member_flights', '5',     'CR-81: ACARS flights an airline needs in the season (while a member) to count towards the Cup.'),
 ('alliance_cup_min_members',        '2',     'CR-81: counted airlines an alliance needs to appear in the Cup table / earn a trophy.'),
 ('alliance_leave_cooldown_days',    '14',    'CR-81 D4: days before someone who left (or dissolved an alliance as lead) may create/join another.'),
 ('alliance_kick_rejoin_days',       '30',    'CR-81: days before a removed airline may rejoin the same alliance.'),
 ('alliance_name_reserve_days',      '30',    'CR-81: days a dissolved alliance keeps its name and tag reserved.'),
 ('alliance_lead_inactive_days',     '30',    'CR-81: lead with no ACARS flight for this long hands the role to the longest-serving member.'),
 ('alliance_invite_expiry_days',     '14',    'CR-81: pending invitations expire after this many days.')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.alliance_config_ok(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN k = 'alliances_enabled' THEN jsonb_typeof(v) = 'boolean'
    WHEN k NOT LIKE 'alliance\_%' THEN true
    WHEN v IS NULL OR jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,4}$' THEN false
    WHEN k = 'alliance_max_members'            THEN (v #>> '{}')::int BETWEEN 2 AND 12
    WHEN k = 'alliance_cup_counted_members'    THEN (v #>> '{}')::int BETWEEN 1 AND 12
    WHEN k = 'alliance_cup_min_member_flights' THEN (v #>> '{}')::int BETWEEN 1 AND 200
    WHEN k = 'alliance_cup_min_members'        THEN (v #>> '{}')::int BETWEEN 1 AND 12
    WHEN k = 'alliance_leave_cooldown_days'    THEN (v #>> '{}')::int BETWEEN 0 AND 90
    WHEN k = 'alliance_kick_rejoin_days'       THEN (v #>> '{}')::int BETWEEN 0 AND 180
    WHEN k = 'alliance_name_reserve_days'      THEN (v #>> '{}')::int BETWEEN 0 AND 180
    WHEN k = 'alliance_lead_inactive_days'     THEN (v #>> '{}')::int BETWEEN 7 AND 365
    WHEN k = 'alliance_invite_expiry_days'     THEN (v #>> '{}')::int BETWEEN 1 AND 60
    ELSE false END
$$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'alliance_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT alliance_config_bounds CHECK (public.alliance_config_ok(key, value));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.alliance_cfg(k text, d int) RETURNS int
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce((SELECT CASE WHEN jsonb_typeof(value) = 'number' AND (value #>> '{}') ~ '^[0-9]{1,4}$' THEN (value #>> '{}')::int END
                     FROM public.economy_config WHERE key = k), d)
$$;

-- 2) Tabele (server-only; brak FK do companies) -------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.alliances (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL CHECK (char_length(name) BETWEEN 3 AND 32),
  tag                text NOT NULL CHECK (tag ~ '^[A-Z0-9]{2,4}$'),
  founder_company_id uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  disbanded_at       timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS alliances_name_active ON public.alliances (lower(name)) WHERE disbanded_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS alliances_tag_active  ON public.alliances (tag) WHERE disbanded_at IS NULL;
CREATE INDEX IF NOT EXISTS alliances_disbanded ON public.alliances (disbanded_at) WHERE disbanded_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.alliance_memberships (
  id          bigserial PRIMARY KEY,
  alliance_id uuid NOT NULL REFERENCES public.alliances(id),
  company_id  uuid NOT NULL,
  user_id     uuid NOT NULL,
  role        text NOT NULL CHECK (role IN ('LEAD','MEMBER')),
  joined_at   timestamptz NOT NULL DEFAULT now(),
  left_at     timestamptz,
  left_reason text CHECK (left_reason IN ('LEFT','KICKED','DISBANDED','DISBANDED_LEAD','ADMIN')),
  CHECK ((left_at IS NULL) = (left_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS alliance_memberships_company_active ON public.alliance_memberships (company_id) WHERE left_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS alliance_memberships_user_active    ON public.alliance_memberships (user_id)    WHERE left_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS alliance_memberships_one_lead       ON public.alliance_memberships (alliance_id) WHERE left_at IS NULL AND role = 'LEAD';
CREATE INDEX IF NOT EXISTS alliance_memberships_alliance_active ON public.alliance_memberships (alliance_id) WHERE left_at IS NULL;
CREATE INDEX IF NOT EXISTS alliance_memberships_user_left ON public.alliance_memberships (user_id, left_at DESC) WHERE left_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS alliance_memberships_company_time ON public.alliance_memberships (company_id, joined_at);

CREATE TABLE IF NOT EXISTS public.alliance_invites (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alliance_id uuid NOT NULL REFERENCES public.alliances(id),
  company_id  uuid NOT NULL,
  invited_by  uuid NOT NULL,
  status      text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','DECLINED','EXPIRED','CANCELLED')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS alliance_invites_pending_pair ON public.alliance_invites (alliance_id, company_id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS alliance_invites_company_pending ON public.alliance_invites (company_id) WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS public.alliance_events (
  id          bigserial PRIMARY KEY,
  alliance_id uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('CREATED','JOINED','LEFT','KICKED','LEAD_TRANSFERRED','LEAD_AUTO_TRANSFERRED','DISBANDED','ADMIN_ACTION')),
  company_id  uuid,
  by_user     uuid,
  by_admin    boolean NOT NULL DEFAULT false,
  detail      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alliance_events_alliance ON public.alliance_events (alliance_id, id DESC);

CREATE TABLE IF NOT EXISTS public.alliance_beta_users (
  user_id    uuid PRIMARY KEY,
  added_by   uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.alliance_season_ranks (
  season_id       uuid NOT NULL REFERENCES public.league_seasons(id) ON DELETE CASCADE,
  alliance_id     uuid NOT NULL,
  rank            integer NOT NULL,
  points          numeric NOT NULL,
  flights         integer NOT NULL DEFAULT 0,
  members_counted integer NOT NULL DEFAULT 0,
  PRIMARY KEY (season_id, alliance_id)
);
CREATE INDEX IF NOT EXISTS alliance_season_ranks_order ON public.alliance_season_ranks (season_id, points DESC, alliance_id);

CREATE TABLE IF NOT EXISTS public.alliance_season_members (
  season_id   uuid NOT NULL REFERENCES public.league_seasons(id) ON DELETE CASCADE,
  company_id  uuid NOT NULL,
  alliance_id uuid NOT NULL,
  points      numeric NOT NULL,
  flights     integer NOT NULL DEFAULT 0,
  counted     boolean NOT NULL DEFAULT false,
  PRIMARY KEY (season_id, company_id, alliance_id)
);
CREATE INDEX IF NOT EXISTS alliance_season_members_alliance ON public.alliance_season_members (season_id, alliance_id);

CREATE TABLE IF NOT EXISTS public.alliance_season_state (
  season_id    uuid PRIMARY KEY REFERENCES public.league_seasons(id) ON DELETE CASCADE,
  refreshed_at timestamptz,
  finalized_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.alliance_trophies (
  id             bigserial PRIMARY KEY,
  season_id      uuid NOT NULL REFERENCES public.league_seasons(id),
  place          smallint NOT NULL CHECK (place BETWEEN 1 AND 3),
  alliance_id    uuid NOT NULL,
  alliance_name  text NOT NULL,
  alliance_tag   text NOT NULL,
  points         numeric NOT NULL,
  members_counted integer NOT NULL,
  awarded_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  revoked_reason text,
  UNIQUE (season_id, alliance_id)
);

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS alliance_pending integer NOT NULL DEFAULT 0;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS alliance_notice  text;

-- Historia jest dowodem: zdarzenia append-only, trofea zamrożone (tylko flaga cofnięcia).
CREATE OR REPLACE FUNCTION public.alliance_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'alliance_events is append-only' USING ERRCODE = '42501'; END $$;
DROP TRIGGER IF EXISTS alliance_events_append_only ON public.alliance_events;
CREATE TRIGGER alliance_events_append_only BEFORE UPDATE OR DELETE ON public.alliance_events
  FOR EACH ROW EXECUTE FUNCTION public.alliance_events_append_only();

CREATE OR REPLACE FUNCTION public.alliance_trophies_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Alliance trophies cannot be deleted (revoke instead)' USING ERRCODE = '42501'; END IF;
  IF (NEW.season_id, NEW.place, NEW.alliance_id, NEW.alliance_name, NEW.alliance_tag, NEW.points, NEW.members_counted, NEW.awarded_at)
     IS DISTINCT FROM (OLD.season_id, OLD.place, OLD.alliance_id, OLD.alliance_name, OLD.alliance_tag, OLD.points, OLD.members_counted, OLD.awarded_at)
    THEN RAISE EXCEPTION 'Alliance trophies are frozen (only revoked_at / revoked_reason may change)' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS alliance_trophies_guard ON public.alliance_trophies;
CREATE TRIGGER alliance_trophies_guard BEFORE UPDATE OR DELETE ON public.alliance_trophies
  FOR EACH ROW EXECUTE FUNCTION public.alliance_trophies_guard();

ALTER TABLE public.alliances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alliance_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alliance_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alliance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alliance_beta_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alliance_season_ranks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alliance_season_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alliance_season_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alliance_trophies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.alliances, public.alliance_memberships, public.alliance_invites, public.alliance_events, public.alliance_beta_users,
  public.alliance_season_ranks, public.alliance_season_members, public.alliance_season_state, public.alliance_trophies FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.alliances, public.alliance_memberships, public.alliance_invites, public.alliance_events, public.alliance_beta_users,
  public.alliance_season_ranks, public.alliance_season_members, public.alliance_season_state, public.alliance_trophies TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- 3) Pomocnicze ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.alliances_on(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_user IS NOT NULL AND (
    coalesce((SELECT (value #>> '{}') = 'true' FROM public.economy_config WHERE key = 'alliances_enabled'), false)
    OR EXISTS (SELECT 1 FROM public.alliance_beta_users b WHERE b.user_id = p_user)
    OR (p_user IS NOT DISTINCT FROM auth.uid() AND public.is_admin()))
$$;
REVOKE ALL ON FUNCTION public.alliances_on(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.alliance_lock(p_alliance uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('alliance:' || p_alliance::text, 0))
$$;
REVOKE ALL ON FUNCTION public.alliance_lock(uuid) FROM PUBLIC, anon, authenticated;

-- D10: lotniska, na których `p_company` ma aktywne FBO (HQ lub Satellite; zamykane do `closed_at` też) i inna aktywna linia sojuszu też.
CREATE OR REPLACE FUNCTION public.alliance_fbo_conflicts(p_company uuid, p_alliance uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(array_agg(DISTINCT f.airport_icao ORDER BY f.airport_icao), '{}')
    FROM public.company_fobs f
   WHERE f.company_id = p_company AND f.closed_at IS NULL
     AND EXISTS (SELECT 1 FROM public.alliance_memberships m
                   JOIN public.company_fobs g ON g.company_id = m.company_id AND g.closed_at IS NULL AND g.airport_icao = f.airport_icao
                  WHERE m.alliance_id = p_alliance AND m.left_at IS NULL AND m.company_id <> p_company)
$$;
REVOKE ALL ON FUNCTION public.alliance_fbo_conflicts(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- D10 przy otwarciu FBO (manage_fob, relocate_hq w trybie otwarcia, CR-45): jedno miejsce, bez patchowania istniejących funkcji.
CREATE OR REPLACE FUNCTION public.alliance_fbo_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a uuid; clash text;
BEGIN
  IF NEW.closed_at IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.closed_at IS NULL AND OLD.airport_icao IS NOT DISTINCT FROM NEW.airport_icao THEN RETURN NEW; END IF;
  SELECT m.alliance_id INTO a FROM public.alliance_memberships m WHERE m.company_id = NEW.company_id AND m.left_at IS NULL;
  IF a IS NULL THEN RETURN NEW; END IF;
  PERFORM public.alliance_lock(a);
  SELECT c.name INTO clash FROM public.alliance_memberships m JOIN public.company_fobs g ON g.company_id = m.company_id AND g.closed_at IS NULL
    JOIN public.companies c ON c.id = m.company_id
   WHERE m.alliance_id = a AND m.left_at IS NULL AND m.company_id <> NEW.company_id AND g.airport_icao = NEW.airport_icao AND g.id <> NEW.id LIMIT 1;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION 'Alliance rule: % already has a base at % — one airline per airport in an alliance', clash, NEW.airport_icao USING ERRCODE = 'P0481';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS alliance_fbo_guard ON public.company_fobs;
CREATE TRIGGER alliance_fbo_guard BEFORE INSERT OR UPDATE OF airport_icao, closed_at ON public.company_fobs
  FOR EACH ROW EXECUTE FUNCTION public.alliance_fbo_guard();

CREATE OR REPLACE FUNCTION public.alliance_cooldown_until(p_user uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT max(m.left_at) + make_interval(days => public.alliance_cfg('alliance_leave_cooldown_days', 14))
    FROM public.alliance_memberships m
   WHERE m.user_id = p_user AND m.left_reason IN ('LEFT','DISBANDED_LEAD')
     AND m.left_at > now() - make_interval(days => public.alliance_cfg('alliance_leave_cooldown_days', 14))
$$;
REVOKE ALL ON FUNCTION public.alliance_cooldown_until(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.alliance_event(p_alliance uuid, p_kind text, p_company uuid, p_by uuid, p_admin boolean, p_detail text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.alliance_events (alliance_id, kind, company_id, by_user, by_admin, detail) VALUES (p_alliance, p_kind, p_company, p_by, p_admin, left(p_detail, 300))
$$;
REVOKE ALL ON FUNCTION public.alliance_event(uuid, text, uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;

-- Wspólna procedura rozwiązania (gracz-lider albo admin). Wywołujący MUSI mieć już zablokowane wiersze companies.
CREATE OR REPLACE FUNCTION public.alliance_do_disband(p_alliance uuid, p_by uuid, p_admin boolean, p_reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int; a public.alliances%ROWTYPE;
BEGIN
  PERFORM public.alliance_lock(p_alliance);
  SELECT * INTO a FROM public.alliances WHERE id = p_alliance FOR UPDATE;
  IF NOT FOUND OR a.disbanded_at IS NOT NULL THEN RAISE EXCEPTION 'Alliance not found' USING ERRCODE = '22023'; END IF;
  UPDATE public.companies c SET alliance_notice = 'Alliance [' || a.tag || '] ' || a.name || ' was dissolved.'
   WHERE c.id IN (SELECT company_id FROM public.alliance_memberships WHERE alliance_id = p_alliance AND left_at IS NULL);
  UPDATE public.alliance_memberships SET left_at = now(),
         left_reason = CASE WHEN p_admin THEN 'ADMIN' WHEN role = 'LEAD' THEN 'DISBANDED_LEAD' ELSE 'DISBANDED' END
   WHERE alliance_id = p_alliance AND left_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.alliance_invites SET status = 'CANCELLED', decided_at = now() WHERE alliance_id = p_alliance AND status = 'PENDING';
  UPDATE public.companies c SET alliance_pending = (SELECT count(*) FROM public.alliance_invites i WHERE i.company_id = c.id AND i.status = 'PENDING')
   WHERE c.alliance_pending > 0 AND NOT EXISTS (SELECT 1 FROM public.alliance_invites i WHERE i.company_id = c.id AND i.status = 'PENDING');
  UPDATE public.alliances SET disbanded_at = now() WHERE id = p_alliance;
  PERFORM public.alliance_event(p_alliance, 'DISBANDED', NULL, p_by, p_admin, p_reason);
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.alliance_do_disband(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;

-- 4) RPC gracza -----------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.alliance_create(p_name text, p_tag text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c public.companies%ROWTYPE; nm text := btrim(coalesce(p_name, '')); tg text := upper(btrim(coalesce(p_tag, ''))); aid uuid; cd timestamptz; rd int := public.alliance_cfg('alliance_name_reserve_days', 30);
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.alliances_on(uid) THEN RAISE EXCEPTION 'Alliances are not open yet' USING ERRCODE = '42501'; END IF;
  SELECT * INTO c FROM public.companies WHERE user_id = uid AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only airline owners can found an alliance'; END IF;
  IF char_length(nm) < 3 OR char_length(nm) > 32 THEN RAISE EXCEPTION 'Alliance name must be 3 to 32 characters'; END IF;
  IF tg !~ '^[A-Z0-9]{2,4}$' THEN RAISE EXCEPTION 'Alliance tag must be 2 to 4 letters or digits'; END IF;
  IF NOT public.sc_flow_eligible(uid) THEN RAISE EXCEPTION 'Your account needs a few days of history and settled ACARS flights before it can found an alliance'; END IF;
  IF EXISTS (SELECT 1 FROM public.alliance_memberships WHERE user_id = uid AND left_at IS NULL) THEN RAISE EXCEPTION 'You are already in an alliance'; END IF;
  cd := public.alliance_cooldown_until(uid);
  IF cd IS NOT NULL THEN RAISE EXCEPTION 'You can join or found an alliance again after %', to_char(cd, 'YYYY-MM-DD HH24:MI "UTC"'); END IF;
  IF EXISTS (SELECT 1 FROM public.alliances WHERE (lower(name) = lower(nm) OR tag = tg) AND (disbanded_at IS NULL OR disbanded_at > now() - make_interval(days => rd))) THEN
    RAISE EXCEPTION 'That alliance name or tag is taken'; END IF;
  INSERT INTO public.alliances (name, tag, founder_company_id) VALUES (nm, tg, c.id) RETURNING id INTO aid;
  PERFORM public.alliance_lock(aid);
  INSERT INTO public.alliance_memberships (alliance_id, company_id, user_id, role) VALUES (aid, c.id, uid, 'LEAD');
  UPDATE public.alliance_invites SET status = 'CANCELLED', decided_at = now() WHERE company_id = c.id AND status = 'PENDING';
  UPDATE public.companies SET alliance_pending = 0, alliance_notice = NULL WHERE id = c.id;
  PERFORM public.alliance_event(aid, 'CREATED', c.id, uid, false, nm || ' [' || tg || ']');
  RETURN aid;
END $$;

CREATE OR REPLACE FUNCTION public.alliance_invite(p_company uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); me public.companies%ROWTYPE; t public.companies%ROWTYPE; m public.alliance_memberships%ROWTYPE; iid uuid; conf text[]; n int;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.alliances_on(uid) THEN RAISE EXCEPTION 'Alliances are not open yet' USING ERRCODE = '42501'; END IF;
  SELECT * INTO me FROM public.companies WHERE user_id = uid AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No airline'; END IF;
  SELECT * INTO m FROM public.alliance_memberships WHERE company_id = me.id AND left_at IS NULL;
  IF NOT FOUND OR m.role <> 'LEAD' THEN RAISE EXCEPTION 'Only the alliance lead can invite'; END IF;
  SELECT * INTO t FROM public.companies WHERE id = p_company AND NOT is_personal FOR UPDATE;
  IF NOT FOUND OR t.id = me.id THEN RAISE EXCEPTION 'Airline not found'; END IF;
  IF NOT public.alliances_on(t.user_id) THEN RAISE EXCEPTION 'That airline cannot be invited yet'; END IF;
  IF EXISTS (SELECT 1 FROM public.alliance_memberships WHERE user_id = t.user_id AND left_at IS NULL) THEN RAISE EXCEPTION 'That airline is already in an alliance'; END IF;
  SELECT count(*) INTO n FROM public.alliance_memberships WHERE alliance_id = m.alliance_id AND left_at IS NULL;
  IF n >= public.alliance_cfg('alliance_max_members', 6) THEN RAISE EXCEPTION 'The alliance is full'; END IF;
  IF EXISTS (SELECT 1 FROM public.alliance_memberships x WHERE x.alliance_id = m.alliance_id AND x.left_at IS NULL AND public.sc_flow_linked(x.user_id, t.user_id)) THEN
    RAISE EXCEPTION 'That airline cannot join this alliance'; END IF;
  IF EXISTS (SELECT 1 FROM public.alliance_memberships x WHERE x.alliance_id = m.alliance_id AND x.user_id = t.user_id AND x.left_reason = 'KICKED'
              AND x.left_at > now() - make_interval(days => public.alliance_cfg('alliance_kick_rejoin_days', 30))) THEN
    RAISE EXCEPTION 'That airline was removed recently and cannot be invited yet'; END IF;
  conf := public.alliance_fbo_conflicts(t.id, m.alliance_id);
  IF array_length(conf, 1) > 0 THEN RAISE EXCEPTION 'That airline has a base at % where another member already has one', array_to_string(conf, ', '); END IF;
  INSERT INTO public.alliance_invites (alliance_id, company_id, invited_by) VALUES (m.alliance_id, t.id, uid)
    ON CONFLICT (alliance_id, company_id) WHERE status = 'PENDING' DO NOTHING RETURNING id INTO iid;
  IF iid IS NULL THEN RAISE EXCEPTION 'That airline already has a pending invitation'; END IF;
  UPDATE public.companies SET alliance_pending = (SELECT count(*) FROM public.alliance_invites i WHERE i.company_id = t.id AND i.status = 'PENDING') WHERE id = t.id;
  RETURN iid;
END $$;

-- Zaproszenie po kodzie ICAO linii (lider nie zna UUID cudzej firmy). Bez blokad: samo wyszukanie, resztę robi alliance_invite.
CREATE OR REPLACE FUNCTION public.alliance_invite_by_icao(p_icao text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.alliances_on(auth.uid()) THEN RAISE EXCEPTION 'Alliances are not open yet' USING ERRCODE = '42501'; END IF;
  SELECT id INTO cid FROM public.companies WHERE icao_code = upper(btrim(coalesce(p_icao, ''))) AND NOT is_personal;
  IF cid IS NULL THEN RAISE EXCEPTION 'Airline not found'; END IF;
  RETURN public.alliance_invite(cid);
END $$;

CREATE OR REPLACE FUNCTION public.alliance_respond(p_invite uuid, p_accept boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c public.companies%ROWTYPE; i public.alliance_invites%ROWTYPE; a public.alliances%ROWTYPE; cd timestamptz; conf text[]; n int;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO c FROM public.companies WHERE user_id = uid AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No airline'; END IF;
  SELECT * INTO i FROM public.alliance_invites WHERE id = p_invite AND company_id = c.id AND status = 'PENDING' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invitation not found'; END IF;
  IF i.created_at < now() - make_interval(days => public.alliance_cfg('alliance_invite_expiry_days', 14)) THEN
    UPDATE public.alliance_invites SET status = 'EXPIRED', decided_at = now() WHERE id = i.id;
    UPDATE public.companies SET alliance_pending = (SELECT count(*) FROM public.alliance_invites x WHERE x.company_id = c.id AND x.status = 'PENDING') WHERE id = c.id;
    RETURN jsonb_build_object('ok', false, 'reason', 'EXPIRED');
  END IF;
  IF NOT p_accept THEN
    UPDATE public.alliance_invites SET status = 'DECLINED', decided_at = now() WHERE id = i.id;
    UPDATE public.companies SET alliance_pending = (SELECT count(*) FROM public.alliance_invites x WHERE x.company_id = c.id AND x.status = 'PENDING') WHERE id = c.id;
    RETURN jsonb_build_object('ok', true, 'accepted', false);
  END IF;
  IF NOT public.alliances_on(uid) THEN RAISE EXCEPTION 'Alliances are not open yet' USING ERRCODE = '42501'; END IF;
  IF NOT public.sc_flow_eligible(uid) THEN RAISE EXCEPTION 'Your account needs a few days of history and settled ACARS flights before it can join an alliance'; END IF;
  IF EXISTS (SELECT 1 FROM public.alliance_memberships WHERE user_id = uid AND left_at IS NULL) THEN RAISE EXCEPTION 'You are already in an alliance'; END IF;
  cd := public.alliance_cooldown_until(uid);
  IF cd IS NOT NULL THEN RAISE EXCEPTION 'You can join or found an alliance again after %', to_char(cd, 'YYYY-MM-DD HH24:MI "UTC"'); END IF;
  PERFORM public.alliance_lock(i.alliance_id);
  SELECT * INTO a FROM public.alliances WHERE id = i.alliance_id;
  IF NOT FOUND OR a.disbanded_at IS NOT NULL THEN
    UPDATE public.alliance_invites SET status = 'CANCELLED', decided_at = now() WHERE id = i.id;
    RAISE EXCEPTION 'That alliance no longer exists'; END IF;
  SELECT count(*) INTO n FROM public.alliance_memberships WHERE alliance_id = a.id AND left_at IS NULL;
  IF n >= public.alliance_cfg('alliance_max_members', 6) THEN RAISE EXCEPTION 'The alliance is full'; END IF;
  IF EXISTS (SELECT 1 FROM public.alliance_memberships x WHERE x.alliance_id = a.id AND x.left_at IS NULL AND public.sc_flow_linked(x.user_id, uid)) THEN
    RAISE EXCEPTION 'You cannot join this alliance'; END IF;
  IF EXISTS (SELECT 1 FROM public.alliance_memberships x WHERE x.alliance_id = a.id AND x.user_id = uid AND x.left_reason = 'KICKED'
              AND x.left_at > now() - make_interval(days => public.alliance_cfg('alliance_kick_rejoin_days', 30))) THEN
    RAISE EXCEPTION 'You were removed from this alliance recently and cannot rejoin yet'; END IF;
  conf := public.alliance_fbo_conflicts(c.id, a.id);
  IF array_length(conf, 1) > 0 THEN
    RAISE EXCEPTION 'Alliance rule: close or relocate your base at % first (another member already has one there)', array_to_string(conf, ', ') USING ERRCODE = 'P0481'; END IF;
  INSERT INTO public.alliance_memberships (alliance_id, company_id, user_id, role) VALUES (a.id, c.id, uid, 'MEMBER');
  UPDATE public.alliance_invites SET status = CASE WHEN id = i.id THEN 'ACCEPTED' ELSE 'CANCELLED' END, decided_at = now()
   WHERE company_id = c.id AND status = 'PENDING';
  UPDATE public.companies SET alliance_pending = 0, alliance_notice = NULL WHERE id = c.id;
  PERFORM public.alliance_event(a.id, 'JOINED', c.id, uid, false, NULL);
  RETURN jsonb_build_object('ok', true, 'accepted', true, 'alliance_id', a.id);
END $$;

CREATE OR REPLACE FUNCTION public.alliance_leave() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c public.companies%ROWTYPE; m public.alliance_memberships%ROWTYPE; others int; res text;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO c FROM public.companies WHERE user_id = uid AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No airline'; END IF;
  SELECT * INTO m FROM public.alliance_memberships WHERE company_id = c.id AND left_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'You are not in an alliance'; END IF;
  PERFORM public.alliance_lock(m.alliance_id);
  SELECT count(*) INTO others FROM public.alliance_memberships WHERE alliance_id = m.alliance_id AND left_at IS NULL AND id <> m.id;
  IF m.role = 'LEAD' AND others > 0 THEN RAISE EXCEPTION 'Hand the lead to another member first, or dissolve the alliance'; END IF;
  UPDATE public.alliance_memberships SET left_at = now(), left_reason = 'LEFT' WHERE id = m.id;
  PERFORM public.alliance_event(m.alliance_id, 'LEFT', c.id, uid, false, NULL);
  IF others = 0 THEN
    UPDATE public.alliances SET disbanded_at = now() WHERE id = m.alliance_id;
    UPDATE public.alliance_invites SET status = 'CANCELLED', decided_at = now() WHERE alliance_id = m.alliance_id AND status = 'PENDING';
    PERFORM public.alliance_event(m.alliance_id, 'DISBANDED', c.id, uid, false, 'last member left');
    res := 'DISBANDED';
  ELSE res := 'LEFT'; END IF;
  RETURN jsonb_build_object('ok', true, 'result', res);
END $$;

CREATE OR REPLACE FUNCTION public.alliance_kick(p_company uuid, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); me public.companies%ROWTYPE; t public.companies%ROWTYPE; m public.alliance_memberships%ROWTYPE; tm public.alliance_memberships%ROWTYPE; a public.alliances%ROWTYPE; why text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO me FROM public.companies WHERE user_id = uid AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No airline'; END IF;
  SELECT * INTO t FROM public.companies WHERE id = p_company AND NOT is_personal FOR UPDATE;
  IF NOT FOUND OR t.id = me.id THEN RAISE EXCEPTION 'Airline not found'; END IF;
  SELECT * INTO m FROM public.alliance_memberships WHERE company_id = me.id AND left_at IS NULL;
  IF NOT FOUND OR m.role <> 'LEAD' THEN RAISE EXCEPTION 'Only the alliance lead can remove a member'; END IF;
  PERFORM public.alliance_lock(m.alliance_id);
  SELECT * INTO tm FROM public.alliance_memberships WHERE company_id = t.id AND alliance_id = m.alliance_id AND left_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'That airline is not in your alliance'; END IF;
  SELECT * INTO a FROM public.alliances WHERE id = m.alliance_id;
  UPDATE public.alliance_memberships SET left_at = now(), left_reason = 'KICKED' WHERE id = tm.id;
  UPDATE public.companies SET alliance_notice = 'You were removed from [' || a.tag || '] ' || a.name || coalesce(': ' || left(why, 200), '.') WHERE id = t.id;
  PERFORM public.alliance_event(a.id, 'KICKED', t.id, uid, false, why);
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.alliance_transfer_lead(p_company uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); me public.companies%ROWTYPE; m public.alliance_memberships%ROWTYPE; tm public.alliance_memberships%ROWTYPE;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO me FROM public.companies WHERE user_id = uid AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No airline'; END IF;
  SELECT * INTO m FROM public.alliance_memberships WHERE company_id = me.id AND left_at IS NULL;
  IF NOT FOUND OR m.role <> 'LEAD' THEN RAISE EXCEPTION 'Only the alliance lead can hand over the lead'; END IF;
  PERFORM public.alliance_lock(m.alliance_id);
  SELECT * INTO tm FROM public.alliance_memberships WHERE company_id = p_company AND alliance_id = m.alliance_id AND left_at IS NULL AND id <> m.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'That airline is not in your alliance'; END IF;
  UPDATE public.alliance_memberships SET role = 'MEMBER' WHERE id = m.id;
  UPDATE public.alliance_memberships SET role = 'LEAD' WHERE id = tm.id;
  PERFORM public.alliance_event(m.alliance_id, 'LEAD_TRANSFERRED', tm.company_id, uid, false, NULL);
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.alliance_disband(p_confirm text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); me public.companies%ROWTYPE; m public.alliance_memberships%ROWTYPE; a public.alliances%ROWTYPE; n int;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO me FROM public.companies WHERE user_id = uid AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No airline'; END IF;
  SELECT * INTO m FROM public.alliance_memberships WHERE company_id = me.id AND left_at IS NULL;
  IF NOT FOUND OR m.role <> 'LEAD' THEN RAISE EXCEPTION 'Only the alliance lead can dissolve the alliance'; END IF;
  SELECT * INTO a FROM public.alliances WHERE id = m.alliance_id;
  IF lower(btrim(coalesce(p_confirm, ''))) <> lower(a.name) THEN RAISE EXCEPTION 'Type the alliance name exactly to confirm'; END IF;
  PERFORM 1 FROM public.companies WHERE id IN (SELECT company_id FROM public.alliance_memberships WHERE alliance_id = a.id AND left_at IS NULL) ORDER BY id FOR UPDATE;
  n := public.alliance_do_disband(a.id, uid, false, 'dissolved by the lead');
  RETURN jsonb_build_object('ok', true, 'members_released', n);
END $$;

CREATE OR REPLACE FUNCTION public.alliance_notice_seen() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.companies SET alliance_notice = NULL WHERE user_id = auth.uid() AND NOT is_personal AND alliance_notice IS NOT NULL
$$;

-- 5) Odczyty: jedna slim odpowiedź na ekran, bez pollingu ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_alliance() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c public.companies%ROWTYPE; m public.alliance_memberships%ROWTYPE; res jsonb; cd timestamptz;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.alliances_on(uid) THEN RETURN jsonb_build_object('enabled', false); END IF;
  SELECT * INTO c FROM public.companies WHERE user_id = uid AND NOT is_personal;
  IF NOT FOUND THEN RETURN jsonb_build_object('enabled', true, 'no_airline', true); END IF;
  cd := public.alliance_cooldown_until(uid);
  SELECT * INTO m FROM public.alliance_memberships WHERE company_id = c.id AND left_at IS NULL;
  res := jsonb_build_object('enabled', true, 'eligible', public.sc_flow_eligible(uid), 'cooldown_until', cd, 'notice', c.alliance_notice,
    'max_members', public.alliance_cfg('alliance_max_members', 6));
  IF FOUND THEN
    res := res || jsonb_build_object('alliance_id', m.alliance_id, 'role', m.role);
  ELSE
    res := res || jsonb_build_object('invites', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', i.id, 'alliance_id', a.id, 'name', a.name, 'tag', a.tag, 'created_at', i.created_at,
                                          'members', (SELECT count(*) FROM public.alliance_memberships x WHERE x.alliance_id = a.id AND x.left_at IS NULL),
                                          'conflicts', to_jsonb(public.alliance_fbo_conflicts(c.id, a.id))) ORDER BY i.created_at DESC)
        FROM (SELECT * FROM public.alliance_invites WHERE company_id = c.id AND status = 'PENDING'
                 AND created_at >= now() - make_interval(days => public.alliance_cfg('alliance_invite_expiry_days', 14)) ORDER BY created_at DESC LIMIT 10) i
        JOIN public.alliances a ON a.id = i.alliance_id AND a.disbanded_at IS NULL), '[]'::jsonb));
  END IF;
  RETURN res;
END $$;

CREATE OR REPLACE FUNCTION public.get_alliance(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); a public.alliances%ROWTYPE; mine boolean; s public.league_seasons%ROWTYPE; rk public.alliance_season_ranks%ROWTYPE;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.alliances_on(uid) THEN RAISE EXCEPTION 'Alliances are not open yet' USING ERRCODE = '42501'; END IF;
  SELECT * INTO a FROM public.alliances WHERE id = p_id AND disbanded_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  mine := EXISTS (SELECT 1 FROM public.alliance_memberships m WHERE m.alliance_id = a.id AND m.user_id = uid AND m.left_at IS NULL);
  SELECT * INTO s FROM public.league_seasons WHERE status = 'OPEN' LIMIT 1;
  SELECT * INTO rk FROM public.alliance_season_ranks WHERE season_id = s.id AND alliance_id = a.id;
  RETURN jsonb_build_object(
    'id', a.id, 'name', a.name, 'tag', a.tag, 'created_at', a.created_at, 'mine', mine,
    'members', coalesce((SELECT jsonb_agg(jsonb_build_object(
          'company_id', CASE WHEN mine THEN m.company_id END, 'name', c.name, 'icao_code', c.icao_code, 'home_base_icao', c.home_base_icao,
          'role', m.role, 'joined_at', m.joined_at, 'points', coalesce(sm.points, 0), 'flights', coalesce(sm.flights, 0), 'counted', coalesce(sm.counted, false))
          ORDER BY (m.role = 'LEAD') DESC, m.joined_at)
        FROM public.alliance_memberships m JOIN public.companies c ON c.id = m.company_id
        LEFT JOIN public.alliance_season_members sm ON sm.season_id = s.id AND sm.alliance_id = a.id AND sm.company_id = m.company_id
       WHERE m.alliance_id = a.id AND m.left_at IS NULL), '[]'::jsonb),
    'cup', jsonb_build_object('season_code', s.code, 'season_name', s.name, 'ends_at', s.ends_at, 'rank', rk.rank, 'points', rk.points, 'flights', rk.flights,
                              'members_counted', rk.members_counted),
    'trophies', coalesce((SELECT jsonb_agg(jsonb_build_object('season', ls.code, 'season_name', ls.name, 'place', t.place, 'points', t.points) ORDER BY t.awarded_at DESC, t.place)
        FROM (SELECT * FROM public.alliance_trophies WHERE alliance_id = a.id AND revoked_at IS NULL ORDER BY awarded_at DESC LIMIT 20) t
        JOIN public.league_seasons ls ON ls.id = t.season_id), '[]'::jsonb));
END $$;

-- Katalog: keyset (points DESC, id), 20 na stronę; kursor = (points, id) ostatniego wiersza.
CREATE OR REPLACE FUNCTION public.alliance_directory(p_after_points numeric DEFAULT NULL, p_after_id uuid DEFAULT NULL, p_limit int DEFAULT 20) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); lim int := least(greatest(coalesce(p_limit, 20), 1), 20); s public.league_seasons%ROWTYPE; rows jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.alliances_on(uid) THEN RAISE EXCEPTION 'Alliances are not open yet' USING ERRCODE = '42501'; END IF;
  SELECT * INTO s FROM public.league_seasons WHERE status = 'OPEN' LIMIT 1;
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.points DESC, x.id), '[]'::jsonb) INTO rows FROM (
    SELECT a.id, a.name, a.tag, coalesce(r.points, 0) AS points, r.rank,
           (SELECT count(*) FROM public.alliance_memberships m WHERE m.alliance_id = a.id AND m.left_at IS NULL) AS members
      FROM public.alliances a LEFT JOIN public.alliance_season_ranks r ON r.season_id = s.id AND r.alliance_id = a.id
     WHERE a.disbanded_at IS NULL
       AND (p_after_id IS NULL OR (coalesce(r.points, 0), a.id) < (p_after_points, p_after_id))
     ORDER BY coalesce(r.points, 0) DESC, a.id DESC LIMIT lim) x;
  RETURN jsonb_build_object('season', s.code, 'rows', rows, 'limit', lim);
END $$;

-- 6) Alliance Cup (osobny cron; czyta te same fakty co CR-64, nie dotyka league_season_refresh) -------------------------------------
CREATE OR REPLACE FUNCTION public.alliance_season_refresh(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.league_seasons%ROWTYPE; cap int := public.league_cfg('league_season_pair_daily_cap', 2);
        nmax int := public.alliance_cfg('alliance_cup_counted_members', 3); fmin int := public.alliance_cfg('alliance_cup_min_member_flights', 5);
        mmin int := public.alliance_cfg('alliance_cup_min_members', 2);
BEGIN
  SELECT * INTO s FROM public.league_seasons WHERE id = p_id;
  IF NOT FOUND THEN RETURN; END IF;
  DELETE FROM public.alliance_season_members WHERE season_id = p_id;
  DELETE FROM public.alliance_season_ranks WHERE season_id = p_id;

  INSERT INTO public.alliance_season_members (season_id, company_id, alliance_id, points, flights, counted)
  WITH facts AS (
    SELECT ff.company_id, ff.completed_at, ff.hours, k.landing_grade,
           CASE WHEN ff.origin_icao IS NULL OR ff.dest_icao IS NULL THEN 1
                ELSE row_number() OVER (PARTITION BY ff.company_id, least(ff.origin_icao, ff.dest_icao), greatest(ff.origin_icao, ff.dest_icao),
                                                     (ff.completed_at AT TIME ZONE 'UTC')::date ORDER BY ff.completed_at, ff.flight_id) END AS rn
      FROM public.specialization_flight_facts ff
      JOIN public.companies c ON c.id = ff.company_id AND NOT c.is_personal
      LEFT JOIN public.flight_career_facts k ON k.flight_id = ff.flight_id
     WHERE ff.is_acars AND NOT ff.is_ferry
       AND ff.completed_at >= s.starts_at AND (s.ends_at IS NULL OR ff.completed_at < s.ends_at)
       AND NOT EXISTS (SELECT 1 FROM public.league_season_exclusions x WHERE x.season_id = p_id AND x.company_id = ff.company_id AND x.revoked_at IS NULL AND x.league IS NULL)
  ), mine AS (
    SELECT m.alliance_id, f.company_id,
           round(sum(f.hours * CASE f.landing_grade WHEN 'BUTTER' THEN 1.10 WHEN 'SMOOTH' THEN 1.05 WHEN 'HARD' THEN 0.80 ELSE 1.00 END), 2) AS points,
           count(*)::int AS flights
      FROM facts f
      JOIN public.alliance_memberships m ON m.company_id = f.company_id AND f.completed_at >= m.joined_at AND f.completed_at < coalesce(m.left_at, 'infinity')
      JOIN public.alliances al ON al.id = m.alliance_id AND al.disbanded_at IS NULL
     WHERE f.rn <= cap
     GROUP BY m.alliance_id, f.company_id)
  SELECT p_id, mi.company_id, mi.alliance_id, mi.points, mi.flights, mi.flights >= fmin FROM mine mi;

  INSERT INTO public.alliance_season_ranks (season_id, alliance_id, rank, points, flights, members_counted)
  SELECT p_id, t.alliance_id, rank() OVER (ORDER BY t.points DESC)::int, t.points, t.flights, t.cnt
    FROM (SELECT x.alliance_id, round(sum(x.points) FILTER (WHERE x.rk <= nmax), 2) AS points, sum(x.flights)::int AS flights, count(*)::int AS cnt
            FROM (SELECT sm.*, row_number() OVER (PARTITION BY sm.alliance_id ORDER BY sm.points DESC, sm.company_id) AS rk
                    FROM public.alliance_season_members sm WHERE sm.season_id = p_id AND sm.counted) x
           GROUP BY x.alliance_id HAVING count(*) >= mmin) t;

  INSERT INTO public.alliance_season_state (season_id, refreshed_at) VALUES (p_id, now())
    ON CONFLICT (season_id) DO UPDATE SET refreshed_at = now();
END $$;

CREATE OR REPLACE FUNCTION public.alliance_season_finalize(p_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int;
BEGIN
  PERFORM pg_advisory_xact_lock(4141081);
  IF EXISTS (SELECT 1 FROM public.alliance_season_state WHERE season_id = p_id AND finalized_at IS NOT NULL) THEN RETURN 0; END IF;
  PERFORM public.alliance_season_refresh(p_id);
  INSERT INTO public.alliance_trophies (season_id, place, alliance_id, alliance_name, alliance_tag, points, members_counted)
  SELECT p_id, t.place::smallint, t.alliance_id, a.name, a.tag, t.points, t.members_counted
    FROM (SELECT r.*, rank() OVER (ORDER BY r.points DESC) AS place FROM public.alliance_season_ranks r WHERE r.season_id = p_id AND r.points > 0) t
    JOIN public.alliances a ON a.id = t.alliance_id
   WHERE t.place <= 3
  ON CONFLICT (season_id, alliance_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.alliance_season_state SET finalized_at = now() WHERE season_id = p_id;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.alliance_cup_tick() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; inactive int := public.alliance_cfg('alliance_lead_inactive_days', 30); promoted int := 0; expired int := 0; fin int := 0; refr int := 0; nm bigint;
BEGIN
  IF NOT pg_try_advisory_xact_lock(4141082) THEN RETURN jsonb_build_object('skipped', true); END IF;
  UPDATE public.alliance_invites SET status = 'EXPIRED', decided_at = now()
   WHERE status = 'PENDING' AND created_at < now() - make_interval(days => public.alliance_cfg('alliance_invite_expiry_days', 14));
  GET DIAGNOSTICS expired = ROW_COUNT;
  -- nieaktywny lider (bez lotu ACARS od N dni) oddaje rolę członkowi z najdłuższym stażem
  FOR r IN SELECT m.alliance_id, m.id AS lead_mid, m.company_id FROM public.alliance_memberships m
            WHERE m.left_at IS NULL AND m.role = 'LEAD' AND m.joined_at < now() - make_interval(days => inactive)
              AND EXISTS (SELECT 1 FROM public.alliance_memberships o WHERE o.alliance_id = m.alliance_id AND o.left_at IS NULL AND o.id <> m.id)
              AND NOT EXISTS (SELECT 1 FROM public.flight_career_facts k WHERE k.company_id = m.company_id AND k.is_acars AND k.completed_at > now() - make_interval(days => inactive))
  LOOP
    PERFORM public.alliance_lock(r.alliance_id);
    SELECT o.id INTO nm FROM public.alliance_memberships o WHERE o.alliance_id = r.alliance_id AND o.left_at IS NULL AND o.role = 'MEMBER' ORDER BY o.joined_at, o.id LIMIT 1;
    CONTINUE WHEN nm IS NULL;
    UPDATE public.alliance_memberships SET role = 'MEMBER' WHERE id = r.lead_mid;
    UPDATE public.alliance_memberships SET role = 'LEAD' WHERE id = nm;
    PERFORM public.alliance_event(r.alliance_id, 'LEAD_AUTO_TRANSFERRED', (SELECT company_id FROM public.alliance_memberships WHERE id = nm), NULL, false, 'lead inactive');
    promoted := promoted + 1;
  END LOOP;
  FOR r IN SELECT s.id, s.status FROM public.league_seasons s LEFT JOIN public.alliance_season_state st ON st.season_id = s.id
            WHERE (s.status IN ('OPEN','CLOSING') AND (st.refreshed_at IS NULL OR st.refreshed_at < now() - interval '15 minutes'))
               OR (s.status = 'CLOSED' AND st.finalized_at IS NULL)
  LOOP
    IF r.status = 'CLOSED' THEN fin := fin + public.alliance_season_finalize(r.id);
    ELSE PERFORM public.alliance_season_refresh(r.id); refr := refr + 1; END IF;
  END LOOP;
  RETURN jsonb_build_object('expired_invites', expired, 'lead_handovers', promoted, 'trophies', fin, 'refreshed', refr);
END $$;

-- 7) Admin -----------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_alliance_beta_set(p_user uuid, p_on boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF p_on THEN INSERT INTO public.alliance_beta_users (user_id, added_by) VALUES (p_user, auth.uid()) ON CONFLICT DO NOTHING;
  ELSE DELETE FROM public.alliance_beta_users WHERE user_id = p_user; END IF;
  RETURN jsonb_build_object('ok', true, 'beta_users', (SELECT count(*) FROM public.alliance_beta_users));
END $$;

CREATE OR REPLACE FUNCTION public.admin_alliance_disband(p_alliance uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN RAISE EXCEPTION 'A reason is required'; END IF;
  PERFORM 1 FROM public.companies WHERE id IN (SELECT company_id FROM public.alliance_memberships WHERE alliance_id = p_alliance AND left_at IS NULL) ORDER BY id FOR UPDATE;
  n := public.alliance_do_disband(p_alliance, auth.uid(), true, p_reason);
  RETURN jsonb_build_object('ok', true, 'members_released', n);
END $$;

CREATE OR REPLACE FUNCTION public.admin_alliance_kick(p_company uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE tm public.alliance_memberships%ROWTYPE; a public.alliances%ROWTYPE; others int;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF nullif(btrim(coalesce(p_reason, '')), '') IS NULL THEN RAISE EXCEPTION 'A reason is required'; END IF;
  PERFORM 1 FROM public.companies WHERE id = p_company FOR UPDATE;
  SELECT * INTO tm FROM public.alliance_memberships WHERE company_id = p_company AND left_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'That airline is not in an alliance'; END IF;
  PERFORM public.alliance_lock(tm.alliance_id);
  SELECT * INTO a FROM public.alliances WHERE id = tm.alliance_id;
  UPDATE public.alliance_memberships SET left_at = now(), left_reason = 'ADMIN' WHERE id = tm.id;
  UPDATE public.companies SET alliance_notice = 'You were removed from [' || a.tag || '] ' || a.name || ' by an administrator.' WHERE id = p_company;
  PERFORM public.alliance_event(a.id, 'KICKED', p_company, auth.uid(), true, p_reason);
  SELECT count(*) INTO others FROM public.alliance_memberships WHERE alliance_id = a.id AND left_at IS NULL;
  IF others = 0 THEN
    UPDATE public.alliances SET disbanded_at = now() WHERE id = a.id;
    PERFORM public.alliance_event(a.id, 'DISBANDED', p_company, auth.uid(), true, 'last member removed');
  ELSIF tm.role = 'LEAD' THEN
    UPDATE public.alliance_memberships SET role = 'LEAD' WHERE id = (SELECT id FROM public.alliance_memberships WHERE alliance_id = a.id AND left_at IS NULL ORDER BY joined_at, id LIMIT 1);
    PERFORM public.alliance_event(a.id, 'LEAD_AUTO_TRANSFERRED', NULL, auth.uid(), true, 'lead removed by admin');
  END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

CREATE OR REPLACE FUNCTION public.admin_alliance_overview() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  RETURN jsonb_build_object(
    'enabled', coalesce((SELECT (value #>> '{}') = 'true' FROM public.economy_config WHERE key = 'alliances_enabled'), false),
    'beta_users', (SELECT count(*) FROM public.alliance_beta_users),
    'alliances', coalesce((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'tag', a.tag, 'created_at', a.created_at,
          'members', (SELECT count(*) FROM public.alliance_memberships m WHERE m.alliance_id = a.id AND m.left_at IS NULL)) ORDER BY a.created_at DESC)
        FROM (SELECT * FROM public.alliances WHERE disbanded_at IS NULL ORDER BY created_at DESC LIMIT 100) a), '[]'::jsonb));
END $$;

-- 8) Dossier: nazwa i tag sojuszu w TYM SAMYM zapytaniu (kotwica /*CR81:dossier*/, jak 0128/0133/0154) -------------------------------
DO $$
DECLARE d text; pos int; old_t text; new_t text; fn text := 'public.get_public_company_profile(text)';
BEGIN
  IF to_regprocedure(fn) IS NULL THEN RAISE NOTICE 'CR81: get_public_company_profile missing, Dossier not patched'; RETURN; END IF;
  d := pg_get_functiondef(fn::regprocedure);
  IF position('/*CR81:dossier*/' IN d) > 0 THEN RAISE NOTICE 'CR81: Dossier already patched'; RETURN; END IF;
  old_t := $a$'leagues_as_of', (SELECT$a$;
  new_t := $b$'alliance', (SELECT jsonb_build_object('name', al.name, 'tag', al.tag) FROM public.alliance_memberships am JOIN public.alliances al ON al.id = am.alliance_id
                         WHERE am.company_id = c.id AND am.left_at IS NULL AND al.disbanded_at IS NULL
                           AND coalesce((SELECT (ec.value #>> '{}') = 'true' FROM public.economy_config ec WHERE ec.key = 'alliances_enabled'), false)) /*CR81:dossier*/,
    'leagues_as_of', (SELECT$b$;
  pos := position(old_t IN d);
  IF pos = 0 THEN RAISE EXCEPTION 'CR-81 Dossier patch: anchor ''leagues_as_of'' missing in %', fn; END IF;
  IF position(old_t IN substr(d, pos + 1)) > 0 THEN RAISE EXCEPTION 'CR-81 Dossier patch: anchor not unique in %', fn; END IF;
  EXECUTE replace(d, old_t, new_t);
END $$;

-- 9) Uprawnienia + cron ----------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.alliance_create(text, text), public.alliance_invite(uuid), public.alliance_invite_by_icao(text), public.alliance_respond(uuid, boolean), public.alliance_leave(),
  public.alliance_kick(uuid, text), public.alliance_transfer_lead(uuid), public.alliance_disband(text), public.alliance_notice_seen(),
  public.get_my_alliance(), public.get_alliance(uuid), public.alliance_directory(numeric, uuid, int),
  public.admin_alliance_beta_set(uuid, boolean), public.admin_alliance_disband(uuid, text), public.admin_alliance_kick(uuid, text), public.admin_alliance_overview(),
  public.alliance_season_refresh(uuid), public.alliance_season_finalize(uuid), public.alliance_cup_tick() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.alliance_create(text, text), public.alliance_invite(uuid), public.alliance_invite_by_icao(text), public.alliance_respond(uuid, boolean), public.alliance_leave(),
  public.alliance_kick(uuid, text), public.alliance_transfer_lead(uuid), public.alliance_disband(text), public.alliance_notice_seen(),
  public.get_my_alliance(), public.get_alliance(uuid), public.alliance_directory(numeric, uuid, int),
  public.admin_alliance_beta_set(uuid, boolean), public.admin_alliance_disband(uuid, text), public.admin_alliance_kick(uuid, text), public.admin_alliance_overview() TO authenticated;
REVOKE EXECUTE ON FUNCTION public.alliance_season_refresh(uuid), public.alliance_season_finalize(uuid), public.alliance_cup_tick() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.alliance_season_refresh(uuid), public.alliance_season_finalize(uuid), public.alliance_cup_tick() TO service_role;

DO $$ BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    PERFORM cron.schedule('smoothsky-alliance-cup', '20 * * * *', 'SELECT public.alliance_cup_tick()');
  END IF;
END $$;

COMMIT;

-- Po-sprawdzenie (tylko odczyt):
--   SELECT key, value FROM economy_config WHERE key LIKE 'alliance%';
--   SELECT jobname, schedule FROM cron.job WHERE jobname = 'smoothsky-alliance-cup';
-- Włączenie dla testerów:  SELECT admin_alliance_beta_set('<user uuid>', true);
-- Włączenie dla wszystkich (go-live):  UPDATE economy_config SET value = 'true' WHERE key = 'alliances_enabled';
