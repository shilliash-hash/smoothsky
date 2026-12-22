-- 0194 · CR-99 · Prywatny samolot właściciela linii. Ręcznie w Supabase, po 0192 i 0193. Można uruchomić ponownie. Startuje WYŁĄCZONE.
-- Zasady: jeden samolot T1–T3 naraz; lata tylko właściciel; zysk na konto prywatne (portfel); pierwszy zakup może dofinansować firma, kolejne tylko z konta;
-- sprzedaż tylko brokerowi; restrukturyzacja (i reset przez admina) zabiera samolot i całe konto. Pieniądze z konta nigdy nie wracają do firmy.
-- Nie zmienia: wycen, rozliczonych lotów, istniejących wpisów ledger.
BEGIN;
DO $$ BEGIN
  IF to_regprocedure('public.convert_to_airline(text,text,text,boolean)') IS NULL THEN RAISE EXCEPTION 'CR99: run 0192 first'; END IF;
  IF to_regprocedure('public.company_cash(uuid)') IS NULL THEN RAISE EXCEPTION 'CR99: run 0193 first'; END IF;
END $$;

INSERT INTO public.economy_config (key, value, description) VALUES
 ('owner_private_enabled', 'false', 'CR-99: airline owners may buy one private aircraft (Tier 1–3); restructuring forfeits it together with the private account.')
ON CONFLICT (key) DO NOTHING;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'owner_private_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT owner_private_config_bounds CHECK (key <> 'owner_private_enabled' OR jsonb_typeof(value) = 'boolean'); END IF;
END $$;
CREATE OR REPLACE FUNCTION public.owner_private_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT (value #>> '{}')::boolean FROM economy_config WHERE key = 'owner_private_enabled'), false) $$;
CREATE OR REPLACE FUNCTION public.owns_airline(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM companies WHERE user_id = p_user AND NOT is_personal AND business_type = 'AIRLINE') $$;

-- Nowy typ wpisu z ŻYWEGO constraintu (wzór 0191/0192)
DO $$
DECLARE d text; types text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conname = 'company_ledger_entry_type_check' AND conrelid = 'public.company_ledger'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'CR99: company_ledger_entry_type_check missing'; END IF;
  IF position('OWNER_PRIVATE_FUNDING' IN d) > 0 THEN RETURN; END IF;
  SELECT array_agg(DISTINCT t) INTO types FROM (
    SELECT m[1] AS t FROM regexp_matches(d, '''([A-Z0-9_]+)''', 'g') m
    UNION SELECT trim(x) FROM regexp_matches(d, '\{([A-Z0-9_,]+)\}', 'g') b, regexp_split_to_table(b[1], ',') x
    UNION SELECT 'OWNER_PRIVATE_FUNDING') s WHERE t <> '';
  IF coalesce(array_length(types, 1), 0) < 40 THEN RAISE EXCEPTION 'CR99: could not parse the live ledger constraint: %', d; END IF;
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))', types);
END $$;

-- 1) Rejestr przepadków (tylko dopisywanie) --------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.private_forfeits (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  company_id   uuid NOT NULL,
  reason       text NOT NULL CHECK (reason IN ('RESTRUCTURE','ADMIN_RESET')),
  wallet       numeric NOT NULL,
  registration text,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS private_forfeits_user ON public.private_forfeits (user_id, id DESC);
ALTER TABLE public.private_forfeits ENABLE ROW LEVEL SECURITY;              -- bez polityk: tylko przez RPC
REVOKE ALL ON public.private_forfeits FROM PUBLIC, anon, authenticated;

-- Pierwszy zakup = brak zakupu od ostatniego przepadku. Liczone z ledger portfela, bo sprzedany samolot zmienia właściciela.
CREATE OR REPLACE FUNCTION public.private_first_purchase(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NOT EXISTS (SELECT 1 FROM pilot_ledger l WHERE l.user_id = p_user AND l.entry_type = 'PERSONAL_AIRCRAFT_PURCHASE'
    AND l.created_at > coalesce((SELECT max(created_at) FROM private_forfeits WHERE user_id = p_user), '-infinity'::timestamptz)) $$;

-- Restrukturyzacja / reset: samolot i całe konto prywatne przepadają. Wołane tylko z tych dwóch funkcji, w ich transakcji.
CREATE OR REPLACE FUNCTION public.private_forfeit(p_user uuid, p_company uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE h uuid; bal numeric; reg text;
BEGIN
  IF NOT owner_private_on() OR NOT owns_airline(p_user) THEN RETURN; END IF;
  PERFORM 1 FROM profiles WHERE id = p_user FOR UPDATE;
  SELECT id INTO h FROM companies WHERE user_id = p_user AND is_personal FOR UPDATE;
  IF h IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM flights WHERE company_id = h AND status IN ('DISPATCHED','EN_ROUTE','DIVERTED')) THEN
      RAISE EXCEPTION 'Finish or cancel the active private flight first'; END IF;
    UPDATE used_aircraft_listings SET status = 'CANCELLED', closed_at = now() WHERE seller_company_id = h AND status = 'ACTIVE';
    WITH gone AS (UPDATE fleet_aircraft SET returned_at = now(), status = 'RETURNED', reserved_by = NULL, reserved_until = NULL
                   WHERE company_id = h AND returned_at IS NULL RETURNING registration)
    SELECT string_agg(registration, ', ') INTO reg FROM gone;
  END IF;
  bal := pilot_balance(p_user);
  IF bal <= 0 AND reg IS NULL THEN RETURN; END IF;
  IF bal > 0 THEN PERFORM pilot_post(p_user, 'PRIVATE_FORFEIT', -bal, 'Private account forfeited – company restructuring'); END IF;
  INSERT INTO private_forfeits(user_id, company_id, reason, wallet, registration) VALUES (p_user, p_company, p_reason, bal, reg);
END $$;

-- 2) Poprawki istniejących funkcji ------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr99_patch(fn text, marker text, anchor text, repl text, n int DEFAULT 1) RETURNS void
LANGUAGE plpgsql AS $p$
DECLARE src text; found int;
BEGIN
  IF to_regprocedure('public.' || fn) IS NULL THEN RAISE EXCEPTION 'CR99: missing function %', fn; END IF;
  -- część funkcji na PROD ma końce linii Windows (CRLF) i kotwice wieloliniowe by ich nie znalazły
  src := replace(pg_get_functiondef(('public.' || fn)::regprocedure), E'\r\n', E'\n');
  IF position('/*CR99:' || marker || '*/' IN src) > 0 THEN RETURN; END IF;
  found := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF found <> n THEN RAISE EXCEPTION 'CR99: % — anchor "%" found % times, expected %', fn, marker, found, n; END IF;
  IF position('/*CR99:' || marker || '*/' IN repl) = 0 THEN RAISE EXCEPTION 'CR99: patch % has no marker', marker; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;

DO $patch$
BEGIN
  PERFORM pg_temp.cr99_patch('buy_personal_aircraft(text,text)', 'role', 'IF p.career_role IS DISTINCT FROM ''PILOT_ONLY'' THEN',
    'IF p.career_role IS DISTINCT FROM ''PILOT_ONLY'' AND NOT (owner_private_on() AND owns_airline(uid)) /*CR99:role*/ THEN');
  PERFORM pg_temp.cr99_patch('buy_personal_aircraft(text,text)', 'hangar', 'IF cid IS NULL AND EXISTS (SELECT 1 FROM companies WHERE user_id=uid AND NOT is_personal AND business_type=''AIRLINE'')',
    'IF cid IS NULL AND NOT owner_private_on() /*CR99:hangar*/ AND EXISTS (SELECT 1 FROM companies WHERE user_id=uid AND NOT is_personal AND business_type=''AIRLINE'')');
  -- samolot czeka w bazie linii, a nie w dawnej bazie pilota
  PERFORM pg_temp.cr99_patch('buy_personal_aircraft(text,text)', 'home', 'code,coalesce(p.pilot_home_icao,''EPWA''),true)',
    'code,coalesce((SELECT b.home_base_icao FROM companies b WHERE b.user_id=uid AND NOT b.is_personal AND b.business_type=''AIRLINE''),p.pilot_home_icao,''EPWA''),true) /*CR99:home*/');
  -- broker skupuje także prywatne samoloty (te same zasady i potrącenia co dla linii)
  PERFORM pg_temp.cr99_patch('cr48_ownership_terms_for(fleet_aircraft)', 'broker', 'WHEN (SELECT is_personal FROM companies WHERE id = f.company_id) THEN',
    'WHEN NOT owner_private_on() /*CR99:broker*/ AND (SELECT is_personal FROM companies WHERE id = f.company_id) THEN');
  -- konto prywatne nie kupuje udziałów innych linii (byłaby to droga na przelanie pieniędzy innemu graczowi)
  PERFORM pg_temp.cr99_patch('buy_stake(uuid,numeric)', 'stake', 'PERFORM ensure_my_profile();',
    'PERFORM ensure_my_profile(); IF owner_private_on() AND owns_airline(uid) THEN RAISE EXCEPTION ''Airline owners can use the private account only for a private aircraft''; END IF; /*CR99:stake*/');
  PERFORM pg_temp.cr99_patch('restructure_company()', 'forfeit', '''Finish or cancel active flights first''; END IF;',
    '''Finish or cancel active flights first''; END IF; PERFORM private_forfeit(c.user_id,c.id,''RESTRUCTURE''); /*CR99:forfeit*/');
  PERFORM pg_temp.cr99_patch('admin_reset_company(uuid)', 'forfeit', 'PERFORM public.admin_cleanup_company(c.id);',
    'PERFORM public.private_forfeit(c.user_id,c.id,''ADMIN_RESET''); /*CR99:forfeit*/ PERFORM public.admin_cleanup_company(c.id);');
END $patch$;

-- Prywatny samolot właściciela linii: tylko do brokera
CREATE OR REPLACE FUNCTION public.owner_private_listing_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.seller_company_id IS NOT NULL AND owner_private_on()
     AND EXISTS (SELECT 1 FROM companies c WHERE c.id = NEW.seller_company_id AND c.is_personal AND owns_airline(c.user_id)) THEN
    RAISE EXCEPTION 'Airline owners sell their private aircraft to the broker'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a99_owner_private_listing ON public.used_aircraft_listings;
CREATE TRIGGER a99_owner_private_listing BEFORE INSERT ON public.used_aircraft_listings FOR EACH ROW EXECUTE FUNCTION public.owner_private_listing_guard();

-- 3) RPC gracza -------------------------------------------------------------------------------------------------------------------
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
   WHERE c.user_id = uid AND c.is_personal AND a.returned_at IS NULL ORDER BY a.leased_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN res; END IF;
  SELECT * INTO t FROM aircraft_types WHERE id = f.aircraft_type_id;
  terms := cr48_ownership_terms_for(f);
  RETURN res || jsonb_build_object('aircraft', jsonb_build_object('id', f.id, 'registration', f.registration, 'model', t.manufacturer || ' ' || t.model, 'tier', t.tier,
    'location_icao', f.location_icao, 'airframe_hours', f.airframe_hours, 'status', f.status,
    'payout', terms -> 'buyback_payout', 'overdue_deduction', terms -> 'overdue_deduction', 'blocked', terms -> 'buyback_blocked'));
END $$;

-- p_company_funds = świadoma zgoda, że firma dopłaca brakującą kwotę do PIERWSZEGO samolotu. Pieniądze nie wracają do firmy.
CREATE OR REPLACE FUNCTION public.buy_private_aircraft(p_type text, p_registration text DEFAULT NULL, p_company_funds boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); c companies; price numeric; gap numeric;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT owner_private_on() THEN RAISE EXCEPTION 'Private aircraft for airline owners are not open yet'; END IF;
  SELECT * INTO c FROM companies WHERE user_id = uid AND NOT is_personal AND business_type = 'AIRLINE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only airline owners use this purchase'; END IF;
  PERFORM ensure_my_profile();
  PERFORM 1 FROM profiles WHERE id = uid FOR UPDATE;
  IF EXISTS (SELECT 1 FROM fleet_aircraft a JOIN companies h ON h.id = a.company_id WHERE h.user_id = uid AND h.is_personal AND a.returned_at IS NULL) THEN
    RAISE EXCEPTION 'You already own a private aircraft. Sell it to the broker first.'; END IF;
  SELECT purchase_price INTO price FROM aircraft_types WHERE id = p_type AND active AND tier <= 3 AND purchase_price > 0;
  IF price IS NULL THEN RAISE EXCEPTION 'Choose an active Tier 1–3 aircraft'; END IF;
  gap := price - pilot_balance(uid);
  IF gap > 0 THEN
    IF NOT private_first_purchase(uid) THEN RAISE EXCEPTION 'Only the first private aircraft can be paid by the company. Your private account is short of % SC.', round(gap, 2); END IF;
    IF NOT coalesce(p_company_funds, false) THEN RAISE EXCEPTION 'Confirm that the company pays % SC', round(gap, 2); END IF;
    PERFORM sync_lease_payments();
    PERFORM assert_company_investment();
    IF company_cash(c.id) < gap THEN RAISE EXCEPTION 'Insufficient Smooth Coins'; END IF;
    PERFORM company_post(c.id, 'OWNER_PRIVATE_FUNDING', 'PILOT_WALLET', 'COMPANY_CASH', -gap, 'Owner''s first private aircraft', p_type, 'owner_private:' || gen_random_uuid());
    PERFORM pilot_post(uid, 'OWNER_PRIVATE_FUNDING', gap, 'Company funding – first private aircraft');
  END IF;
  UPDATE companies SET home_base_icao = c.home_base_icao WHERE user_id = uid AND is_personal AND home_base_icao <> c.home_base_icao;
  RETURN buy_personal_aircraft(p_type, p_registration);
END $$;

-- Sprzedaż prywatnego samolotu brokerowi: właściciele linii, freelancerzy i piloci. Pieniądze trafiają na konto prywatne.
CREATE OR REPLACE FUNCTION public.sell_private_aircraft(p_aircraft uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); h uuid; f fleet_aircraft; terms jsonb; payout numeric; bal numeric;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF NOT owner_private_on() THEN RAISE EXCEPTION 'The broker does not buy private aircraft yet'; END IF;
  SELECT id INTO h FROM companies WHERE user_id = uid AND is_personal FOR UPDATE;
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft AND company_id = h AND ownership = 'OWNED' AND returned_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  terms := cr48_ownership_terms_for(f);
  IF terms ->> 'buyback_blocked' IS NOT NULL THEN RAISE EXCEPTION '%', terms ->> 'buyback_blocked'; END IF;
  payout := (terms ->> 'buyback_payout')::numeric;
  IF coalesce(payout, 0) <= 0 THEN RAISE EXCEPTION 'No buyback offer for this aircraft'; END IF;
  UPDATE fleet_aircraft SET status = 'RETURNED', returned_at = now(), reserved_by = NULL, reserved_until = NULL WHERE id = f.id;
  PERFORM company_post(h, 'USED_AIRCRAFT_SALE', 'COMPANY_CASH', 'AIRCRAFT_ASSET', payout, 'Broker buyback – ' || f.registration, f.registration, 'broker_buyback:' || f.id);
  PERFORM company_post(h, 'PERSONAL_PAYOUT', 'PILOT_WALLET', 'COMPANY_CASH', -payout, 'Sale proceeds to pilot wallet – ' || f.registration, f.registration, 'broker_buyback_payout:' || f.id);
  bal := pilot_post(uid, 'USED_AIRCRAFT_SALE', payout, 'Broker buyback – ' || f.registration);
  RETURN jsonb_build_object('payout', payout, 'wallet', bal);
END $$;

-- 4) Uprawnienia ------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.private_hangar(), public.buy_private_aircraft(text,text,boolean), public.sell_private_aircraft(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.private_hangar(), public.buy_private_aircraft(text,text,boolean), public.sell_private_aircraft(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.owner_private_on(), public.owns_airline(uuid), public.private_first_purchase(uuid), public.private_forfeit(uuid,uuid,text), public.owner_private_listing_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.owner_private_on(), public.owns_airline(uuid), public.private_first_purchase(uuid), public.private_forfeit(uuid,uuid,text) TO service_role;
COMMIT;

-- Wynik (tylko odczyt): oczekiwane switch=false, patched_functions=5, forfeits=0
SELECT (SELECT value FROM public.economy_config WHERE key = 'owner_private_enabled') AS switch,
       (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%/*CR99:%') AS patched_functions,
       (SELECT count(*) FROM public.private_forfeits) AS forfeits;
