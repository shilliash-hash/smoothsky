-- 0168 · CR-76 Wpływ pilota na reputację linii (opt-in) + zabezpieczenia przed sabotażem
-- Ręczna, powtarzalna migracja (PROD, Supabase SQL Editor). Jedna transakcja: brak którejkolwiek kotwicy = RAISE, nic się nie zmienia.
-- Wymaga: 0139 (reputation_apply), 0143 (CR-58), 0064 (divert_action), 0083 (cancel_test_flight).
-- Po ponownym uruchomieniu 0139 / 0153 / 0143 (nadpisują reputation_apply / dismiss_pilot / company_pilots / ...) uruchom 0168 jeszcze raz.
--
-- Decyzje Maćka (2026-12-16; raport audits/pilot-sabotage-2026-12-16):
--   * Wpływ lotów pilota spoza firmy (Roster / Freelance) na reputację linii jest DOMYŚLNIE WYŁĄCZONY. Właściciel włącza go
--     per pilot (set_pilot_influence); trolla zwalnia bez konsekwencji dla oceny.
--   * Stan wpływu jest zamrażany przy dispatchu (flights.estimate.reputation_pilot.influence); wyłączenie działa od następnego lotu.
--     Wyjątek: zwolnienie / wyjście pilota → jego niedokończone loty są neutralne (note NOT_MEMBER).
--   * Pilot Roster/Freelance może mieć tylko 1 aktywny lot (DISPATCHED / EN_ROUTE / DIVERTED) naraz, w dowolnej linii (trigger BEFORE INSERT).
--   * Porzucenie lotu po divercie (divert_action 'abandon') tylko przez właściciela linii.
--   * Pierwsze celowe zdarzenie włączonego pilota (CANCEL_AIRBORNE / ABANDON / INVALIDATED) wyłącza mu wpływ automatycznie
--     i zapala kropkę właściciela (companies.pilot_alerts).
--   * dismiss_pilot od razu anuluje (neutralnie) loty zdyspatchowane bez startu.
--   * Ślad pilota: liczba celowych cancelów / porzuceń / unieważnień z 30 dni (company_reputation_events.pilot_id) na karcie kandydata i liście pilotów.
-- Nie zmienia: rozliczonych lotów, zamrożonych wycen, ledgera, istniejących company_reputation_events (nowa kolumna tylko dla nowych wierszy),
--   lotów właściciela (pilot_id NULL albo = właściciel), PERSONAL, ACARS, CR-55 poza bramką w reputation_apply.
--
-- Wyłącznik awaryjny limitu: UPDATE economy_config SET value='99' WHERE key='pilot_max_active_flights';
-- Rollback: DROP TRIGGER r76_stamp_influence / r76_pilot_active_limit ON public.flights; DROP TRIGGER r76_event_pilot / r76_event_autooff
--   ON public.company_reputation_events; DROP TRIGGER r76_membership_cleanup ON public.pilot_membership_events;
--   + przywrócenie reputation_apply (0153), dismiss_pilot / company_pilots / company_applications / applicant_career_card (0143),
--   divert_action (0064) z definicji sprzed 0168 (pg_get_functiondef przed wdrożeniem). Tabele i kolumny mogą zostać.

BEGIN;

DO $pre$ BEGIN
  IF to_regclass('public.company_reputation_events') IS NULL THEN RAISE EXCEPTION '0168 needs 0139 (CR-55) first'; END IF;
  IF to_regclass('public.pilot_membership_events') IS NULL OR to_regclass('public.pilot_freelance_access') IS NULL THEN RAISE EXCEPTION '0168 needs 0143 (CR-58) first'; END IF;
  IF to_regprocedure('public.reputation_apply(uuid,text)') IS NULL THEN RAISE EXCEPTION '0168 needs reputation_apply (0139/0153)'; END IF;
  IF to_regprocedure('public.divert_action(uuid,text,numeric)') IS NULL THEN RAISE EXCEPTION '0168 needs divert_action (0064)'; END IF;
  IF to_regprocedure('public.cancel_test_flight(uuid)') IS NULL THEN RAISE EXCEPTION '0168 needs cancel_test_flight (0083)'; END IF;
END $pre$;

-- 1) Ustawienia, tabela, kolumny ----------------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('pilot_max_active_flights', '1', 'CR-76: active flights (DISPATCHED / EN_ROUTE / DIVERTED) a Roster or Freelance pilot may hold at once, across all airlines.')
ON CONFLICT (key) DO NOTHING;

-- Wiersz = wpływ pilota na reputację tej linii WŁĄCZONY; brak wiersza = wyłączony (domyślnie).
CREATE TABLE IF NOT EXISTS public.pilot_reputation_influence (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  pilot_id   uuid NOT NULL REFERENCES public.profiles(id)  ON DELETE CASCADE,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  enabled_by uuid,
  PRIMARY KEY (company_id, pilot_id)
);
ALTER TABLE public.pilot_reputation_influence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pilot_reputation_influence FROM PUBLIC, anon, authenticated;

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS pilot_alerts integer NOT NULL DEFAULT 0;
DO $chk$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'companies_pilot_alerts_check') THEN
    ALTER TABLE public.companies ADD CONSTRAINT companies_pilot_alerts_check CHECK (pilot_alerts >= 0); END IF;
  ALTER TABLE public.pilot_membership_events DROP CONSTRAINT IF EXISTS pilot_membership_events_event_check;
  ALTER TABLE public.pilot_membership_events ADD CONSTRAINT pilot_membership_events_event_check
    CHECK (event IN ('JOINED','LEFT','DISMISSED','BAN_LIFTED','GRANDFATHERED','INFLUENCE_ON','INFLUENCE_OFF'));
END $chk$;

ALTER TABLE public.company_reputation_events ADD COLUMN IF NOT EXISTS pilot_id uuid;
CREATE INDEX IF NOT EXISTS company_reputation_events_pilot ON public.company_reputation_events (pilot_id, created_at DESC) WHERE pilot_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS flights_pilot_active ON public.flights (pilot_id)
  WHERE pilot_id IS NOT NULL AND status IN ('DISPATCHED','EN_ROUTE','DIVERTED');

-- 2) Triggery ---------------------------------------------------------------------------------------------------------------------
-- 2a) Zamrożenie wpływu przy dispatchu (po attach_flight_pilot, który ustawia pilot_id; r76 sortuje się po 'a').
CREATE OR REPLACE FUNCTION public.cr76_stamp_influence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE owner uuid; on_ boolean;
BEGIN
  IF NEW.pilot_id IS NULL THEN RETURN NEW; END IF;
  SELECT user_id INTO owner FROM companies WHERE id = NEW.company_id;
  IF owner IS NOT DISTINCT FROM NEW.pilot_id THEN RETURN NEW; END IF;
  on_ := EXISTS (SELECT 1 FROM pilot_reputation_influence WHERE company_id = NEW.company_id AND pilot_id = NEW.pilot_id);
  NEW.estimate := coalesce(NEW.estimate, '{}'::jsonb) || jsonb_build_object('reputation_pilot', jsonb_build_object('influence', on_));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cr76_stamp_influence() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS r76_stamp_influence ON public.flights;
CREATE TRIGGER r76_stamp_influence BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.cr76_stamp_influence();

-- 2b) 1 aktywny lot na pilota Roster/Freelance (wszystkie ścieżki wstawiania lotu). Advisory lock zamyka wyścig dwóch dispatchy.
CREATE OR REPLACE FUNCTION public.cr76_pilot_active_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE lim integer; n integer;
BEGIN
  IF NEW.pilot_id IS NULL OR coalesce(NEW.pilot_mode, '') NOT IN ('ROSTER','FREELANCE') THEN RETURN NEW; END IF;
  lim := greatest(1, economy_number_or('pilot_max_active_flights', 1)::integer);
  PERFORM pg_advisory_xact_lock(hashtextextended('cr76:' || NEW.pilot_id::text, 0));
  SELECT count(*) INTO n FROM flights x
   WHERE x.pilot_id = NEW.pilot_id AND x.pilot_mode IN ('ROSTER','FREELANCE') AND x.status IN ('DISPATCHED','EN_ROUTE','DIVERTED');
  IF n >= lim THEN
    RAISE EXCEPTION 'You already have an active airline flight. Finish or cancel it before dispatching another.' USING ERRCODE = 'P0409';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cr76_pilot_active_limit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS r76_pilot_active_limit ON public.flights;
CREATE TRIGGER r76_pilot_active_limit BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.cr76_pilot_active_limit();

-- 2c) Atrybucja zdarzenia reputacji do pilota spoza firmy (tabela dalej append-only: tylko nowe wiersze dostają pilot_id).
CREATE OR REPLACE FUNCTION public.cr76_event_pilot() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  SELECT f.pilot_id INTO NEW.pilot_id FROM flights f JOIN companies c ON c.id = f.company_id
   WHERE f.id = NEW.flight_id AND f.pilot_id IS NOT NULL AND f.pilot_id <> c.user_id;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.cr76_event_pilot() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS r76_event_pilot ON public.company_reputation_events;
CREATE TRIGGER r76_event_pilot BEFORE INSERT ON public.company_reputation_events FOR EACH ROW EXECUTE FUNCTION public.cr76_event_pilot();

-- 2d) Auto-OFF po pierwszym celowym zdarzeniu, które realnie obciążyło ocenę (weight > 0). Błąd nigdy nie blokuje zdarzenia.
CREATE OR REPLACE FUNCTION public.cr76_event_autooff() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.pilot_id IS NOT NULL AND NEW.kind IN ('CANCEL_AIRBORNE','ABANDON','INVALIDATED') AND NEW.weight > 0 THEN
    DELETE FROM pilot_reputation_influence WHERE company_id = NEW.company_id AND pilot_id = NEW.pilot_id;
    IF FOUND THEN
      UPDATE companies SET pilot_alerts = pilot_alerts + 1 WHERE id = NEW.company_id;
      INSERT INTO pilot_membership_events (company_id, pilot_id, event, reason)
      VALUES (NEW.company_id, NEW.pilot_id, 'INFLUENCE_OFF', 'Automatic: ' || NEW.kind);
    END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'cr76_event_autooff(%) failed: %', NEW.flight_id, SQLERRM;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.cr76_event_autooff() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS r76_event_autooff ON public.company_reputation_events;
CREATE TRIGGER r76_event_autooff AFTER INSERT ON public.company_reputation_events FOR EACH ROW EXECUTE FUNCTION public.cr76_event_autooff();

-- 2e) Zwolnienie / wyjście pilota kasuje wpływ (dismiss_pilot, leave_roster, leave_freelance zapisują LEFT / DISMISSED).
CREATE OR REPLACE FUNCTION public.cr76_membership_cleanup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM pilot_reputation_influence WHERE company_id = NEW.company_id AND pilot_id = NEW.pilot_id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.cr76_membership_cleanup() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS r76_membership_cleanup ON public.pilot_membership_events;
CREATE TRIGGER r76_membership_cleanup AFTER INSERT ON public.pilot_membership_events
  FOR EACH ROW WHEN (NEW.event IN ('LEFT','DISMISSED')) EXECUTE FUNCTION public.cr76_membership_cleanup();

-- 3) Ślad pilota (30 dni, wszystkie linie; liczony także z lotów z wyłączonym wpływem) ------------------------------------------------
CREATE OR REPLACE FUNCTION public.cr76_pilot_trail(p_pilot uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('days', 30,
    'cancel_airborne', count(*) FILTER (WHERE kind = 'CANCEL_AIRBORNE'),
    'abandon',         count(*) FILTER (WHERE kind = 'ABANDON'),
    'invalidated',     count(*) FILTER (WHERE kind = 'INVALIDATED'))
  FROM company_reputation_events WHERE pilot_id = p_pilot AND created_at > now() - interval '30 days' $$;
REVOKE ALL ON FUNCTION public.cr76_pilot_trail(uuid) FROM PUBLIC, anon, authenticated;

-- 4) RPC właściciela -----------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_pilot_influence(p_pilot uuid, p_on boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); cid uuid; hm text; ok boolean;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'Choose on or off'; END IF;
  SELECT id, hiring_mode INTO cid, hm FROM companies WHERE user_id = uid AND NOT is_personal FOR UPDATE;
  IF cid IS NULL OR p_pilot = uid THEN RAISE EXCEPTION 'Pilot not found'; END IF;
  ok := EXISTS (SELECT 1 FROM profiles p WHERE p.id = p_pilot AND p.roster_company_id = cid)
     OR EXISTS (SELECT 1 FROM pilot_freelance_access g WHERE g.company_id = cid AND g.pilot_id = p_pilot)
     OR (hm = 'open'
         AND NOT EXISTS (SELECT 1 FROM pilot_company_bans b WHERE b.company_id = cid AND b.pilot_id = p_pilot)
         AND EXISTS (SELECT 1 FROM flights f WHERE f.company_id = cid AND f.pilot_id = p_pilot AND f.created_at > now() - interval '30 days'));
  IF NOT ok THEN RAISE EXCEPTION 'Pilot not found'; END IF;
  IF p_on THEN
    INSERT INTO pilot_reputation_influence (company_id, pilot_id, enabled_by) VALUES (cid, p_pilot, uid) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO pilot_membership_events (company_id, pilot_id, event, actor_id) VALUES (cid, p_pilot, 'INFLUENCE_ON', uid);
    END IF;
  ELSE
    DELETE FROM pilot_reputation_influence WHERE company_id = cid AND pilot_id = p_pilot;
    IF FOUND THEN
      INSERT INTO pilot_membership_events (company_id, pilot_id, event, reason, actor_id) VALUES (cid, p_pilot, 'INFLUENCE_OFF', 'Owner', uid);
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.mark_pilot_alerts_seen() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE companies SET pilot_alerts = 0 WHERE user_id = auth.uid() AND NOT is_personal AND pilot_alerts <> 0 $$;

-- Lista pilotów linii: + wpływ ON/OFF + ślad; w trybie open także freelancerzy, którzy latali w ostatnich 30 dniach (nie mają wiersza dostępu).
CREATE OR REPLACE FUNCTION public.company_pilots() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); cid uuid; hm text;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT id, hiring_mode INTO cid, hm FROM companies WHERE user_id = uid AND NOT is_personal;
  IF cid IS NULL THEN RETURN jsonb_build_object('pilots', '[]'::jsonb, 'banned', '[]'::jsonb); END IF;
  RETURN jsonb_build_object(
    'pilots', coalesce((SELECT jsonb_agg(x ORDER BY x->>'since' DESC) FROM (
      SELECT jsonb_build_object('pilot_id', m.pid, 'callsign', p.callsign, 'home_icao', p.pilot_home_icao, 'mode', m.mode, 'since', m.since,
        'flights_with_us', (SELECT count(*) FROM flight_career_facts f WHERE f.operator_id = m.pid AND f.company_id = cid),
        'hard_with_us', (SELECT count(*) FROM flight_career_facts f WHERE f.operator_id = m.pid AND f.company_id = cid AND f.landing_grade = 'HARD'),
        'influence', EXISTS (SELECT 1 FROM pilot_reputation_influence i WHERE i.company_id = cid AND i.pilot_id = m.pid),
        'trail', public.cr76_pilot_trail(m.pid)) x
      FROM (SELECT p2.id pid, 'ROSTER'::text mode, p2.roster_joined_at since FROM profiles p2 WHERE p2.roster_company_id = cid AND p2.career_role = 'PILOT_ONLY'
            UNION ALL
            SELECT g.pilot_id, 'FREELANCE', g.granted_at FROM pilot_freelance_access g JOIN profiles p3 ON p3.id = g.pilot_id AND p3.career_role = 'PILOT_ONLY'
            WHERE g.company_id = cid
            UNION ALL
            SELECT f.pilot_id, 'FREELANCE', min(f.created_at) FROM flights f
            WHERE hm = 'open' AND f.company_id = cid AND f.pilot_id IS NOT NULL AND f.pilot_id <> uid AND f.pilot_mode = 'FREELANCE'
              AND f.created_at > now() - interval '30 days'
              AND NOT EXISTS (SELECT 1 FROM pilot_freelance_access g WHERE g.company_id = cid AND g.pilot_id = f.pilot_id)
              AND NOT EXISTS (SELECT 1 FROM pilot_company_bans b WHERE b.company_id = cid AND b.pilot_id = f.pilot_id)
            GROUP BY f.pilot_id
            ORDER BY 3 DESC LIMIT 200) m
      JOIN profiles p ON p.id = m.pid) q), '[]'),
    'banned', coalesce((SELECT jsonb_agg(jsonb_build_object('pilot_id', b.pilot_id, 'callsign', p.callsign, 'banned_at', b.banned_at, 'reason', b.reason) ORDER BY b.banned_at DESC)
      FROM (SELECT * FROM pilot_company_bans WHERE company_id = cid ORDER BY banned_at DESC LIMIT 200) b JOIN profiles p ON p.id = b.pilot_id), '[]'));
END $$;

-- 5) Łatki kotwicowe istniejących funkcji ----------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr76_patch(p_fn text, p_marker text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*CR76:' || p_marker || '*/' IN d) > 0 THEN RETURN; END IF;
  IF position(p_old IN d) = 0 THEN RAISE EXCEPTION 'CR76: anchor % not found in % (check the PROD definition)', p_marker, p_fn; END IF;
  IF position(p_old IN substr(d, position(p_old IN d) + length(p_old))) > 0 THEN
    RAISE EXCEPTION 'CR76: anchor % is not unique in %', p_marker, p_fn; END IF;
  EXECUTE replace(d, p_old, p_new || '/*CR76:' || p_marker || '*/');
END $$;

-- 5a) reputation_apply: loty pilota spoza firmy liczą się tylko przy wpływie włączonym W CHWILI DISPATCHU (zamrożony w estimate) i dopóki
--     pilot nie został zwolniony / nie odszedł po dispatchu (LEFT / DISMISSED później niż lot). Samo wyłączenie wpływu w trakcie lotu
--     go nie neutralizuje (żadnego wybierania lotów). Globalny przełącznik freelancerów (FREELANCER_OFF) wygrywa. Loty właściciela bez zmian.
SELECT pg_temp.cr76_patch('public.reputation_apply(uuid,text)', 'apply',
  'note := ''FREELANCER_OFF'';',
  'note := ''FREELANCER_OFF'';
  ELSIF f.pilot_id IS NOT NULL AND f.pilot_id <> co.user_id
        AND (NOT coalesce((f.estimate->''reputation_pilot''->>''influence'')::boolean, false)
             OR EXISTS (SELECT 1 FROM pilot_membership_events e WHERE e.company_id = co.id AND e.pilot_id = f.pilot_id
                          AND e.event IN (''LEFT'',''DISMISSED'') AND e.created_at > f.created_at)) THEN
    w := 0;
    note := CASE WHEN coalesce((f.estimate->''reputation_pilot''->>''influence'')::boolean, false) THEN ''NOT_MEMBER'' ELSE ''PILOT_OFF'' END;
  ');

-- 5b) divert_action: porzucić lot po divercie może tylko właściciel linii (pilot może kontynuować).
SELECT pg_temp.cr76_patch('public.divert_action(uuid,text,numeric)', 'abandon',
  'IF f.status=''ABANDONED'' AND p_action=''abandon'' THEN RETURN f.settlement; END IF;',
  'IF f.status=''ABANDONED'' AND p_action=''abandon'' THEN RETURN f.settlement; END IF;
 IF p_action=''abandon'' AND c.user_id IS DISTINCT FROM uid THEN RAISE EXCEPTION ''Only the airline owner can abandon a diverted contract''; END IF;
 ');

-- 5c) dismiss_pilot: kasuje wpływ i neutralnie anuluje loty zdyspatchowane bez startu (cancel_test_flight jako właściciel = CANCEL_GROUND, w = 0).
SELECT pg_temp.cr76_patch('public.dismiss_pilot(uuid,text,boolean)', 'dismiss',
  'UPDATE fleet_aircraft SET reserved_by = NULL, reserved_until = NULL WHERE reserved_by = p_pilot AND company_id = cid;',
  'UPDATE fleet_aircraft SET reserved_by = NULL, reserved_until = NULL WHERE reserved_by = p_pilot AND company_id = cid;
  DELETE FROM pilot_reputation_influence WHERE company_id = cid AND pilot_id = p_pilot;
  FOR r IN SELECT x.id FROM flights x WHERE x.company_id = cid AND x.pilot_id = p_pilot AND x.status = ''DISPATCHED''
             AND x.departed_at IS NULL AND x.divert_state IS NULL LOOP
    PERFORM public.cancel_test_flight(r.id);
  END LOOP;
  ');

-- 5d) Ślad pilota na liście podań i na karcie kandydata.
SELECT pg_temp.cr76_patch('public.company_applications(timestamptz,uuid)', 'apps',
  '''previously_dismissed'', EXISTS',
  '''trail'', public.cr76_pilot_trail(a.pilot_id), ''previously_dismissed'', EXISTS');
SELECT pg_temp.cr76_patch('public.applicant_career_card(uuid,timestamptz,uuid)', 'card',
  '''since'', p.created_at,',
  '''since'', p.created_at, ''trail'', CASE WHEN p_before_ts IS NULL THEN public.cr76_pilot_trail(p.id) END,');

-- 6) Uprawnienia -----------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.set_pilot_influence(uuid, boolean), public.mark_pilot_alerts_seen() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_pilot_influence(uuid, boolean), public.mark_pilot_alerts_seen() TO authenticated;
REVOKE ALL ON FUNCTION public.company_pilots() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_pilots() TO authenticated;

COMMIT;

-- Post-check (odkomentuj i uruchom po wdrożeniu; tylko odczyt):
-- SELECT proname, position('/*CR76:' IN prosrc) > 0 AS patched FROM pg_proc WHERE pronamespace = 'public'::regnamespace
--  AND proname IN ('reputation_apply','divert_action','dismiss_pilot','company_applications','applicant_career_card');   -- 5 x true
-- SELECT tgname FROM pg_trigger WHERE tgname IN ('r76_stamp_influence','r76_pilot_active_limit','r76_event_pilot','r76_event_autooff','r76_membership_cleanup'); -- 5 wierszy
-- SELECT count(*) FROM public.pilot_reputation_influence;                                                       -- 0 (nikt nie ma włączonego wpływu)
-- SELECT has_table_privilege('authenticated','public.pilot_reputation_influence','SELECT');                      -- false
-- SELECT has_function_privilege('authenticated','public.set_pilot_influence(uuid,boolean)','EXECUTE');           -- true
-- SELECT has_function_privilege('authenticated','public.cr76_pilot_trail(uuid)','EXECUTE');                      -- false
