-- 0127 · CR-48 Aircraft Ownership Privileges & ROI Rebalance
-- Ręczna, powtarzalna migracja (DEV → PROD). Jedna transakcja: jeśli którakolwiek kotwica nie pasuje, nic się nie zmienia.
-- Zakres (decyzje Maćka z 10.12.2026):
--   * Katalog A′: cena/czynsz znormalizowane (T2–T4: tylko cena ↓, T5–T7: cena ↓ i czynsz ↑). Trwające kontrakty zachowują
--     zamrożone fleet_aircraft.weekly_rate i lease_deposit; odnowienie maks. +25% względem poprzedniej stawki bazowej.
--   * Amortyzacja 2%/100 h → 0,5%/100 h, podłoga 30% → 40%.
--   * Wartość księgowa (ranking) liczona od ceny nabycia fa.purchase_price; skup brokera od min(wartość rynkowa, księgowa).
--   * P1 ubezpieczenie kadłuba LEASED (4% przychodu, zamrożone w wycenie, wpis LEASE_INSURANCE przy rozliczeniu).
--   * P2 rabat Maintenance Bay 35% OWNED / 15% LEASED + premia skupu za aktualny C/D-check.
--   * P3 skup brokera (90% + 3/2 pp, max 95%, karencja 14 dni), retrofit Winglets/Avionics (−4% ceny paliwa,
--     koszt ≈ 250 h oszczędności), nickname ≤ 24 znaki.
--   * E2 widełki rynku używanych 0,90–1,10; E3 licencja tieru przy zakupie nowym i używanym; zakup nowego blokowany przy zaległościach; reroll ofert na rynku używanych.
--   * Poprawka: typy ledgera MAINTENANCE i RENTAL_DAMAGE (używane przez 0090) dopisane do CHECK.
-- Nie zmienia: zamrożonych wycen/rozliczonych lotów, trwających kontraktów, przychodów long-haul, ACARS, progów paliwa ACARS.
BEGIN;

-- 1) Konfiguracja (edytowalna w adminie; istniejące wartości nie są nadpisywane) ---------------------------------------
INSERT INTO public.economy_config(key, value, description) VALUES
 ('lease_hull_insurance_pct',            '0.04', 'CR-48: lessor hull insurance on LEASED aircraft, share of flight revenue (frozen in quote)'),
 ('maintenance_fbo_bay_discount_owned',  '0.35', 'CR-48: Maintenance Bay discount for OWNED aircraft'),
 ('maintenance_fbo_bay_discount_leased', '0.15', 'CR-48: Maintenance Bay discount for LEASED aircraft (lessor-approved MRO)'),
 ('owned_broker_buyback_pct',            '0.90', 'CR-48: broker buyback as share of aircraft value'),
 ('owned_broker_buyback_c_check_bonus',  '0.03', 'CR-48: broker buyback bonus when the C-check is current'),
 ('owned_broker_buyback_d_check_bonus',  '0.02', 'CR-48: broker buyback bonus when the D-check is current'),
 ('owned_broker_buyback_max_pct',        '0.95', 'CR-48: broker buyback ceiling'),
 ('owned_broker_buyback_cooldown_days',  '14',   'CR-48: days after acquisition before broker buyback opens'),
 ('owned_retrofit_fuel_discount',        '0.04', 'CR-48: Winglets/Avionics retrofit fuel price discount (OWNED)'),
 ('owned_retrofit_payback_hours',        '250',  'CR-48: retrofit price = this many block hours of fuel savings'),
 ('lease_renewal_max_increase_pct',      '0.25', 'CR-48: maximum base-rate increase per lease renewal'),
 ('used_market_min_pct',                 '0.90', 'CR-48: minimum used listing price vs market value'),
 ('used_market_max_pct',                 '1.10', 'CR-48: maximum used listing price vs market value')
ON CONFLICT (key) DO NOTHING;

-- 2) Amortyzacja (tylko jeśli nadal stare wartości) --------------------------------------------------------------------
UPDATE public.operating_rules SET depreciation_pct_per_100h = 0.5 WHERE singleton AND depreciation_pct_per_100h = 2.0;
UPDATE public.operating_rules SET depreciation_floor_pct = 40 WHERE singleton AND depreciation_floor_pct = 30;

-- 3) Katalog A′ (aktualizuje tylko wiersze z niezmienioną dotąd ceną i czynszem; ręczne zmiany admina są pomijane) ------
UPDATE public.aircraft_types t
   SET purchase_price = v.price_new, weekly_rate = v.weekly_new, security_deposit = v.deposit_new
  FROM (VALUES
  ('AEST', 145000, 250, 88000, 250, 500),
  ('B58G', 145000, 250, 88000, 250, 500),
  ('BE58', 140000, 250, 88000, 250, 500),
  ('BN2P', 280000, 550, 192000, 550, 1100),
  ('BN2PF', 308000, 605, 212000, 605, 1210),
  ('C310', 140000, 250, 88000, 250, 500),
  ('C414', 210000, 400, 140000, 400, 800),
  ('KODI', 310000, 700, 245000, 700, 1400),
  ('B350', 400000, 950, 332000, 950, 1900),
  ('SF50', 320000, 400, 140000, 400, 800),
  ('TBM8', 290000, 500, 175000, 500, 1000),
  ('TBM9', 310000, 600, 210000, 600, 1200),
  ('C680', 1900000, 3600, 1260000, 3600, 7200),
  ('C700', 1400000, 2500, 875000, 2500, 5000),
  ('C750', 1650000, 3000, 1050000, 3000, 6000),
  ('CL60', 2100000, 4200, 1470000, 4200, 8400),
  ('E19L', 3100000, 6800, 2380000, 6800, 13600),
  ('E55P', 1400000, 2500, 875000, 2500, 5000),
  ('FA50', 1500000, 2700, 945000, 2700, 5400),
  ('FA8X', 2350000, 4900, 1715000, 4900, 9800),
  ('GL6T', 2500000, 5500, 1925000, 5500, 11000),
  ('HDJT', 1100000, 1800, 630000, 1800, 3600),
  ('LJ35', 1250000, 2200, 770000, 2200, 4400),
  ('AT76', 5500000, 5600, 2800000, 10900, 21800),
  ('AT76F', 6050000, 6160, 3100000, 12000, 24000),
  ('B462', 11000000, 4900, 3700000, 14400, 28800),
  ('CRJ7', 7400000, 4500, 2900000, 11300, 22600),
  ('CRJ9', 11500000, 7800, 4800000, 18600, 37200),
  ('CRJX', 15500000, 9200, 6100000, 23400, 46800),
  ('DH8D', 7200000, 5700, 3300000, 12600, 25200),
  ('E190', 14500000, 7900, 5500000, 21000, 42000),
  ('F100', 10500000, 5700, 3900000, 15200, 30400),
  ('F28', 8000000, 3900, 2800000, 11000, 22000),
  ('F70', 7500000, 4100, 2800000, 10900, 21800),
  ('RJ85', 12000000, 6500, 4500000, 17300, 34600),
  ('A21N', 47500000, 57000, 26800000, 101100, 202200),
  ('A319', 26000000, 23500, 12700000, 48000, 96000),
  ('A320', 31500000, 32000, 16300000, 61700, 123400),
  ('A320NEO', 35000000, 37500, 18600000, 70400, 140800),
  ('A321', 43000000, 48000, 23400000, 88300, 176600),
  ('B38M', 37000000, 43000, 20500000, 77500, 155000),
  ('B733', 26500000, 22500, 12600000, 47400, 94800),
  ('B734', 32000000, 32000, 16500000, 62200, 124400),
  ('B735', 23500000, 19000, 10900000, 41000, 82000),
  ('B736', 21500000, 15500, 9400000, 35500, 71000),
  ('B737', 24500000, 20000, 11400000, 43000, 86000),
  ('B738', 31500000, 32000, 16300000, 61700, 123400),
  ('B738F', 34650000, 35200, 18000000, 67800, 135600),
  ('B752F', 47300000, 52800, 25700000, 97100, 194200),
  ('BCS1', 26000000, 27500, 13800000, 51900, 103800),
  ('BCS3', 31000000, 35500, 17100000, 64400, 128800),
  ('MD82', 28500000, 25000, 13700000, 51900, 103800),
  ('A310', 126000000, 121500, 67800000, 225900, 451800),
  ('A332', 142000000, 137000, 76400000, 254700, 509400),
  ('A333', 159000000, 164500, 88600000, 295300, 590600),
  ('A339', 178000000, 233000, 111500000, 371800, 743600),
  ('A343', 169000000, 155500, 88800000, 296000, 592000),
  ('A346', 184000000, 145000, 89500000, 298200, 596400),
  ('A359', 190000000, 255000, 120600000, 401900, 803800),
  ('A35K', 216000000, 295000, 138300000, 460900, 921800),
  ('A388', 305000000, 334000, 174800000, 582700, 1165400),
  ('B748', 268000000, 312500, 158500000, 528400, 1056800),
  ('B762', 124000000, 108000, 63400000, 211300, 422600),
  ('B763F', 136400000, 118800, 69700000, 232400, 464800),
  ('B772', 175000000, 180000, 97200000, 324000, 648000),
  ('B77LF', 214500000, 303050, 139600000, 465500, 931000),
  ('B77W', 195000000, 275500, 127000000, 423200, 846400),
  ('B789', 168000000, 220500, 105400000, 351400, 702800),
  ('MD11', 185000000, 174500, 98400000, 328000, 656000),
  ('MD11F', 203500000, 191950, 108300000, 360800, 721600)
  ) AS v(id, price_old, weekly_old, price_new, weekly_new, deposit_new)
 WHERE t.id = v.id AND t.purchase_price = v.price_old AND t.weekly_rate = v.weekly_old;

-- 4) Kolumny floty (wąskie, bez JSONB) --------------------------------------------------------------------------------
ALTER TABLE public.fleet_aircraft
  ADD COLUMN IF NOT EXISTS acquired_at timestamptz,
  ADD COLUMN IF NOT EXISTS acquired_hours numeric,
  ADD COLUMN IF NOT EXISTS retrofit_at timestamptz,
  ADD COLUMN IF NOT EXISTS nickname text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fleet_aircraft_nickname_chk') THEN
    ALTER TABLE public.fleet_aircraft ADD CONSTRAINT fleet_aircraft_nickname_chk
      CHECK (nickname IS NULL OR nickname ~ '^[A-Za-z0-9][A-Za-z0-9 .''-]{0,23}$');
  END IF;
END $$;
-- Obecni właściciele: bez straty wartości w dniu migracji (punkt odniesienia = obecny nalot).
UPDATE public.fleet_aircraft SET acquired_at = coalesce(leased_at, now()), acquired_hours = airframe_hours
 WHERE ownership = 'OWNED' AND acquired_hours IS NULL;

-- Każda zmiana właściciela (zakup, używany, wykup leasingu) ustawia punkt odniesienia; zmiana firmy czyści nazwę.
CREATE OR REPLACE FUNCTION public.cr48_track_acquisition() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.ownership = 'OWNED' AND (TG_OP = 'INSERT' OR OLD.ownership IS DISTINCT FROM 'OWNED' OR OLD.company_id IS DISTINCT FROM NEW.company_id) THEN
    NEW.acquired_at := now();
    NEW.acquired_hours := coalesce(NEW.airframe_hours, 0);
    IF TG_OP = 'UPDATE' AND OLD.company_id IS DISTINCT FROM NEW.company_id THEN NEW.nickname := NULL; END IF;
  END IF;
  IF NEW.ownership <> 'OWNED' THEN NEW.nickname := NULL; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS cr48_track_acquisition ON public.fleet_aircraft;
CREATE TRIGGER cr48_track_acquisition BEFORE INSERT OR UPDATE OF ownership, company_id ON public.fleet_aircraft
FOR EACH ROW EXECUTE FUNCTION public.cr48_track_acquisition();

-- 5) Typy ledgera (dopisuje do istniejącej listy, niezależnie od jej zapisu) ------------------------------------------
DO $$
DECLARE d text; vals text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conname = 'company_ledger_entry_type_check';
  IF d IS NULL THEN RAISE EXCEPTION 'CR48: company_ledger_entry_type_check not found'; END IF;
  SELECT array_agg(DISTINCT m[1]) INTO vals
    FROM regexp_matches(substr(d, position('ANY' IN d) + 3), '([A-Z][A-Z0-9_]+)', 'g') m WHERE m[1] <> 'ARRAY';
  vals := ARRAY(SELECT DISTINCT x FROM unnest(vals || ARRAY['LEASE_INSURANCE','AIRCRAFT_RETROFIT','MAINTENANCE','RENTAL_DAMAGE']) x ORDER BY 1);
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))',
                 '{' || array_to_string(vals, ',') || '}');
END $$;

-- 6) Wartości: księgowa (od ceny nabycia) i rynkowa (od katalogu) ------------------------------------------------------
CREATE OR REPLACE FUNCTION public.depreciation_factor(p_hours numeric) RETURNS numeric
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT greatest(r.depreciation_floor_pct / 100, 1 - greatest(coalesce(p_hours, 0), 0) / 100 * (r.depreciation_pct_per_100h / 100))
    FROM operating_rules r WHERE r.singleton $$;

CREATE OR REPLACE FUNCTION public.aircraft_book_value(p_basis numeric, p_catalog numeric, p_hours numeric, p_acq_hours numeric) RETURNS numeric
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT CASE WHEN p_acq_hours IS NULL OR coalesce(p_basis, 0) <= 0
              THEN public.depreciated_value(p_catalog, p_hours)
              ELSE round(p_basis * public.depreciation_factor(p_hours) / nullif(public.depreciation_factor(p_acq_hours), 0), 2) END $$;

CREATE OR REPLACE FUNCTION public.aircraft_retrofit_cost(p_type text) RETURNS numeric
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT greatest(500, round(t.fuel_burn_gph
         * public.economy_number_or(CASE WHEN t.fuel_type = '100LL' THEN 'fuel_price_100ll' ELSE 'fuel_price_jeta' END, 6)
         * public.economy_number_or('owned_retrofit_fuel_discount', 0.04)
         * public.economy_number_or('owned_retrofit_payback_hours', 250), -1))
    FROM public.aircraft_types t WHERE t.id = p_type $$;
REVOKE ALL ON FUNCTION public.depreciation_factor(numeric) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.aircraft_book_value(numeric, numeric, numeric, numeric) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.aircraft_retrofit_cost(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.depreciation_factor(numeric) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.aircraft_book_value(numeric, numeric, numeric, numeric) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.aircraft_retrofit_cost(text) TO authenticated, service_role;

-- Warunki własności jednego samolotu. Bez weryfikacji właściciela: wołane wyłącznie z funkcji, które ją wykonują.
CREATE OR REPLACE FUNCTION public.cr48_ownership_terms_for(f public.fleet_aircraft) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t aircraft_types%ROWTYPE; market numeric; book numeric; factor numeric; c_ok boolean; d_ok boolean;
        eligible timestamptz; blocked text;
BEGIN
  SELECT * INTO t FROM aircraft_types WHERE id = f.aircraft_type_id;
  IF f.ownership <> 'OWNED' THEN
    RETURN jsonb_build_object('ownership', f.ownership,
      'lease_hull_insurance_pct', CASE WHEN f.ownership = 'LEASED' THEN economy_number_or('lease_hull_insurance_pct', 0.04) ELSE 0 END,
      'bay_discount', CASE WHEN f.ownership = 'LEASED' THEN economy_number_or('maintenance_fbo_bay_discount_leased', 0.15) ELSE 0 END);
  END IF;
  market := depreciated_value(t.purchase_price, f.airframe_hours);
  book := aircraft_book_value(f.purchase_price, t.purchase_price, f.airframe_hours, f.acquired_hours);
  c_ok := f.hours_since_c_check < economy_number_or('maintenance_c_check_interval_hours', 600);
  d_ok := f.hours_since_d_check < economy_number_or('maintenance_d_check_interval_hours', 2400);
  factor := least(economy_number_or('owned_broker_buyback_max_pct', 0.95),
                  economy_number_or('owned_broker_buyback_pct', 0.90)
                  + CASE WHEN c_ok THEN economy_number_or('owned_broker_buyback_c_check_bonus', 0.03) ELSE 0 END
                  + CASE WHEN d_ok THEN economy_number_or('owned_broker_buyback_d_check_bonus', 0.02) ELSE 0 END);
  eligible := coalesce(f.acquired_at, f.leased_at, now())
              + make_interval(days => economy_number_or('owned_broker_buyback_cooldown_days', 14)::int);
  blocked := CASE
    WHEN f.returned_at IS NOT NULL THEN 'Aircraft is no longer in the fleet'
    WHEN (SELECT is_personal FROM companies WHERE id = f.company_id) THEN 'Personal aircraft are sold on the Used Market'
    WHEN now() < eligible THEN 'Broker buyback opens ' || to_char(eligible AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC'
    WHEN f.status <> 'AVAILABLE' THEN 'Aircraft must be available (not flying, diverted or listed for sale)'
    WHEN f.maintenance_status IN ('AOG', 'MAJOR_DEFECT') THEN 'Repair the aircraft before selling it'
    WHEN f.reserved_until IS NOT NULL AND f.reserved_until > now() THEN 'Aircraft is reserved by a pilot'
    WHEN EXISTS (SELECT 1 FROM flights WHERE aircraft_id = f.id AND status IN ('DISPATCHED', 'EN_ROUTE', 'DIVERTED')) THEN 'Complete or cancel the active flight first'
  END;
  RETURN jsonb_build_object('ownership', 'OWNED',
    'market_value', market, 'book_value', book, 'acquired_at', f.acquired_at,
    'buyback_factor', factor, 'c_check_current', c_ok, 'd_check_current', d_ok,
    'buyback_payout', round(least(market, book) * factor, 2), 'buyback_eligible_at', eligible, 'buyback_blocked', blocked,
    'retrofit_at', f.retrofit_at, 'retrofit_cost', aircraft_retrofit_cost(t.id),
    'retrofit_fuel_discount', economy_number_or('owned_retrofit_fuel_discount', 0.04),
    'bay_discount', economy_number_or('maintenance_fbo_bay_discount_owned', economy_number_or('maintenance_fbo_bay_discount', 0.35)),
    'nickname', f.nickname);
END $$;
REVOKE ALL ON FUNCTION public.cr48_ownership_terms_for(public.fleet_aircraft) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cr48_ownership_terms_for(public.fleet_aircraft) TO service_role;

-- 7) Wycena: ubezpieczenie LEASED i rabat paliwowy retrofitu, zamrażane w estimate --------------------------------------
CREATE OR REPLACE FUNCTION public.cr48_ownership_terms(p_aircraft uuid, q jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE own text; retro timestamptz; ins numeric := 0; disc numeric := 0; saving numeric := 0;
BEGIN
  IF q IS NULL THEN RETURN q; END IF;
  SELECT ownership, retrofit_at INTO own, retro FROM fleet_aircraft WHERE id = p_aircraft;
  IF own = 'LEASED' THEN
    ins := round(greatest(coalesce((q->>'revenue')::numeric, 0), 0) * economy_number_or('lease_hull_insurance_pct', 0.04), 2);
  ELSIF own = 'OWNED' AND retro IS NOT NULL THEN
    disc := economy_number_or('owned_retrofit_fuel_discount', 0.04);
    saving := round(coalesce((q->>'fuel_cost')::numeric, 0) * disc, 2);
  END IF;
  RETURN q || jsonb_build_object('ownership', own, 'lease_insurance', ins, 'retrofit_fuel_discount', disc, 'retrofit_fuel_saving', saving)
           || CASE WHEN q ? 'fuel_cost' THEN jsonb_build_object('fuel_cost', (q->>'fuel_cost')::numeric - saving) ELSE '{}'::jsonb END
           || CASE WHEN q ? 'net' THEN jsonb_build_object('net', (q->>'net')::numeric - ins + saving) ELSE '{}'::jsonb END;
END $$;
REVOKE ALL ON FUNCTION public.cr48_ownership_terms(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cr48_ownership_terms(uuid, jsonb) TO service_role;

-- 8) Łatki kotwicowe (brak kotwicy = wycofanie całej migracji; ponowne uruchomienie = no-op dzięki znacznikom /*CR48:…*/)
CREATE OR REPLACE FUNCTION pg_temp.cr48_patch(p_fn text, p_marker text, p_old text, p_new text, p_all boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*CR48:' || p_marker || '*/' IN d) > 0 THEN RETURN; END IF;
  IF position(p_old IN d) = 0 THEN RAISE EXCEPTION 'CR48: anchor % not found in %', p_marker, p_fn; END IF;
  IF NOT p_all AND position(p_old IN substr(d, position(p_old IN d) + length(p_old))) > 0 THEN
    RAISE EXCEPTION 'CR48: anchor % is not unique in %', p_marker, p_fn; END IF;
  EXECUTE replace(d, p_old, p_new || '/*CR48:' || p_marker || '*/');
END $$;

-- 8a) Wycena i dispatch
SELECT pg_temp.cr48_patch('public.flight_quote_full(uuid,text,integer,boolean,uuid)', 'quote',
  'RETURN flight_quote_cargo(p_aircraft, p_destination);',
  'RETURN public.cr48_ownership_terms(p_aircraft, flight_quote_cargo(p_aircraft, p_destination));');
SELECT pg_temp.cr48_patch('public.dispatch_flight(uuid,text)', 'dispatch',
  'q:=flight_quote_cargo(p_aircraft,p_destination);',
  'q:=public.cr48_ownership_terms(p_aircraft,flight_quote_cargo(p_aircraft,p_destination));');
-- 8b) Cena paliwa: retrofit działa tam, gdzie rabat paliwowy FBO (plan zbiornika, uplift przy dispatchu, rozliczenie)
SELECT pg_temp.cr48_patch('public.flight_tank_plan(jsonb,numeric,boolean)', 'tank',
  'price:=(q->>''fuel_price_per_gal'')::numeric*(1-coalesce((q->''fob_discounts''->>''fuel'')::numeric,0));',
  'price:=(q->>''fuel_price_per_gal'')::numeric*(1-coalesce((q->''fob_discounts''->>''fuel'')::numeric,0))*(1-coalesce((q->>''retrofit_fuel_discount'')::numeric,0));');
SELECT pg_temp.cr48_patch('public.flight_fuel_billing(jsonb,text,jsonb)', 'billing',
  'price:=(q->>''fuel_price_per_gal'')::numeric*(1-coalesce((q->''fob_discounts''->>''fuel'')::numeric,0));',
  'price:=(q->>''fuel_price_per_gal'')::numeric*(1-coalesce((q->''fob_discounts''->>''fuel'')::numeric,0))*(1-coalesce((q->>''retrofit_fuel_discount'')::numeric,0));');
SELECT pg_temp.cr48_patch('public.reserve_dispatch_fuel()', 'uplift',
  'price:=(NEW.estimate->>''fuel_price_per_gal'')::numeric*(1-coalesce((NEW.estimate->''fob_discounts''->>''fuel'')::numeric,0));',
  'price:=(NEW.estimate->>''fuel_price_per_gal'')::numeric*(1-coalesce((NEW.estimate->''fob_discounts''->>''fuel'')::numeric,0))*(1-coalesce((NEW.estimate->>''retrofit_fuel_discount'')::numeric,0));');
-- 8c) Rozliczenie: wpis LEASE_INSURANCE z zamrożonej kwoty (loty sprzed migracji nie mają klucza → 0 → pominięte)
SELECT pg_temp.cr48_patch('public.settle_flight(uuid,jsonb)', 'insurance',
  '(''MAINTENANCE_RESERVE'',''MAINTENANCE_EXPENSE'',''COMPANY_CASH'',-(q->>''maintenance'')::numeric)',
  '(''MAINTENANCE_RESERVE'',''MAINTENANCE_EXPENSE'',''COMPANY_CASH'',-(q->>''maintenance'')::numeric),(''LEASE_INSURANCE'',''INSURANCE_EXPENSE'',''COMPANY_CASH'',-coalesce((q->>''lease_insurance'')::numeric,0))');
-- 8d) E3: licencja tieru przy zakupie nowym i używanym (firma; ścieżka pilota ma własny warunek ratingu)
SELECT pg_temp.cr48_patch('public.purchase_aircraft(text,text)', 'licence',
  'IF NOT FOUND OR t.purchase_price<=0 THEN RAISE EXCEPTION ''Aircraft unavailable for purchase''; END IF;',
  'IF NOT FOUND OR t.purchase_price<=0 THEN RAISE EXCEPTION ''Aircraft unavailable for purchase''; END IF; PERFORM public.assert_aircraft_tier_license(t.tier);');
SELECT pg_temp.cr48_patch('public.buy_used_aircraft(uuid)', 'licence',
  'IF company_balance(buyer.id) < l.asking_price THEN RAISE EXCEPTION ''Insufficient Smooth Coins''; END IF;',
  'PERFORM public.assert_aircraft_tier_license(t.tier); IF company_balance(buyer.id) < l.asking_price THEN RAISE EXCEPTION ''Insufficient Smooth Coins''; END IF;');
-- 8d′) Zakup nowego samolotu wstrzymany przy zaległościach (jak leasing i zakup używanego); na PROD tego brakowało
SELECT pg_temp.cr48_patch('public.purchase_aircraft(text,text)', 'investment',
  'PERFORM public.assert_aircraft_tier_license(t.tier);/*CR48:licence*/',
  'PERFORM public.assert_aircraft_tier_license(t.tier);/*CR48:licence*/ PERFORM public.assert_company_investment();');
-- 8e) E2: widełki ogłoszeń z economy_config (domyślnie 0,90–1,10 wartości rynkowej)
SELECT pg_temp.cr48_patch('public.list_used_aircraft(uuid,numeric)', 'band_min', 'round(v*0.75,2)',
  'round(v*public.economy_number_or(''used_market_min_pct'',0.90),2)', true);
SELECT pg_temp.cr48_patch('public.list_used_aircraft(uuid,numeric)', 'band_max', 'round(v*1.25,2)',
  'round(v*public.economy_number_or(''used_market_max_pct'',1.10),2)', true);
-- 8f) Odnowienie leasingu: stawka bazowa maks. +25% względem poprzedniego kontraktu
-- Uwaga: kotwica jest składana przez replace(I~NTO → INTO). Parser Supabase SQL Editora traktuje tę frazę nawet w literale
-- jak tworzenie tabeli i potem odpytuje nieistniejącą relację (błąd 42P01, jak „open_count” w CR-47).
SELECT pg_temp.cr48_patch('public.manage_lease(uuid,text,integer)', 'renewal_cap',
  replace('SELECT weekly_rate I~NTO base FROM aircraft_types WHERE id = f.aircraft_type_id;', 'I~NTO', 'INTO'),
  replace('SELECT weekly_rate I~NTO base FROM aircraft_types WHERE id = f.aircraft_type_id; base := least(base, round(coalesce(k.base_weekly_rate, base) * (1 + public.economy_number_or(''lease_renewal_max_increase_pct'', 0.25)), 2));', 'I~NTO', 'INTO'));
-- 8g) P2: rabat Maintenance Bay zależny od własności
SELECT pg_temp.cr48_patch('public.maintenance_quote(uuid,text)', 'bay',
  'mx_cfg(''maintenance_fbo_bay_discount'',0.35)',
  'CASE WHEN a.ownership=''OWNED'' THEN mx_cfg(''maintenance_fbo_bay_discount_owned'',mx_cfg(''maintenance_fbo_bay_discount'',0.35)) ELSE mx_cfg(''maintenance_fbo_bay_discount_leased'',0.15) END');
-- 8h) Ranking: wartość netto od ceny nabycia
SELECT pg_temp.cr48_patch('public.leaderboard_totals()', 'book',
  'public.depreciated_value(t.purchase_price,f.airframe_hours)',
  'public.aircraft_book_value(f.purchase_price,t.purchase_price,f.airframe_hours,f.acquired_hours)');
-- 8i) Szczegóły samolotu: warunki własności w istniejącym RPC (zero nowych zapytań z frontu)
SELECT pg_temp.cr48_patch('public.aircraft_finance(uuid)', 'terms',
  '''flights'',(SELECT count(*) FROM flights WHERE aircraft_id=f.id AND status=''COMPLETED'')',
  '''ownership_terms'',public.cr48_ownership_terms_for(f),''insurance'',coalesce(sum(amount) FILTER(WHERE entry_type=''LEASE_INSURANCE''),0),''flights'',(SELECT count(*) FROM flights WHERE aircraft_id=f.id AND status=''COMPLETED'')');

-- 9) Nowe RPC (SECURITY DEFINER, właściciel przez auth.uid(), FOR UPDATE, idempotentne wpisy ledgera) ------------------
CREATE OR REPLACE FUNCTION public.sell_aircraft_to_broker(p_aircraft uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; f fleet_aircraft%ROWTYPE; terms jsonb; payout numeric; bal numeric;
BEGIN
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft AND company_id = c.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  IF f.ownership <> 'OWNED' THEN RAISE EXCEPTION 'Only owned aircraft can be sold to the broker'; END IF;
  terms := cr48_ownership_terms_for(f);
  IF terms->>'buyback_blocked' IS NOT NULL THEN RAISE EXCEPTION '%', terms->>'buyback_blocked'; END IF;
  payout := (terms->>'buyback_payout')::numeric;
  IF payout IS NULL OR payout <= 0 THEN RAISE EXCEPTION 'No buyback offer for this aircraft'; END IF;
  UPDATE fleet_aircraft SET status = 'RETURNED', returned_at = now(), reserved_by = NULL, reserved_until = NULL WHERE id = f.id;
  bal := company_post(c.id, 'USED_AIRCRAFT_SALE', 'COMPANY_CASH', 'AIRCRAFT_ASSET', payout,
    'Broker buyback – ' || f.registration || ' (' || round((terms->>'buyback_factor')::numeric * 100, 1) || '% of value)',
    f.registration, 'broker_buyback:' || f.id);
  RETURN terms || jsonb_build_object('sold_at', now(), 'balance_after', bal);
END $$;
REVOKE ALL ON FUNCTION public.sell_aircraft_to_broker(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sell_aircraft_to_broker(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.retrofit_aircraft(p_aircraft uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; f fleet_aircraft%ROWTYPE; cost numeric;
BEGIN
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  PERFORM process_due_obligations();
  PERFORM assert_company_investment();
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft AND company_id = c.id AND returned_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  IF f.ownership <> 'OWNED' THEN RAISE EXCEPTION 'Retrofits are available for owned aircraft only'; END IF;
  IF f.retrofit_at IS NOT NULL THEN RAISE EXCEPTION 'This airframe is already retrofitted'; END IF;
  IF f.status <> 'AVAILABLE' OR EXISTS (SELECT 1 FROM flights WHERE aircraft_id = f.id AND status IN ('DISPATCHED', 'EN_ROUTE', 'DIVERTED')) THEN
    RAISE EXCEPTION 'Aircraft must be available (no active flight)'; END IF;
  cost := aircraft_retrofit_cost(f.aircraft_type_id);
  IF company_balance(c.id) < cost THEN RAISE EXCEPTION 'Insufficient Smooth Coins'; END IF;
  PERFORM company_post(c.id, 'AIRCRAFT_RETROFIT', 'AIRCRAFT_UPGRADE', 'COMPANY_CASH', -cost,
    'Winglets / avionics retrofit – ' || f.registration, f.registration, 'retrofit:' || f.id);
  UPDATE fleet_aircraft SET retrofit_at = now() WHERE id = f.id;
  RETURN jsonb_build_object('retrofit_at', now(), 'cost', cost);
END $$;
REVOKE ALL ON FUNCTION public.retrofit_aircraft(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retrofit_aircraft(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_aircraft_nickname(p_aircraft uuid, p_nickname text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f fleet_aircraft%ROWTYPE; n text := nullif(regexp_replace(trim(coalesce(p_nickname, '')), '\s+', ' ', 'g'), '');
BEGIN
  SELECT fa.* INTO f FROM fleet_aircraft fa JOIN companies c ON c.id = fa.company_id
   WHERE fa.id = p_aircraft AND c.user_id = auth.uid() AND fa.returned_at IS NULL FOR UPDATE OF fa;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  IF f.ownership <> 'OWNED' THEN RAISE EXCEPTION 'Only owned aircraft can be named'; END IF;
  IF n IS NOT NULL AND n !~ '^[A-Za-z0-9][A-Za-z0-9 .''-]{0,23}$' THEN
    RAISE EXCEPTION 'Name: 1–24 letters, digits, spaces, dots, apostrophes or hyphens'; END IF;
  UPDATE fleet_aircraft SET nickname = n WHERE id = f.id;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.set_aircraft_nickname(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_aircraft_nickname(uuid, text) TO authenticated;

-- 10) Reroll rynku używanych: oferty z cenami sprzed CR-48 znikają, broker wystawia nowe -------------------------------
--     Ogłoszenia graczy spoza nowych widełek są zdejmowane, a samolot wraca do AVAILABLE (gracz wystawia go ponownie).
WITH stale AS (
  SELECT l.id, l.fleet_aircraft_id FROM public.used_aircraft_listings l
    JOIN public.aircraft_types t ON t.id = l.aircraft_type_id
    LEFT JOIN public.fleet_aircraft f ON f.id = l.fleet_aircraft_id
   WHERE l.status = 'ACTIVE'
     AND (l.is_broker
       OR l.asking_price < round(public.depreciated_value(t.purchase_price, f.airframe_hours) * public.economy_number_or('used_market_min_pct', 0.90), 2)
       OR l.asking_price > round(public.depreciated_value(t.purchase_price, f.airframe_hours) * public.economy_number_or('used_market_max_pct', 1.10), 2))
), closed AS (
  UPDATE public.used_aircraft_listings l SET status = 'CANCELLED', closed_at = now() FROM stale WHERE l.id = stale.id RETURNING l.fleet_aircraft_id
)
UPDATE public.fleet_aircraft f SET status = 'AVAILABLE' FROM closed WHERE f.id = closed.fleet_aircraft_id AND f.status = 'FOR_SALE';
SELECT public.replenish_broker_market();

COMMIT;

-- Post-check (tylko odczyt). Oczekiwane: patched_functions = 13 (purchase_aircraft ma 2 znaczniki), new_columns = 4, depreciation = 0.5 / 40,
-- broker_listings = 10, b738 = 16300000 / 61700.
-- SELECT (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%/*CR48:%') AS patched_functions,
--        (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fleet_aircraft'
--          AND column_name IN ('acquired_at','acquired_hours','retrofit_at','nickname')) AS new_columns,
--        (SELECT depreciation_pct_per_100h || ' / ' || depreciation_floor_pct FROM public.operating_rules WHERE singleton) AS depreciation,
--        (SELECT count(*) FROM public.used_aircraft_listings WHERE is_broker AND status = 'ACTIVE') AS broker_listings,
--        (SELECT purchase_price || ' / ' || weekly_rate FROM public.aircraft_types WHERE id = 'B738') AS b738;
