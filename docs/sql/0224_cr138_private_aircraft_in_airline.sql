-- 0224 · CR-138 · Prywatny samolot właściciela lata w jego linii. Ręcznie w Supabase, po 0194 i 0210. Można uruchomić ponownie.
-- Zasady: samolot stoi we flocie linii ze znacznikiem private_owner, więc Dispatch, misje, anulowanie, diverty i serwis działają tak jak dla każdego
--   samolotu firmy: firma płaci koszty i dostaje przychód. Lata nim tylko właściciel. Nie liczy się do limitu leasingów ani do wartości firmy.
--   Sprzedaż tylko brokerowi i tylko na konto prywatne. Restrukturyzacja i reset nadal go zabierają (bez wypłaty dla firmy).
-- Dotyczy tylko właścicieli linii (przełącznik CR-99 owner_private_enabled). Piloci i freelancerzy: bez zmian (konto prywatne płaci i zarabia).
-- Nie zmienia: wycen, rozliczonych lotów, istniejących wpisów ledger. Prywatny lot w toku dokończy się po staremu.
BEGIN;
DO $$ BEGIN
  IF to_regprocedure('public.sell_private_aircraft(uuid)') IS NULL THEN RAISE EXCEPTION 'CR138: run 0194 first'; END IF;
  IF to_regprocedure('public.airline_exit_run(uuid)') IS NULL THEN RAISE EXCEPTION 'CR138: run 0210 first'; END IF;
END $$;

ALTER TABLE public.fleet_aircraft ADD COLUMN IF NOT EXISTS private_owner uuid;
COMMENT ON COLUMN public.fleet_aircraft.private_owner IS 'CR-138: private aircraft of the airline owner, operated by the airline. NULL = company aircraft.';
CREATE UNIQUE INDEX IF NOT EXISTS fleet_aircraft_private_owner ON public.fleet_aircraft (private_owner) WHERE private_owner IS NOT NULL AND returned_at IS NULL;

-- 1) Przeniesienie między ukrytym hangarem a linią. Bez pieniędzy; data zakupu, godziny i nazwa zostają (trigger CR-48 by je wyzerował).
CREATE OR REPLACE FUNCTION public.private_attach(p_user uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a uuid; f fleet_aircraft;
BEGIN
  IF NOT owner_private_on() THEN RETURN NULL; END IF;
  SELECT id INTO a FROM companies WHERE user_id = p_user AND NOT is_personal AND business_type = 'AIRLINE' AND closed_at IS NULL FOR UPDATE;
  IF a IS NULL OR EXISTS (SELECT 1 FROM fleet_aircraft WHERE private_owner = p_user AND returned_at IS NULL) THEN RETURN NULL; END IF;
  SELECT x.* INTO f FROM fleet_aircraft x JOIN companies h ON h.id = x.company_id
   WHERE h.user_id = p_user AND h.is_personal AND x.ownership = 'OWNED' AND x.returned_at IS NULL ORDER BY x.leased_at DESC LIMIT 1 FOR UPDATE OF x;
  IF NOT FOUND OR f.status = 'FOR_SALE' OR EXISTS (SELECT 1 FROM flights WHERE aircraft_id = f.id AND status IN ('DISPATCHED','EN_ROUTE','DIVERTED')) THEN RETURN NULL; END IF;
  UPDATE fleet_aircraft SET company_id = a, private_owner = p_user, reserved_by = NULL, reserved_until = NULL WHERE id = f.id;
  UPDATE fleet_aircraft SET acquired_at = f.acquired_at, acquired_hours = f.acquired_hours, nickname = f.nickname WHERE id = f.id;
  RETURN f.id;
END $$;

CREATE OR REPLACE FUNCTION public.private_detach(p_user uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE h uuid; f fleet_aircraft;
BEGIN
  SELECT * INTO f FROM fleet_aircraft WHERE private_owner = p_user AND returned_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM flights WHERE aircraft_id = f.id AND status IN ('DISPATCHED','EN_ROUTE','DIVERTED')) THEN
    RAISE EXCEPTION 'Complete or cancel the active flight of % first', f.registration; END IF;
  SELECT id INTO h FROM companies WHERE user_id = p_user AND is_personal FOR UPDATE;
  IF h IS NULL THEN RAISE EXCEPTION 'CR138: private hangar missing'; END IF;
  UPDATE fleet_aircraft SET company_id = h, private_owner = NULL, reserved_by = NULL, reserved_until = NULL WHERE id = f.id;
  UPDATE fleet_aircraft SET acquired_at = f.acquired_at, acquired_hours = f.acquired_hours, nickname = f.nickname WHERE id = f.id;
  RETURN f.id;
END $$;

-- 2) Poprawki istniejących funkcji ------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr138_patch(fn text, marker text, anchor text, repl text) RETURNS void
LANGUAGE plpgsql AS $p$
DECLARE src text; found int;
BEGIN
  IF to_regprocedure('public.' || fn) IS NULL THEN RAISE EXCEPTION 'CR138: missing function %', fn; END IF;
  src := replace(pg_get_functiondef(('public.' || fn)::regprocedure), E'\r\n', E'\n');
  IF position('/*CR138:' || marker || '*/' IN src) > 0 THEN RETURN; END IF;
  found := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF found <> 1 THEN RAISE EXCEPTION 'CR138: % — anchor "%" found % times, expected 1', fn, marker, found; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;

DO $patch$
BEGIN
  -- zakup: jeden prywatny samolot naraz, od razu we flocie linii
  PERFORM pg_temp.cr138_patch('buy_personal_aircraft(text,text)', 'one', 'IF pilot_balance(uid)<t.purchase_price THEN',
    'IF EXISTS (SELECT 1 FROM fleet_aircraft WHERE private_owner=uid AND returned_at IS NULL) /*CR138:one*/ THEN RAISE EXCEPTION ''You already own a private aircraft. Sell it to the broker first.''; END IF; IF pilot_balance(uid)<t.purchase_price THEN');
  PERFORM pg_temp.cr138_patch('buy_personal_aircraft(text,text)', 'attach', 'RETURN aid;', 'PERFORM private_attach(uid); /*CR138:attach*/ RETURN aid;');
  PERFORM pg_temp.cr138_patch('buy_private_aircraft(text,text,boolean)', 'one',
    'IF EXISTS (SELECT 1 FROM fleet_aircraft a JOIN companies h ON h.id = a.company_id WHERE h.user_id = uid AND h.is_personal AND a.returned_at IS NULL) THEN',
    'IF EXISTS (SELECT 1 FROM fleet_aircraft a JOIN companies h ON h.id = a.company_id WHERE h.user_id = uid AND (h.is_personal OR a.private_owner = uid) /*CR138:one*/ AND a.returned_at IS NULL) THEN');
  -- sprzedaż: najpierw powrót do hangaru, dalej zwykła sprzedaż na konto prywatne (błąd cofa całość)
  PERFORM pg_temp.cr138_patch('sell_private_aircraft(uuid)', 'detach', 'SELECT id INTO h FROM companies WHERE user_id = uid AND is_personal FOR UPDATE;',
    'IF EXISTS (SELECT 1 FROM fleet_aircraft WHERE id = p_aircraft AND private_owner = uid AND returned_at IS NULL) THEN PERFORM private_detach(uid); END IF; /*CR138:detach*/ SELECT id INTO h FROM companies WHERE user_id = uid AND is_personal FOR UPDATE;');
  -- firma nie sprzeda go do własnej kasy
  PERFORM pg_temp.cr138_patch('sell_aircraft_to_broker(uuid)', 'private', 'IF f.ownership <> ''OWNED'' THEN RAISE EXCEPTION ''Only owned aircraft can be sold to the broker''; END IF;',
    'IF f.ownership <> ''OWNED'' THEN RAISE EXCEPTION ''Only owned aircraft can be sold to the broker''; END IF; IF f.private_owner IS NOT NULL /*CR138:private*/ THEN RAISE EXCEPTION ''This is your private aircraft. Sell it from your Profile.''; END IF;');
  -- piloci linii go nie widzą i nim nie polecą
  PERFORM pg_temp.cr138_patch('pilot_mode_for(uuid,uuid)', 'owner', 'WHERE a.id=p_aircraft AND a.returned_at IS NULL', 'WHERE a.id=p_aircraft AND a.private_owner IS NULL /*CR138:owner*/ AND a.returned_at IS NULL');
  -- wartość firmy (ranking i cena udziałów) bez prywatnego samolotu
  PERFORM pg_temp.cr138_patch('leaderboard_totals()', 'worth', 'WHERE f.returned_at IS NULL GROUP BY f.company_id', 'WHERE f.returned_at IS NULL AND f.private_owner IS NULL /*CR138:worth*/ GROUP BY f.company_id');
  -- restrukturyzacja / reset: samolot wraca do hangaru, zanim firma policzy majątek; przepada tam razem z kontem (zasady CR-99)
  PERFORM pg_temp.cr138_patch('private_forfeit(uuid,uuid,text)', 'detach', 'IF NOT owner_private_on() OR NOT owns_airline(p_user) THEN RETURN; END IF;',
    'PERFORM private_detach(p_user); /*CR138:detach*/ IF NOT owner_private_on() OR NOT owns_airline(p_user) THEN RETURN; END IF;');
  -- zamknięcie linii: samolot zostaje przy właścicielu; powrót do linii: znów lata w firmie
  PERFORM pg_temp.cr138_patch('airline_exit_blockers(uuid,uuid)', 'private', 'WHERE f.company_id = p_company AND f.returned_at IS NULL ORDER BY f.registration LOOP',
    'WHERE f.company_id = p_company AND f.private_owner IS NULL /*CR138:private*/ AND f.returned_at IS NULL ORDER BY f.registration LOOP');
  PERFORM pg_temp.cr138_patch('airline_exit_run(uuid)', 'detach', 'FOR r IN SELECT id FROM fleet_aircraft WHERE company_id = c.id AND returned_at IS NULL ORDER BY registration LOOP',
    'PERFORM private_detach(uid); /*CR138:detach*/ FOR r IN SELECT id FROM fleet_aircraft WHERE company_id = c.id AND returned_at IS NULL ORDER BY registration LOOP');
  PERFORM pg_temp.cr138_patch('convert_to_airline(text,text,text,boolean)', 'attach', 'RETURN res || jsonb_build_object(''company_id'', c.id);',
    'PERFORM private_attach(uid); /*CR138:attach*/ RETURN res || jsonb_build_object(''company_id'', c.id);');
END $patch$;

-- Rynek graczy: prywatny samolot właściciela linii tylko do brokera
CREATE OR REPLACE FUNCTION public.owner_private_listing_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM fleet_aircraft WHERE id = NEW.fleet_aircraft_id AND private_owner IS NOT NULL) /*CR138:market*/
     OR (NEW.seller_company_id IS NOT NULL AND owner_private_on()
         AND EXISTS (SELECT 1 FROM companies c WHERE c.id = NEW.seller_company_id AND c.is_personal AND owns_airline(c.user_id))) THEN
    RAISE EXCEPTION 'Airline owners sell their private aircraft to the broker'; END IF;
  RETURN NEW;
END $$;

-- Panel gracza: dodatkowe pole company_pays (true = samolot lata w linii)
CREATE OR REPLACE FUNCTION public.private_hangar() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); f fleet_aircraft; t aircraft_types; terms jsonb; airline uuid; res jsonb;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT id INTO airline FROM companies WHERE user_id = uid AND NOT is_personal AND business_type = 'AIRLINE';
  res := jsonb_build_object('enabled', owner_private_on(), 'owner', airline IS NOT NULL, 'wallet', pilot_balance(uid),
    'company_cash', CASE WHEN airline IS NOT NULL THEN company_cash(airline) END,
    'company_can_fund', airline IS NOT NULL AND private_first_purchase(uid), 'aircraft', NULL);
  SELECT a.* INTO f FROM fleet_aircraft a JOIN companies c ON c.id = a.company_id
   WHERE c.user_id = uid AND (c.is_personal OR a.private_owner = uid) /*CR138:hangar*/ AND a.returned_at IS NULL ORDER BY a.leased_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN res; END IF;
  SELECT * INTO t FROM aircraft_types WHERE id = f.aircraft_type_id;
  terms := cr48_ownership_terms_for(f);
  RETURN res || jsonb_build_object('aircraft', jsonb_build_object('id', f.id, 'registration', f.registration, 'model', t.manufacturer || ' ' || t.model, 'tier', t.tier,
    'location_icao', f.location_icao, 'airframe_hours', f.airframe_hours, 'status', f.status, 'company_pays', f.private_owner IS NOT NULL,
    'payout', terms -> 'buyback_payout', 'overdue_deduction', terms -> 'overdue_deduction', 'blocked', terms -> 'buyback_blocked'));
END $$;

REVOKE ALL ON FUNCTION public.private_attach(uuid), public.private_detach(uuid), public.owner_private_listing_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.private_attach(uuid), public.private_detach(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.private_hangar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.private_hangar() TO authenticated, service_role;

-- 3) Prywatne samoloty kupione wcześniej przez właścicieli linii (te w locie: uruchom plik ponownie po ich lądowaniu)
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT DISTINCT h.user_id FROM fleet_aircraft a JOIN companies h ON h.id = a.company_id
            WHERE h.is_personal AND a.returned_at IS NULL AND owns_airline(h.user_id) LOOP PERFORM private_attach(r.user_id); END LOOP;
END $$;
COMMIT;

-- Wynik (tylko odczyt): oczekiwane patched_functions=12, waiting=0 (waiting > 0: ktoś jest teraz w prywatnym locie, uruchom plik później jeszcze raz)
SELECT (SELECT value FROM public.economy_config WHERE key = 'owner_private_enabled') AS private_switch,
       (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%/*CR138:%') AS patched_functions,
       (SELECT count(*) FROM public.fleet_aircraft WHERE private_owner IS NOT NULL AND returned_at IS NULL) AS in_airlines,
       (SELECT count(*) FROM public.fleet_aircraft a JOIN public.companies h ON h.id = a.company_id
         WHERE h.is_personal AND a.returned_at IS NULL AND public.owner_private_on() AND public.owns_airline(h.user_id)) AS waiting;
