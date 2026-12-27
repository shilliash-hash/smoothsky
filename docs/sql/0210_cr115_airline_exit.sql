-- 0210 · CR-115: zamknięcie linii i powrót do freelancera
-- Ręczna, powtarzalna migracja (DEV → PROD). Jedna transakcja: jeśli kotwica nie pasuje, nic się nie zmienia.
-- Wymaga: 0174/0175 (sojusze), 0192 (CR-97), 0194 (CR-99), 0195 (CR-101), 0196 (CR-102), 0207 (CR-113).
-- Jedna droga: ta sama firma przechodzi AIRLINE → FREELANCER. Żadnej drugiej firmy i żadnego nowego grantu startowego linii.
-- Pieniądze (L = gotówka po upłynnieniu majątku): udziałowcy pct × L; kapitał startowy wraca do systemu;
--   z zysku część od razu do portfela pilota (z limitem, minus firmowe pieniądze wydane wcześniej na prywatny samolot),
--   reszta zamrożona do powrotu do linii. Freelancer zaczyna z freelancer_start_capital. Dług: umorzony, portfel i prywatny samolot przepadają.
-- Włącznik: economy_config.airline_exit_enabled (startuje jako false). Po samej migracji gracze nie widzą różnicy.
-- Nie zmienia: zamrożonych wycen, rozliczonych lotów, istniejących wpisów ledger, stawek, klienta ACARS.
-- ROLLBACK funkcjonalny: UPDATE economy_config SET value='false' WHERE key='airline_exit_enabled'.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 0) Kontrola wymagań -------------------------------------------------------------------------------------------------------------
DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['convert_to_airline(text,text,text,boolean)','freelancer_status()','buy_stake(uuid,numeric)','freelancer_blocker(uuid,uuid)',
    'private_forfeit(uuid,uuid,text)','sc_flow_eligible(uuid)','terminate_lease_early(uuid)','manage_lease(uuid,text,integer)','cr46_finalize_fob(uuid,numeric)',
    'cr48_ownership_terms_for(public.fleet_aircraft)','company_post(uuid,text,text,text,numeric,text,text,text)','company_cash(uuid)','pilot_post(uuid,text,numeric,text)',
    'rp_settle_company_week(uuid,date)','alliance_leave()','release_coop_leg(uuid)','release_coop_rofr(uuid)','release_hub_connection(uuid)',
    'cancel_special_mission(uuid)','process_due_obligations()','leaderboards_mark_stale()','freelancer_on()','owner_private_on()'] LOOP
    IF to_regprocedure('public.' || fn) IS NULL THEN RAISE EXCEPTION 'CR115: missing function %', fn; END IF;
  END LOOP;
END $$;

-- 1) Kolumny i konfiguracja -------------------------------------------------------------------------------------------------------
ALTER TABLE public.freelancer_careers ADD COLUMN IF NOT EXISTS airline_closed_at timestamptz; -- ostatnie zamknięcie linii
ALTER TABLE public.freelancer_careers ADD COLUMN IF NOT EXISTS exit_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.freelancer_careers ADD COLUMN IF NOT EXISTS frozen_sc numeric NOT NULL DEFAULT 0; -- wraca przy odbudowie linii
ALTER TABLE public.freelancer_careers ADD COLUMN IF NOT EXISTS exit jsonb;                              -- rozliczenie ostatniego zamknięcia

INSERT INTO public.economy_config (key, value, description) VALUES
 ('airline_exit_enabled',         'false',  'CR-115: an airline owner can close the airline and go back to a freelancer career.'),
 ('airline_exit_wallet_share',    '0.5',    'CR-115: share of the profit (cash above the starting capital) paid to the pilot wallet at once; the rest is frozen until the owner starts an airline again.'),
 ('airline_exit_wallet_cap',      '350000', 'CR-115: highest amount paid to the pilot wallet when an airline is closed (SC).'),
 ('airline_exit_return_days',     '30',     'CR-115: days after closing before the freelancer can start an airline again.'),
 ('airline_exit_repeat_days',     '90',     'CR-115: days after the return before the airline can be closed again.'),
 ('airline_exit_stake_lock_days', '90',     'CR-115: days after closing in which the former owner cannot buy stakes.')
ON CONFLICT (key) DO UPDATE SET description = excluded.description;

CREATE OR REPLACE FUNCTION public.airline_exit_config_ok(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN k NOT LIKE 'airline\_exit\_%' THEN true
    WHEN k = 'airline_exit_enabled' THEN jsonb_typeof(v) = 'boolean'
    WHEN jsonb_typeof(v) <> 'number' THEN false
    WHEN k = 'airline_exit_wallet_share' THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
    WHEN k = 'airline_exit_wallet_cap' THEN (v #>> '{}')::numeric BETWEEN 0 AND 10000000
    ELSE (v #>> '{}')::numeric BETWEEN 0 AND 365 AND (v #>> '{}')::numeric = trunc((v #>> '{}')::numeric) END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'airline_exit_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT airline_exit_config_bounds CHECK (public.airline_exit_config_ok(key, value));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.airline_exit_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT freelancer_on() AND coalesce((SELECT (value #>> '{}')::boolean FROM economy_config WHERE key = 'airline_exit_enabled'), false) $$;

-- Typ wpisu z ŻYWEGO constraintu (wzór 0192)
DO $$
DECLARE d text; types text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'company_ledger_entry_type_check' AND conrelid = 'public.company_ledger'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'CR115: company_ledger_entry_type_check missing'; END IF;
  IF position('AIRLINE_EXIT' IN d) > 0 THEN RETURN; END IF;
  SELECT array_agg(DISTINCT t) INTO types FROM (
    SELECT m[1] AS t FROM regexp_matches(d, '''([A-Z0-9_]+)''', 'g') m
    UNION SELECT trim(x) FROM regexp_matches(d, '\{([A-Z0-9_,]+)\}', 'g') b, regexp_split_to_table(b[1], ',') x
    UNION SELECT 'AIRLINE_EXIT') s WHERE t <> '';
  IF coalesce(array_length(types, 1), 0) < 40 THEN RAISE EXCEPTION 'CR115: could not parse the live ledger constraint: %', d; END IF;
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))', types);
END $$;

ALTER TABLE public.private_forfeits DROP CONSTRAINT IF EXISTS private_forfeits_reason_check;
ALTER TABLE public.private_forfeits ADD CONSTRAINT private_forfeits_reason_check CHECK (reason IN ('RESTRUCTURE','ADMIN_RESET','AIRLINE_EXIT'));

-- 2) Blokady ----------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.airline_exit_blockers(p_user uuid, p_company uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE res jsonb := '[]'::jsonb; b text; r record; msg text; k freelancer_careers; again timestamptz;
BEGIN
  IF NOT airline_exit_on() THEN
    RETURN jsonb_build_array(jsonb_build_object('code', 'DISABLED', 'text', 'Closing an airline is not available yet')); END IF;
  b := freelancer_blocker(p_user, p_company);
  IF b = 'ACTIVE_FLIGHT' THEN res := res || jsonb_build_object('code', b, 'text', 'Finish or cancel all active flights of the airline and your own flights first');
  ELSIF b = 'FROZEN' THEN res := res || jsonb_build_object('code', b, 'text', 'End the account freeze first'); END IF;
  FOR r IN SELECT f AS plane, f.registration, f.ownership, f.status, f.reserved_until,
                  (SELECT c.ends_at FROM lease_contracts c WHERE c.aircraft_id = f.id ORDER BY c.starts_at DESC LIMIT 1) AS ends_at
             FROM fleet_aircraft f WHERE f.company_id = p_company AND f.returned_at IS NULL ORDER BY f.registration LOOP
    msg := NULL;
    IF r.ownership = 'OWNED' THEN
      msg := cr48_ownership_terms_for(r.plane) ->> 'buyback_blocked';
      IF msg IS NULL AND coalesce((cr48_ownership_terms_for(r.plane) ->> 'buyback_payout')::numeric, 0) <= 0 THEN msg := 'No broker offer for this aircraft'; END IF;
    ELSIF r.reserved_until > now() THEN msg := 'Aircraft is reserved by a pilot';
    ELSIF r.ownership = 'LEASED' AND r.ends_at > now() AND r.status <> 'AVAILABLE' THEN msg := 'Aircraft must be available to end the lease';
    END IF;
    IF msg IS NOT NULL THEN res := res || jsonb_build_object('code', 'AIRCRAFT', 'text', r.registration || ': ' || msg); END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM alliance_memberships m WHERE m.company_id = p_company AND m.left_at IS NULL AND m.role = 'LEAD'
              AND EXISTS (SELECT 1 FROM alliance_memberships o WHERE o.alliance_id = m.alliance_id AND o.left_at IS NULL AND o.id <> m.id)) THEN
    res := res || jsonb_build_object('code', 'ALLIANCE_LEAD', 'text', 'Hand the alliance lead to another member (or dissolve the alliance) first'); END IF;
  IF EXISTS (SELECT 1 FROM pirep_reviews WHERE company_id = p_company AND state = 'OPEN' AND kind = 'FLAGGED') THEN
    res := res || jsonb_build_object('code', 'PIREP_REVIEW', 'text', 'A flight of the airline is waiting for a PIREP review'); END IF;
  SELECT * INTO k FROM freelancer_careers WHERE user_id = p_user;
  IF k.exit_count > 0 THEN
    again := k.converted_at + make_interval(days => economy_number_or('airline_exit_repeat_days', 90)::int);
    IF again > now() THEN res := res || jsonb_build_object('code', 'TOO_SOON', 'text',
      'You can close an airline again from ' || to_char(again AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"')); END IF;
  END IF;
  RETURN res;
END $$;

-- 3) Wykonanie (wewnętrzne). Wycena = ten sam kod uruchomiony w podtransakcji i cofnięty, więc nie może się różnić. ----------------
CREATE OR REPLACE FUNCTION public.airline_exit_run(p_company uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c companies; k freelancer_careers; p profiles; r record; f fleet_aircraft; o jsonb;
  cash0 numeric; before numeric; lcash numeric; rest numeric; start0 numeric := economy_number_or('freelancer_start_capital', 1500);
  capital numeric := economy_number('starting_capital'); planes jsonb := '[]'::jsonb; stakes numeric := 0; price numeric; taken numeric := 0;
  profit numeric := 0; to_wallet numeric := 0; frozen numeric := 0; debt numeric := 0; funding numeric := 0; eligible boolean; key text;
  forfeited boolean := false; pilots int := 0; fbos int := 0; n int; cs text; res jsonb;
BEGIN
  SELECT * INTO c FROM companies WHERE id = p_company AND user_id = uid AND NOT is_personal AND business_type = 'AIRLINE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only an airline owner can close the airline'; END IF;
  PERFORM process_due_obligations();                       -- czynsze, FBO i dywidendy należne do teraz
  cash0 := company_cash(c.id);
  SELECT * INTO k FROM freelancer_careers WHERE user_id = uid FOR UPDATE;
  n := coalesce(k.exit_count, 0) + 1;
  key := 'airline_exit:' || c.id || ':' || n || ':';

  -- 3a) flota: własne po cenie brokera, leasing wg zwykłych zasad zakończenia, wynajem ze zwrotem depozytu
  FOR r IN SELECT id FROM fleet_aircraft WHERE company_id = c.id AND returned_at IS NULL ORDER BY registration LOOP
    SELECT * INTO f FROM fleet_aircraft WHERE id = r.id FOR UPDATE;
    before := company_cash(c.id);
    UPDATE used_aircraft_listings SET status = 'CANCELLED', closed_at = now() WHERE fleet_aircraft_id = f.id AND status = 'ACTIVE';
    IF f.ownership = 'OWNED' THEN
      o := cr48_ownership_terms_for(f);
      UPDATE fleet_aircraft SET status = 'RETURNED', returned_at = now(), reserved_by = NULL, reserved_until = NULL WHERE id = f.id;
      PERFORM company_post(c.id, 'USED_AIRCRAFT_SALE', 'COMPANY_CASH', 'AIRCRAFT_ASSET', (o ->> 'buyback_payout')::numeric,
        'Broker buyback – ' || f.registration || ' (airline closed)', f.registration, 'broker_buyback:' || f.id);
    ELSIF f.ownership = 'LEASED' AND EXISTS (SELECT 1 FROM lease_contracts x WHERE x.aircraft_id = f.id AND x.ended_at IS NULL AND x.ends_at > now()) THEN
      PERFORM terminate_lease_early(f.id);
    ELSIF f.ownership = 'LEASED' AND EXISTS (SELECT 1 FROM lease_contracts x WHERE x.aircraft_id = f.id) THEN
      PERFORM manage_lease(f.id, 'return');
    ELSE
      UPDATE fleet_aircraft SET status = 'RETURNED', returned_at = now(), reserved_by = NULL, reserved_until = NULL WHERE id = f.id;
    END IF;
    planes := planes || jsonb_build_object('registration', f.registration, 'ownership', f.ownership, 'amount', company_cash(c.id) - before);
  END LOOP;

  -- 3b) trasy rozkładowe: zamknięte tygodnie rozliczone, bieżące unieważnione
  FOR r IN SELECT DISTINCT week_start FROM route_pledge_weeks WHERE company_id = c.id AND settled_at IS NULL AND rp_week_end(week_start) <= now() ORDER BY 1 LOOP
    PERFORM rp_settle_company_week(c.id, r.week_start);
  END LOOP;
  UPDATE route_pledge_weeks SET result = 'VOID', settled_at = now(), bonus_status = 'NONE' WHERE company_id = c.id AND settled_at IS NULL;
  UPDATE route_pledges SET status = 'ENDED', end_reason = 'FBO_CLOSED', ended_at = now() WHERE company_id = c.id AND status = 'ACTIVE';

  -- 3c) magazyny i FBO (opłata proporcjonalna + zwykłe odzyskanie, jak przy likwidacji bazy)
  UPDATE warehouse_orders SET status = 'CANCELLED', end_reason = 'FBO_CLOSED', ended_at = now() WHERE company_id = c.id AND status = 'ACTIVE';
  UPDATE warehouse_lots SET kg_expired = kg_expired + kg_left, kg_left = 0, status = 'EXPIRED' WHERE company_id = c.id AND status = 'STORED';
  FOR r IN SELECT id FROM company_fobs WHERE company_id = c.id AND closed_at IS NULL ORDER BY created_at, id LOOP
    UPDATE company_fobs SET decommission_requested_at = coalesce(decommission_requested_at, now()), decommission_effective_at = now() WHERE id = r.id;
    PERFORM cr46_finalize_fob(r.id, company_cash(c.id));
    fbos := fbos + 1;
  END LOOP;

  -- 3d) załoga, podania, rezerwacje, sojusz, zlecenia właściciela
  FOR r IN SELECT id AS pilot, 'ROSTER' AS mode FROM profiles WHERE roster_company_id = c.id AND id <> uid
           UNION ALL SELECT pilot_id, 'FREELANCE' FROM pilot_freelance_access WHERE company_id = c.id AND pilot_id <> uid LOOP
    INSERT INTO pilot_membership_events (company_id, pilot_id, event, mode, reason, actor_id)
      VALUES (c.id, r.pilot, 'DISMISSED', r.mode, 'The airline was closed by its owner', uid);
    UPDATE profiles SET recruit_unseen = recruit_unseen + 1 WHERE id = r.pilot;
    pilots := pilots + 1;
  END LOOP;
  UPDATE profiles SET roster_company_id = NULL, roster_joined_at = NULL WHERE roster_company_id = c.id;
  DELETE FROM pilot_freelance_access WHERE company_id = c.id;
  DELETE FROM pilot_reputation_influence WHERE company_id = c.id;
  FOR r IN UPDATE pilot_applications SET status = 'EXPIRED', decided_at = now() WHERE company_id = c.id AND status = 'PENDING' RETURNING pilot_id LOOP
    UPDATE profiles SET recruit_unseen = recruit_unseen + 1 WHERE id = r.pilot_id;
  END LOOP;
  IF EXISTS (SELECT 1 FROM alliance_memberships WHERE company_id = c.id AND left_at IS NULL) THEN PERFORM alliance_leave(); END IF;
  UPDATE alliance_invites SET status = 'CANCELLED', decided_at = now() WHERE company_id = c.id AND status = 'PENDING';
  FOR r IN SELECT id FROM coop_cargo_legs WHERE user_id = uid AND company_id = c.id AND status = 'RESERVED' LOOP PERFORM release_coop_leg(r.id); END LOOP;
  FOR r IN SELECT id FROM coop_cargo_contracts WHERE rofr_company_id = c.id AND rofr_until > now() LOOP PERFORM release_coop_rofr(r.id); END LOOP;
  FOR r IN SELECT id FROM hub_connections WHERE claimed_by = uid AND company_id = c.id AND status = 'CLAIMED' LOOP PERFORM release_hub_connection(r.id); END LOOP;
  FOR r IN SELECT id FROM special_missions WHERE accepted_by = uid AND status = 'ACCEPTED' AND flight_id IS NULL LOOP PERFORM cancel_special_mission(r.id); END LOOP;

  -- 3e) rozliczenie pieniędzy
  lcash := company_cash(c.id);
  IF lcash < 0 THEN
    debt := -lcash;
    forfeited := owner_private_on() AND (pilot_balance(uid) > 0 OR EXISTS (SELECT 1 FROM fleet_aircraft x JOIN companies h ON h.id = x.company_id
                  WHERE h.user_id = uid AND h.is_personal AND x.returned_at IS NULL));
    PERFORM private_forfeit(uid, c.id, 'AIRLINE_EXIT');            -- musi być przed zmianą typu firmy
    PERFORM company_post(c.id, 'AIRLINE_EXIT', 'COMPANY_CASH', 'SYSTEM_TREASURY', debt, 'Airline closed – debt written off', NULL, key || 'debt');
  END IF;
  FOR r IN SELECT * FROM company_stakes WHERE company_id = c.id AND sold_at IS NULL ORDER BY acquired_at, id FOR UPDATE LOOP
    price := round(greatest(lcash, 0) * r.pct / 100, 2);
    IF price > 0 THEN
      PERFORM company_post(c.id, 'STAKE_BUYBACK', 'EQUITY', 'COMPANY_CASH', -price, 'STAKE_BUYBACK – ' || r.pct || '% (airline closed)', r.id::text, 'stake_buyback:' || r.id);
      PERFORM pilot_post(r.holder_id, 'STAKE_SALE', price, 'Stake paid out – ' || r.pct || '% of ' || c.name || ' (airline closed)');
      stakes := stakes + price;
    END IF;
    UPDATE company_stakes SET sold_at = now(), sale_price = price WHERE id = r.id;
  END LOOP;
  rest := greatest(company_cash(c.id), 0);
  taken := least(rest, capital);
  profit := rest - taken;
  eligible := sc_flow_eligible(uid);
  SELECT coalesce(-sum(company_delta), 0) INTO funding FROM company_ledger
   WHERE company_id = c.id AND entry_type = 'OWNER_PRIVATE_FUNDING' AND created_at > coalesce(k.airline_closed_at, '-infinity'::timestamptz);
  IF eligible THEN
    to_wallet := greatest(0, least(round(profit * economy_number_or('airline_exit_wallet_share', 0.5), 2), economy_number_or('airline_exit_wallet_cap', 350000)) - greatest(funding, 0));
  END IF;
  frozen := profit - to_wallet;
  IF taken > 0 THEN
    PERFORM company_post(c.id, 'AIRLINE_EXIT', 'SYSTEM_TREASURY', 'COMPANY_CASH', -taken, 'Airline closed – starting capital returned', NULL, key || 'capital'); END IF;
  IF to_wallet > 0 THEN
    PERFORM company_post(c.id, 'AIRLINE_EXIT', 'PILOT_WALLET', 'COMPANY_CASH', -to_wallet, 'Airline closed – moved to your pilot wallet', NULL, key || 'wallet');
    PERFORM pilot_post(uid, 'AIRLINE_EXIT', to_wallet, 'Airline closed – your share of the profit');
  END IF;
  IF frozen > 0 THEN
    PERFORM company_post(c.id, 'AIRLINE_EXIT', 'SYSTEM_TREASURY', 'COMPANY_CASH', -frozen, 'Airline closed – frozen until you start an airline again', NULL, key || 'frozen'); END IF;
  IF start0 > 0 THEN
    PERFORM company_post(c.id, 'AIRLINE_EXIT', 'COMPANY_CASH', 'SYSTEM_TREASURY', start0, 'Freelancer starting capital', NULL, key || 'freelancer'); END IF;

  -- 3f) ta sama firma staje się freelancerem
  SELECT * INTO p FROM profiles WHERE id = uid FOR UPDATE;
  cs := coalesce(nullif(trim(p.callsign), ''), 'Pilot ' || c.icao_code);
  PERFORM set_config('smoothsky.career_change', c.id::text, true);
  UPDATE companies SET business_type = 'FREELANCER', name = 'Freelance · ' || cs, freelancer_icao = home_base_icao, hiring_mode = 'closed', is_hiring = false,
         stake_offer_pct = 0, recruit_pending = 0, pilot_alerts = 0, alliance_pending = 0, alliance_notice = NULL, alliance_crew_enabled = false
   WHERE id = c.id;
  PERFORM set_config('smoothsky.career_change', '', true);
  UPDATE profiles SET career_role = 'PILOT_ONLY', callsign = cs, pilot_home_icao = coalesce(pilot_home_icao, c.home_base_icao),
         roster_company_id = NULL, roster_joined_at = NULL WHERE id = uid;

  res := jsonb_build_object('cash_before', cash0, 'aircraft', planes, 'fbos_closed', fbos, 'pilots_released', pilots, 'cash_after_sale', lcash,
    'stakes_paid', stakes, 'capital_returned', taken, 'profit', profit, 'wallet', to_wallet, 'frozen', frozen, 'private_funding', greatest(funding, 0),
    'wallet_eligible', eligible, 'debt_written_off', debt, 'private_forfeited', forfeited, 'freelancer_cash', start0,
    'return_at', now() + make_interval(days => economy_number_or('airline_exit_return_days', 30)::int));
  INSERT INTO freelancer_careers (user_id, company_id, airline_closed_at, exit_count, frozen_sc, exit)
    VALUES (uid, c.id, now(), 1, frozen, res)
  ON CONFLICT (user_id) DO UPDATE SET company_id = excluded.company_id, airline_closed_at = now(), exit_count = freelancer_careers.exit_count + 1,
    frozen_sc = freelancer_careers.frozen_sc + excluded.frozen_sc, exit = excluded.exit,
    earned = 0, flights = 0, converted_at = NULL, conversion = NULL, last_freeze_end = NULL;
  PERFORM leaderboards_mark_stale();
  RETURN res;
END $$;

-- 4) RPC dla właściciela ----------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.airline_exit_quote() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c companies; b jsonb; q jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO c FROM companies WHERE user_id = uid AND NOT is_personal AND business_type = 'AIRLINE';
  IF NOT FOUND THEN RAISE EXCEPTION 'Only an airline owner can close the airline'; END IF;
  b := airline_exit_blockers(uid, c.id);
  IF jsonb_array_length(b) = 0 THEN
    BEGIN
      q := airline_exit_run(c.id);
      RAISE EXCEPTION USING ERRCODE = 'CR115';          -- cofa wszystko; zmienna q zostaje
    EXCEPTION WHEN SQLSTATE 'CR115' THEN NULL;
    END;
  END IF;
  RETURN jsonb_build_object('icao', c.icao_code, 'name', c.name, 'blockers', b, 'quote', q,
    'return_days', economy_number_or('airline_exit_return_days', 30), 'repeat_days', economy_number_or('airline_exit_repeat_days', 90),
    'stake_lock_days', economy_number_or('airline_exit_stake_lock_days', 90));
END $$;

CREATE OR REPLACE FUNCTION public.airline_exit(p_confirm text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c companies; b jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO c FROM companies WHERE user_id = uid AND NOT is_personal AND business_type = 'AIRLINE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only an airline owner can close the airline'; END IF;
  IF upper(trim(coalesce(p_confirm, ''))) <> c.icao_code THEN RAISE EXCEPTION 'Type the ICAO code of your airline to confirm'; END IF;
  b := airline_exit_blockers(uid, c.id);
  IF jsonb_array_length(b) > 0 THEN RAISE EXCEPTION '%', b -> 0 ->> 'text'; END IF;
  RETURN airline_exit_run(c.id);
END $$;

REVOKE ALL ON FUNCTION public.airline_exit_run(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.airline_exit_blockers(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.airline_exit_quote() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.airline_exit(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.airline_exit_quote() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.airline_exit(text) TO authenticated, service_role;

-- 5) Łatki na żywych definicjach ---------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr115_patch(fn text, marker text, anchor text, repl text) RETURNS void
LANGUAGE plpgsql AS $p$
DECLARE src text; found int;
BEGIN
  src := replace(pg_get_functiondef(('public.' || fn)::regprocedure), E'\r\n', E'\n');
  IF position('/*CR115:' || marker || '*/' IN src) > 0 THEN RETURN; END IF;
  found := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF found <> 1 THEN RAISE EXCEPTION 'CR115: % — anchor "%" found % times, expected 1', fn, marker, found; END IF;
  IF position('/*CR115:' || marker || '*/' IN repl) = 0 THEN RAISE EXCEPTION 'CR115: patch % has no marker', marker; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;

DO $patch$
DECLARE a text;
BEGIN
  -- powrót do linii po zamknięciu: po okresie karencji, tylko pełny próg; zamrożone środki wracają do nowej linii
  a := 'IF NOT ready AND NOT coalesce(p_early, false) THEN';
  PERFORM pg_temp.cr115_patch('convert_to_airline(text,text,text,boolean)', 'return', a,
    $r$IF k.airline_closed_at IS NOT NULL THEN /*CR115:return*/
    IF now() < k.airline_closed_at + make_interval(days => economy_number_or('airline_exit_return_days', 30)::int) THEN
      RAISE EXCEPTION 'You can start an airline again from %', to_char((k.airline_closed_at + make_interval(days => economy_number_or('airline_exit_return_days', 30)::int)) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"'); END IF;
    IF NOT ready THEN RAISE EXCEPTION 'After closing an airline the full threshold applies: % SC earned on % own flights', economy_number('freelancer_convert_earned'), economy_number('freelancer_convert_flights'); END IF;
  END IF;
  $r$ || a);
  a := 'PERFORM set_config(''smoothsky.career_change'', c.id::text, true);';
  PERFORM pg_temp.cr115_patch('convert_to_airline(text,text,text,boolean)', 'frozen', a,
    'target := target + k.frozen_sc; /*CR115:frozen*/' || E'\n  ' || a);
  a := 'SET converted_at = now(), conversion = res';
  PERFORM pg_temp.cr115_patch('convert_to_airline(text,text,text,boolean)', 'clear', a, a || ', frozen_sc = 0 /*CR115:clear*/');

  a := '''converted_at'', k.converted_at, ''conversion'', k.conversion, ''active'', false';
  PERFORM pg_temp.cr115_patch('freelancer_status()', 'exit', a, a || ', ''exit_enabled'', airline_exit_on() /*CR115:exit*/');
  a := '''full'', jsonb_build_object(''company'', cap + keep,';
  PERFORM pg_temp.cr115_patch('freelancer_status()', 'return', a,
    '''returner'', k.airline_closed_at IS NOT NULL, ''frozen'', k.frozen_sc, /*CR115:return*/' || E'\n    '
    || '''return_at'', CASE WHEN k.airline_closed_at + make_interval(days => economy_number_or(''airline_exit_return_days'', 30)::int) > now() THEN k.airline_closed_at + make_interval(days => economy_number_or(''airline_exit_return_days'', 30)::int) END,' || E'\n    '
    || '''full'', jsonb_build_object(''company'', cap + keep + k.frozen_sc,');

  a := 'SELECT * INTO c FROM companies WHERE id=p_company AND NOT is_personal FOR UPDATE;';
  PERFORM pg_temp.cr115_patch('buy_stake(uuid,numeric)', 'stake', a,
    'IF EXISTS (SELECT 1 FROM freelancer_careers x WHERE x.user_id=uid AND x.airline_closed_at > now() - make_interval(days => economy_number_or(''airline_exit_stake_lock_days'', 90)::int)) THEN RAISE EXCEPTION ''You recently closed an airline: stakes are locked for a while''; END IF; /*CR115:stake*/' || E'\n' || a);
END $patch$;

COMMIT;

-- Kontrola (tylko odczyt): wszystkie pola powinny być true, a switch_on = false przed włączeniem.
SELECT to_regprocedure('public.airline_exit_quote()') IS NOT NULL AS quote_fn,
       to_regprocedure('public.airline_exit(text)') IS NOT NULL AS exit_fn,
       position('/*CR115:frozen*/' IN pg_get_functiondef('public.convert_to_airline(text,text,text,boolean)'::regprocedure)) > 0 AS convert_patched,
       position('/*CR115:return*/' IN pg_get_functiondef('public.freelancer_status()'::regprocedure)) > 0 AS status_patched,
       position('/*CR115:stake*/' IN pg_get_functiondef('public.buy_stake(uuid,numeric)'::regprocedure)) > 0 AS stake_patched,
       NOT has_function_privilege('authenticated', 'public.airline_exit_run(uuid)', 'EXECUTE') AS run_is_private,
       (SELECT value FROM public.economy_config WHERE key = 'airline_exit_enabled') AS switch_on;
