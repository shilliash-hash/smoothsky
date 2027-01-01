-- 0175_cr81b_alliance_crew_exchange.sql — CR-81 etap 2: wymiana załóg w sojuszu (owner A lata samolotem partnera B za prowizję)
-- Ręczna, powtarzalna migracja. Wymaga: 0172 (CR-80), 0174 (CR-81 etap 1), 0025 (piloci), 0143 (CR-58), 0168 (CR-76).
--
-- Zasady (Maciek 2026-12-18 + audyt):
--  * Żadnej zmiany istniejących funkcji pilota ani CHECK-a flights.pilot_mode: lot sojuszniczy to zwykły lot pilota (pilot_id = A,
--    pilot_mode 'FREELANCE', prowizja 0 % w split_pilot_result), a prowizję sojuszniczą wypłaca OSOBNY wyzwalacz alliance_split_result
--    z kwoty zamrożonej w flights.alliance_commission_pct. Dzięki temu CR-76 (wpływ pilota na reputację domyślnie OFF) i jeden aktywny
--    lot pilota działają bez zmian, a split_pilot_result nigdy nie wypłaca nic poza guardem CR-80.
--  * Wypłata TYLKO przez sc_flow_guard('ALLIANCE_COMMISSION', ...) (limity pary i odbiorcy, wiek konta, linked users). Nadwyżka ponad
--    limit zostaje w firmie B (nie jest księgowana ani jako koszt, ani jako przychód pilota).
--  * Prowizja trafia do pilot_ledger A (ALLIANCE_COMMISSION, poza rankingiem pilotów 0135), nigdy do company_ledger A.
--  * D6: partnerzy z jednego sojuszu nie mogą kupować udziałów w swoich liniach (trigger na company_stakes); każdy zakup udziału jest
--    logowany w kanale STAKE (log-only, nigdy nie blokuje).
--  * Zamrożone wyceny i rozliczone loty nie są przeliczane; prowizja = zamrożony % × settlement.net z momentu rozliczenia (jak 0025).
--
-- Rollback: UPDATE sc_flow_channels SET enabled=false WHERE channel='ALLIANCE_COMMISSION'; UPDATE companies SET alliance_crew_enabled=false;
--           (opcjonalnie DROP TRIGGER alliance_split_result / x_alliance_active_guard ON public.flights).

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.alliances') IS NULL THEN RAISE EXCEPTION '0175 needs 0174 (CR-81 stage 1) first'; END IF;
  IF to_regprocedure('public.sc_flow_guard(text,uuid,uuid,numeric,text,uuid,uuid)') IS NULL THEN RAISE EXCEPTION '0175 needs 0172 (CR-80) first'; END IF;
  IF to_regclass('public.pilot_company_bans') IS NULL THEN RAISE EXCEPTION '0175 needs 0143 (CR-58) first'; END IF;
  IF to_regprocedure('public.pilot_post(uuid,text,numeric,text)') IS NULL OR to_regprocedure('public.company_post(uuid,text,text,text,numeric,text,text,text)') IS NULL
    THEN RAISE EXCEPTION '0175 needs pilot_post / company_post'; END IF;
END $$;

-- 1) Konfiguracja (rozszerzenie CHECK-a z 0174) ---------------------------------------------------------------------------------


CREATE OR REPLACE FUNCTION public.alliance_config_ok(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN k = 'alliances_enabled' THEN jsonb_typeof(v) = 'boolean'
    WHEN k NOT LIKE 'alliance\_%' THEN true
    WHEN v IS NULL OR jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,4}$' THEN false
    WHEN k = 'alliance_max_members'             THEN (v #>> '{}')::int BETWEEN 2 AND 12
    WHEN k = 'alliance_cup_counted_members'     THEN (v #>> '{}')::int BETWEEN 1 AND 12
    WHEN k = 'alliance_cup_min_member_flights'  THEN (v #>> '{}')::int BETWEEN 1 AND 200
    WHEN k = 'alliance_cup_min_members'         THEN (v #>> '{}')::int BETWEEN 1 AND 12
    WHEN k = 'alliance_leave_cooldown_days'     THEN (v #>> '{}')::int BETWEEN 0 AND 90
    WHEN k = 'alliance_kick_rejoin_days'        THEN (v #>> '{}')::int BETWEEN 0 AND 180
    WHEN k = 'alliance_name_reserve_days'       THEN (v #>> '{}')::int BETWEEN 0 AND 180
    WHEN k = 'alliance_lead_inactive_days'      THEN (v #>> '{}')::int BETWEEN 7 AND 365
    WHEN k = 'alliance_invite_expiry_days'      THEN (v #>> '{}')::int BETWEEN 1 AND 60
    WHEN k = 'alliance_crew_min_member_days'    THEN (v #>> '{}')::int BETWEEN 0 AND 90
    WHEN k = 'alliance_crew_max_commission_pct' THEN (v #>> '{}')::int BETWEEN 0 AND 100
    WHEN k = 'alliance_crew_max_active'         THEN (v #>> '{}')::int BETWEEN 1 AND 12
    ELSE false END
$$;
INSERT INTO public.economy_config (key, value, description) VALUES
 ('alliance_crew_min_member_days',    '7',  'CR-81b: days of membership before an airline owner may fly for a partner.'),
 ('alliance_crew_max_active',         '1',  'CR-81b: concurrent alliance crew flights allowed per alliance (the pilots'' own airlines are never blocked).'),
 ('alliance_crew_max_commission_pct', '30', 'CR-81b: highest commission (% of the flight net) an airline may offer to alliance partners.')
ON CONFLICT (key) DO NOTHING;

-- 2) Kolumny ----------------------------------------------------------------------------------------------------------------------
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS alliance_crew_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS alliance_commission_pct numeric NOT NULL DEFAULT 10 CHECK (alliance_commission_pct >= 0 AND alliance_commission_pct <= 100);
ALTER TABLE public.flights ADD COLUMN IF NOT EXISTS alliance_id uuid;
ALTER TABLE public.flights ADD COLUMN IF NOT EXISTS alliance_commission_pct numeric;
CREATE INDEX IF NOT EXISTS flights_alliance_pilot ON public.flights (pilot_id, created_at DESC) WHERE alliance_id IS NOT NULL;

-- 3) Kto może latać dla kogo -------------------------------------------------------------------------------------------------------
-- NULL = wolno; w przeciwnym razie powód (tekst dla gracza).
CREATE OR REPLACE FUNCTION public.alliance_crew_blocker(p_pilot uuid, p_company uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE me public.alliance_memberships%ROWTYPE; pm public.alliance_memberships%ROWTYPE; c public.companies%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.companies WHERE id = p_company AND NOT is_personal;
  IF NOT FOUND THEN RETURN 'Airline not found'; END IF;
  IF c.user_id = p_pilot THEN RETURN 'That is your own airline'; END IF;
  SELECT * INTO me FROM public.alliance_memberships WHERE user_id = p_pilot AND left_at IS NULL;
  IF NOT FOUND THEN RETURN 'You are not in an alliance'; END IF;
  SELECT * INTO pm FROM public.alliance_memberships WHERE company_id = p_company AND left_at IS NULL;
  IF NOT FOUND OR pm.alliance_id <> me.alliance_id THEN RETURN 'That airline is not in your alliance'; END IF;
  IF me.joined_at > now() - make_interval(days => public.alliance_cfg('alliance_crew_min_member_days', 7)) THEN
    RETURN 'You can fly for partners after ' || public.alliance_cfg('alliance_crew_min_member_days', 7) || ' days in the alliance'; END IF;
  IF NOT c.alliance_crew_enabled THEN RETURN 'That airline has not opened its aircraft to alliance partners'; END IF;
  IF EXISTS (SELECT 1 FROM public.pilot_company_bans b WHERE b.company_id = p_company AND b.pilot_id = p_pilot) THEN RETURN 'That airline blocked you'; END IF;
  IF NOT public.sc_flow_eligible(p_pilot) THEN RETURN 'Your account needs more settled ACARS flights before it can earn commissions'; END IF;
  IF public.sc_flow_linked(p_pilot, c.user_id) THEN RETURN 'Not available between these two accounts'; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.alliance_crew_blocker(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.set_alliance_crew(p_enabled boolean, p_pct numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c public.companies%ROWTYPE; mx numeric := public.alliance_cfg('alliance_crew_max_commission_pct', 30);
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.alliances_on(uid) THEN RAISE EXCEPTION 'Alliances are not open yet' USING ERRCODE = '42501'; END IF;
  SELECT * INTO c FROM public.companies WHERE user_id = uid AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No airline'; END IF;
  IF p_pct IS NULL OR p_pct < 0 OR p_pct > mx THEN RAISE EXCEPTION 'Commission must be between 0 and % percent', mx; END IF;
  UPDATE public.companies SET alliance_crew_enabled = coalesce(p_enabled, false), alliance_commission_pct = round(p_pct, 2) WHERE id = c.id;
  RETURN jsonb_build_object('ok', true, 'enabled', coalesce(p_enabled, false), 'commission_pct', round(p_pct, 2));
END $$;

-- Partnerskie samoloty + moje loty sojusznicze: jedna slim odpowiedź (≤ 100 samolotów, ≤ 10 lotów), bez pollingu.
CREATE OR REPLACE FUNCTION public.alliance_crew_fleet() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); me public.alliance_memberships%ROWTYPE; my_co public.companies%ROWTYPE; fleet jsonb; fl jsonb; prof public.profiles%ROWTYPE;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.alliances_on(uid) THEN RAISE EXCEPTION 'Alliances are not open yet' USING ERRCODE = '42501'; END IF;
  SELECT * INTO my_co FROM public.companies WHERE user_id = uid AND NOT is_personal;
  SELECT * INTO prof FROM public.profiles WHERE id = uid;
  SELECT * INTO me FROM public.alliance_memberships WHERE user_id = uid AND left_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('member', false); END IF;
  SELECT coalesce(jsonb_agg(x ORDER BY x->>'company_icao', x->>'registration'), '[]'::jsonb) INTO fleet FROM (
    SELECT jsonb_build_object('id', a.id, 'registration', a.registration, 'location_icao', a.location_icao, 'status', a.status,
             'company_name', c.name, 'company_icao', c.icao_code, 'commission_pct', c.alliance_commission_pct,
             'model', t.manufacturer || ' ' || t.model, 'tier', t.tier, 'pax', t.pax, 'range_nm', t.range_nm,
             'rated', t.tier = ANY(prof.type_ratings), 'blocker', public.alliance_crew_blocker(uid, c.id)) x
      FROM public.alliance_memberships pm
      JOIN public.companies c ON c.id = pm.company_id AND c.alliance_crew_enabled AND NOT (c.vacation_starts_at IS NOT NULL AND c.vacation_ends_at > now())
      JOIN public.fleet_aircraft a ON a.company_id = c.id AND a.returned_at IS NULL AND a.status = 'AVAILABLE'
      JOIN public.aircraft_types t ON t.id = a.aircraft_type_id
     WHERE pm.alliance_id = me.alliance_id AND pm.left_at IS NULL AND pm.company_id <> me.company_id
     LIMIT 100) s;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'flight_number', f.flight_number, 'status', f.status, 'origin_icao', f.origin_icao,
           'destination_icao', f.destination_icao, 'commission_pct', f.alliance_commission_pct, 'created_at', f.created_at) ORDER BY f.created_at DESC), '[]'::jsonb) INTO fl
    FROM (SELECT * FROM public.flights WHERE pilot_id = uid AND alliance_id IS NOT NULL ORDER BY created_at DESC LIMIT 10) f;
  RETURN jsonb_build_object('member', true, 'my_crew_enabled', coalesce(my_co.alliance_crew_enabled, false), 'my_commission_pct', coalesce(my_co.alliance_commission_pct, 10),
    'max_commission_pct', public.alliance_cfg('alliance_crew_max_commission_pct', 30), 'aircraft', fleet, 'flights', fl);
END $$;

-- 4) Lot dla partnera: ta sama ścieżka co pilot_flight_action (dispatch_flight pod act_as właściciela), bez zmiany jej definicji -----
CREATE OR REPLACE FUNCTION public.alliance_flight_action(p_action text, p_aircraft uuid DEFAULT NULL, p_destination text DEFAULT NULL,
                                                         p_flight_number text DEFAULT NULL, p_flight uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); p public.profiles%ROWTYPE; a public.fleet_aircraft%ROWTYPE; c public.companies%ROWTYPE; t public.aircraft_types%ROWTYPE;
        f public.flights%ROWTYPE; q jsonb; costs numeric; old text; fid uuid; why text; pct numeric; alid uuid;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT public.alliances_on(uid) THEN RAISE EXCEPTION 'Alliances are not open yet' USING ERRCODE = '42501'; END IF;
  SELECT * INTO p FROM public.profiles WHERE id = uid;
  IF p_action IN ('quote', 'dispatch') THEN
    SELECT * INTO a FROM public.fleet_aircraft WHERE id = p_aircraft FOR UPDATE;
    IF NOT FOUND OR a.returned_at IS NOT NULL THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
    why := public.alliance_crew_blocker(uid, a.company_id);
    IF why IS NOT NULL THEN RAISE EXCEPTION '%', why USING ERRCODE = '42501'; END IF;
    SELECT * INTO c FROM public.companies WHERE id = a.company_id;
    IF c.vacation_starts_at IS NOT NULL AND c.vacation_ends_at > now() THEN RAISE EXCEPTION 'That airline is on vacation'; END IF;
    PERFORM public.assert_aircraft_company_open(a.id);
    SELECT * INTO t FROM public.aircraft_types WHERE id = a.aircraft_type_id;
    IF NOT (t.tier = ANY (p.type_ratings)) THEN RAISE EXCEPTION 'Type rating for Tier % required', t.tier; END IF;
    pct := c.alliance_commission_pct;
    old := public.act_as(c.user_id);
    q := public.flight_quote(a.id, upper(p_destination));
    PERFORM set_config('request.jwt.claims', old, true);
    costs := (q->>'fuel_cost')::numeric + (q->>'landing_fee')::numeric + (q->>'handling_fee')::numeric + (q->>'maintenance')::numeric;
    IF p_action = 'quote' THEN
      RETURN q || jsonb_build_object('pilot_mode', 'ALLIANCE', 'commission_pct', pct, 'operating_costs', costs,
        'pilot_share', greatest(round((q->>'net')::numeric * pct / 100, 2), 0));
    END IF;
    SELECT m.alliance_id INTO alid FROM public.alliance_memberships m WHERE m.company_id = c.id AND m.left_at IS NULL;
    PERFORM set_config('smoothsky.pilot_id', uid::text, true);
    PERFORM set_config('smoothsky.pilot_mode', 'FREELANCE', true);       -- istniejący tryb: CHECK i CR-76 bez zmian
    PERFORM set_config('smoothsky.pilot_pct', '0', true);                 -- split_pilot_result nie wypłaca nic; prowizję liczy alliance_split_result
    PERFORM set_config('smoothsky.pilot_funding', '0', true);
    PERFORM set_config('smoothsky.alliance_id', alid::text, true);
    PERFORM set_config('smoothsky.alliance_pct', pct::text, true);
    old := public.act_as(c.user_id);
    fid := public.dispatch_flight(a.id, upper(p_destination), coalesce(p_flight_number, ''));
    PERFORM set_config('request.jwt.claims', old, true);
    PERFORM set_config('smoothsky.pilot_id', '', true);
    PERFORM set_config('smoothsky.alliance_id', '', true);
    PERFORM set_config('smoothsky.alliance_pct', '', true);
    RETURN jsonb_build_object('flight_id', fid, 'mode', 'ALLIANCE', 'commission_pct', pct);
  END IF;
  IF p_action IN ('start', 'settle', 'cancel') THEN
    SELECT * INTO f FROM public.flights WHERE id = p_flight AND pilot_id = uid AND alliance_id IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Flight not found'; END IF;
    SELECT * INTO c FROM public.companies WHERE id = f.company_id;
    old := public.act_as(c.user_id);
    IF p_action = 'start' THEN PERFORM public.start_test_flight(f.id);
    ELSIF p_action = 'settle' THEN q := public.settle_flight(f.id, '{}'::jsonb);
    ELSE PERFORM public.cancel_test_flight(f.id); END IF;
    PERFORM set_config('request.jwt.claims', old, true);
    RETURN coalesce(q, jsonb_build_object('ok', true));
  END IF;
  RAISE EXCEPTION 'Unknown action';
END $$;

-- 5) Wyzwalacze na flights ------------------------------------------------------------------------------------------------------------
-- Pieczęć sojuszu (po attach_flight_pilot, który ustawia pilot_id): alfabetycznie 'x_' odpala się na końcu BEFORE INSERT.
CREATE OR REPLACE FUNCTION public.alliance_flight_stamp() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE aid text := nullif(current_setting('smoothsky.alliance_id', true), ''); pct text := nullif(current_setting('smoothsky.alliance_pct', true), ''); owner uuid;
BEGIN
  IF aid IS NOT NULL AND pct IS NOT NULL AND NEW.pilot_id IS NOT NULL THEN
    NEW.alliance_id := aid::uuid; NEW.alliance_commission_pct := pct::numeric;
    -- (a) pilot: jeden aktywny lot pilota naraz (własna linia pilota NIE jest blokowana: jej loty lecą dalej niezależnie)
    IF EXISTS (SELECT 1 FROM public.flights f WHERE f.pilot_id = NEW.pilot_id AND f.status IN ('DISPATCHED','EN_ROUTE','DIVERTED')) THEN
      RAISE EXCEPTION 'Finish your active flight before flying for an alliance partner' USING ERRCODE = 'P0409';
    END IF;
    -- (b) sojusz: tylu aktywnych lotów załogowych naraz, ile pozwala alliance_crew_max_active (domyślnie 1)
    PERFORM pg_advisory_xact_lock(hashtextextended('alliance_crew:' || aid, 0));
    IF (SELECT count(*) FROM public.flights f WHERE f.alliance_id = aid::uuid AND f.status IN ('DISPATCHED','EN_ROUTE','DIVERTED'))
         >= public.alliance_cfg('alliance_crew_max_active', 1) THEN
      RAISE EXCEPTION 'Alliance codeshare flight in progress: only % at a time is allowed for pilots of this alliance', public.alliance_cfg('alliance_crew_max_active', 1) USING ERRCODE = 'P0409';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS x_alliance_flight_stamp ON public.flights;
CREATE TRIGGER x_alliance_flight_stamp BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.alliance_flight_stamp();

-- Wypłata prowizji sojuszniczej po rozliczeniu: guard CR-80 decyduje o kwocie; nigdy nie rzuca (nie blokuje rozliczenia lotu).
CREATE OR REPLACE FUNCTION public.alliance_split_result() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE net numeric; want numeric; allowed numeric; owner uuid; pilot_co uuid; label text;
BEGIN
  IF NEW.alliance_id IS NULL OR NEW.pilot_id IS NULL OR NEW.status <> 'COMPLETED' OR OLD.status = 'COMPLETED' THEN RETURN NEW; END IF;
  BEGIN
    net := coalesce((NEW.settlement->>'net')::numeric, 0);
    IF net <= 0 THEN RETURN NEW; END IF;
    want := round(net * coalesce(NEW.alliance_commission_pct, 0) / 100, 2);
    IF want <= 0 THEN RETURN NEW; END IF;
    SELECT c.user_id INTO owner FROM public.companies c WHERE c.id = NEW.company_id;
    SELECT c.id INTO pilot_co FROM public.companies c WHERE c.user_id = NEW.pilot_id AND NOT c.is_personal LIMIT 1;
    allowed := public.sc_flow_guard('ALLIANCE_COMMISSION', owner, NEW.pilot_id, want, 'flight:' || NEW.id, NEW.company_id, pilot_co);
    IF allowed > 0 THEN
      label := coalesce(NEW.flight_number, '') || ' · ' || NEW.origin_icao || ' → ' || NEW.destination_icao;
      PERFORM public.company_post(NEW.company_id, 'PILOT_COMMISSION', 'CREW_EXPENSE', 'COMPANY_CASH', -allowed, 'ALLIANCE_COMMISSION – ' || label, NEW.id::text, 'flight:' || NEW.id || ':ALLIANCE_COMMISSION');
      PERFORM public.pilot_post(NEW.pilot_id, 'ALLIANCE_COMMISSION', allowed, 'Alliance commission – ' || label);
    END IF;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'alliance_split_result % failed: %', NEW.id, SQLERRM;     -- rozliczenie lotu nigdy nie pada przez prowizję
  END;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS alliance_split_result ON public.flights;
CREATE TRIGGER alliance_split_result AFTER UPDATE OF status ON public.flights FOR EACH ROW
  WHEN (NEW.alliance_id IS NOT NULL AND NEW.status = 'COMPLETED' AND OLD.status IS DISTINCT FROM 'COMPLETED') EXECUTE FUNCTION public.alliance_split_result();

-- 6) D6: partnerzy nie kupują udziałów w swoich liniach; każdy zakup udziału jest logowany w kanale STAKE (log-only) -----------------
CREATE OR REPLACE FUNCTION public.alliance_stake_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.alliance_memberships hm
               JOIN public.companies c ON c.id = NEW.company_id
               JOIN public.alliance_memberships om ON om.company_id = c.id AND om.left_at IS NULL AND om.alliance_id = hm.alliance_id
              WHERE hm.user_id = NEW.holder_id AND hm.left_at IS NULL) THEN
    RAISE EXCEPTION 'Alliance partners cannot hold stakes in each other''s airlines' USING ERRCODE = 'P0482';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS alliance_stake_guard ON public.company_stakes;
CREATE TRIGGER alliance_stake_guard BEFORE INSERT ON public.company_stakes FOR EACH ROW EXECUTE FUNCTION public.alliance_stake_guard();

CREATE OR REPLACE FUNCTION public.alliance_stake_log() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE owner uuid;
BEGIN
  BEGIN
    SELECT c.user_id INTO owner FROM public.companies c WHERE c.id = NEW.company_id;
    PERFORM public.sc_flow_guard('STAKE', NEW.holder_id, owner, NEW.price_paid, 'stake:' || NEW.id, NULL, NEW.company_id);
  EXCEPTION WHEN others THEN RAISE WARNING 'alliance_stake_log % failed: %', NEW.id, SQLERRM; END;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS alliance_stake_log ON public.company_stakes;
CREATE TRIGGER alliance_stake_log AFTER INSERT ON public.company_stakes FOR EACH ROW EXECUTE FUNCTION public.alliance_stake_log();

-- 7) Kanał ALLIANCE_COMMISSION: włączenie z niskimi limitami startowymi (tylko jeśli nadal domyślne z 0172; nie nadpisuje strojenia admina) ----
UPDATE public.sc_flow_channels SET enabled = true, pair_weekly_cap = 5000, payee_weekly_cap = 20000, updated_at = now()
 WHERE channel = 'ALLIANCE_COMMISSION' AND enabled = false AND pair_weekly_cap = 20000 AND payee_weekly_cap = 100000;

-- 8) Uprawnienia ---------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.set_alliance_crew(boolean, numeric), public.alliance_crew_fleet(), public.alliance_flight_action(text, uuid, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_alliance_crew(boolean, numeric), public.alliance_crew_fleet(), public.alliance_flight_action(text, uuid, text, text, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.alliance_flight_stamp(), public.alliance_split_result(), public.alliance_stake_guard(), public.alliance_stake_log() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Po-sprawdzenie (tylko odczyt):
--   SELECT channel, enabled, log_only, pair_weekly_cap, payee_weekly_cap FROM sc_flow_channels WHERE channel IN ('ALLIANCE_COMMISSION','STAKE');
--   SELECT tgname FROM pg_trigger WHERE tgrelid IN ('public.flights'::regclass,'public.company_stakes'::regclass) AND tgname LIKE '%alliance%';
