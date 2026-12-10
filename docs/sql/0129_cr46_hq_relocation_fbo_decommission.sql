-- 0129 · CR-46 HQ Relocation & Satellite FBO Decommissioning (money sink)
-- Ręczna, powtarzalna migracja (Supabase SQL Editor → PROD). Jedna transakcja: jeśli którakolwiek kotwica nie pasuje do ŻYWEJ
-- definicji funkcji (pg_get_functiondef), nic się nie zmienia. Ponowne uruchomienie = no-op (znaczniki /*CR46:…*/).
-- Każdy UPDATE ma WHERE (PROD blokuje DELETE/UPDATE bez WHERE). Nie przelicza zamrożonych wycen ani rozliczonych lotów.
--
-- ZAMKNIĘCIE SATELITY (decommission_fob)
--   * tylko SATELLITE; MAIN najpierw trzeba przenieść (relocate_hq), potem stary MAIN jest zwykłą satelitą.
--   * karencja fob_decommission_grace_hours (96 h): FBO działa normalnie, czynsz nalicza się do decommission_effective_at
--     (pro rata za niepełny tydzień), więc nie ma darmowych rabatów paliwa/MRO/handlingu w karencji.
--   * slot satelity (limit 2) i lotnisko pozostają zajęte do finalizacji; moduły w karencji zablokowane; anulowanie bezpłatne.
--   * finalizacja leniwa (bez crona): process_due_obligations_core → cr46_finalize_fob (ostatnia rata pro rata, opcjonalny
--     FOB_SALVAGE = fob_decommission_salvage_pct × setup+moduły z ledgera, domyślnie 0 → czysty money sink), closed_at := effective_at.
--   * maintenance_quote ignoruje Maintenance Bay po decommission_effective_at nawet przed leniwą finalizacją.
--   * start urlopu CR-30 zablokowany przy zamykanym FBO; zamykanie i przeprowadzka zablokowane w trakcie urlopu.
--
-- PRZEPROWADZKA HQ (relocate_hq)
--   * opłata hq_relocation_fee (20 000 SC) + dopłata różnicy setupu MAIN−SATELLITE (size-multiplier lotniska docelowego),
--     cooldown hq_relocation_cooldown_days (14) od companies.hq_relocated_at (przeżywa restrukturyzację),
--   * firma z MAIN: cel = własna satelita (nie w karencji) → role MAIN/SATELLITE się zamieniają, moduły zostają na lotniskach;
--     cel = lotnisko obecnego MAIN przy rozjechanym HQ → tylko zmiana home_base_icao;
--   * firma bez MAIN: dowolne lotnisko z katalogu (tylko home_base_icao),
--   * obie zamieniane bazy rozliczane pro rata po STARYCH typach, cykl 7 dni startuje od now() (brak arbitrażu typu bazy),
--   * wpis HQ_RELOCATION to koszt (nie FOB_SETUP/FOB_MODULE) → nie zawyża net worth ani przyszłej ligi Network Builder.
--   * brak blokady aktywnych lotów: wyceny są zamrożone i nie zależą od HQ.
--
-- Nie dotyka: flight_quote, settle_flight, ACARS, terminala frachtowego CR-43, hubów Relay CR-32, manage_fob(open), restructure_company.
--
-- Rollback (ręczny, tylko gdy żadne FBO nie jest w karencji):
--   DROP FUNCTION public.decommission_fob(uuid), public.cancel_fob_decommission(uuid), public.relocate_hq(text),
--     public.fob_decommission_preview(uuid), public.hq_relocation_preview(text), public.cr46_relocation_plan(uuid,text),
--     public.cr46_finalize_fob(uuid,numeric), public.cr46_accrue_upkeep(uuid,timestamptz,numeric,text,text), public.cr46_cycle_fraction(timestamptz,timestamptz);
--   oraz odtworzyć sprzed migracji definicje: process_due_obligations_core, maintenance_quote, manage_fob, start_vacation
--   (usunąć wstawki oznaczone /*CR46:…*/). Kolumny decommission_* i hq_relocated_at mogą zostać.
BEGIN;

-- 1) Konfiguracja (edytowalna w adminie; istniejące wartości nie są nadpisywane) -------------------------------------------
INSERT INTO public.economy_config(key, value, description) VALUES
 ('fob_decommission_grace_hours',  '96',    'CR-46: hours a Satellite FBO keeps operating (and accruing upkeep) after decommissioning is requested'),
 ('fob_decommission_salvage_pct',  '0',     'CR-46: share (0-1) of setup+module spend refunded when a Satellite FBO closes; 0 = pure money sink'),
 ('hq_relocation_fee',             '20000', 'CR-46: Smooth Coins charged for an HQ relocation (plus Main-vs-Satellite setup difference on a swap)'),
 ('hq_relocation_cooldown_days',   '14',    'CR-46: days between HQ relocations')
ON CONFLICT (key) DO NOTHING;

-- 2) Kolumny ------------------------------------------------------------------------------------------------------------
ALTER TABLE public.company_fobs
  ADD COLUMN IF NOT EXISTS decommission_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS decommission_effective_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'company_fobs_decom_pair' AND conrelid = 'public.company_fobs'::regclass) THEN
    ALTER TABLE public.company_fobs ADD CONSTRAINT company_fobs_decom_pair
      CHECK ((decommission_requested_at IS NULL) = (decommission_effective_at IS NULL));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS company_fobs_pending_decom ON public.company_fobs(company_id)
  WHERE closed_at IS NULL AND decommission_effective_at IS NOT NULL;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS hq_relocated_at timestamptz;

-- 3) Typy ledgera: przebudowa z ŻYWEJ constraint (PROD ma typy, których nie ma w repo) ----------------------------------------
DO $$
DECLARE d text; types text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'company_ledger_entry_type_check' AND conrelid = 'public.company_ledger'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'CR-46: company_ledger_entry_type_check missing'; END IF;
  IF position('HQ_RELOCATION' IN d) > 0 AND position('FOB_SALVAGE' IN d) > 0 THEN RETURN; END IF;
  -- dwa formaty definicji: ARRAY['A'::text,'B'::text] (stary) oraz '{A,B}'::text[] (po przebudowie z CHECK = ANY(%L))
  SELECT array_agg(DISTINCT t) INTO types FROM (
    SELECT m[1] AS t FROM regexp_matches(d, '''([A-Z0-9_]+)''', 'g') m
    UNION
    SELECT trim(x) AS t FROM regexp_matches(d, '\{([A-Z0-9_,]+)\}', 'g') b, regexp_split_to_table(b[1], ',') x
  ) s WHERE t <> '';
  IF coalesce(array_length(types, 1), 0) < 10 THEN RAISE EXCEPTION 'CR-46: could not parse the live ledger constraint: %', d; END IF;
  types := types || ARRAY['HQ_RELOCATION', 'FOB_SALVAGE'];
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))', types);
END $$;

-- 4) Pomocnicze (wywoływane tylko z funkcji SECURITY DEFINER) -------------------------------------------------------------
-- Ułamek bieżącego 7-dniowego cyklu (start = next_payment_due − 7 d) do p_until, 0..1.
CREATE OR REPLACE FUNCTION public.cr46_cycle_fraction(p_next_due timestamptz, p_until timestamptz) RETURNS numeric
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT greatest(0::numeric, least(1::numeric, extract(epoch FROM (p_until - (p_next_due - interval '7 days')))::numeric / 604800))
$$;

-- Księguje proporcjonalny czynsz FBO (FOB_UPKEEP) do p_until; zwraca pobraną kwotę. p_bal = bieżące saldo wywołującego.
CREATE OR REPLACE FUNCTION public.cr46_accrue_upkeep(p_fob uuid, p_until timestamptz, p_bal numeric, p_key text, p_label text) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE b company_fobs%ROWTYPE; weekly numeric; cost numeric;
BEGIN
  SELECT * INTO b FROM company_fobs WHERE id = p_fob;
  IF NOT FOUND THEN RETURN 0; END IF;
  weekly := fob_weekly_cost(b.id);
  IF weekly IS NULL THEN RAISE EXCEPTION 'CR-46: upkeep of base % is not readable for the caller', b.id; END IF;
  cost := round(weekly * cr46_cycle_fraction(b.next_payment_due, p_until), 2);
  IF cost > 0 THEN
    INSERT INTO company_ledger(company_id, entry_type, debit_account, credit_account, amount, company_delta, balance_after, description, reference, idempotency_key)
    VALUES (b.company_id, 'FOB_UPKEEP', 'FOB_EXPENSE', 'COMPANY_CASH', cost, -cost, p_bal - cost, p_label || ' · ' || b.airport_icao, b.id::text, p_key);
  END IF;
  RETURN cost;
END $$;

-- Finalizacja zamknięcia: ostatnia rata pro rata → opcjonalny salvage → closed_at := decommission_effective_at.
-- Zwraca NETTO wypływ gotówki (rata − salvage). Idempotentna (closed_at IS NULL + klucze ledgera).
CREATE OR REPLACE FUNCTION public.cr46_finalize_fob(p_fob uuid, p_bal numeric) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE b company_fobs%ROWTYPE; charged numeric := 0; pct numeric; invested numeric; salvage numeric;
BEGIN
  SELECT * INTO b FROM company_fobs WHERE id = p_fob FOR UPDATE;
  IF NOT FOUND OR b.closed_at IS NOT NULL OR b.decommission_effective_at IS NULL OR b.decommission_effective_at > now() THEN RETURN 0; END IF;
  charged := cr46_accrue_upkeep(b.id, b.decommission_effective_at, p_bal, 'fob:' || b.id || ':decom:final', 'Final FBO upkeep (decommission) – ' || b.base_type);
  pct := least(1, greatest(0, economy_number_or('fob_decommission_salvage_pct', 0)));
  IF pct > 0 THEN
    SELECT coalesce(sum(amount), 0) INTO invested FROM company_ledger
     WHERE company_id = b.company_id AND reference = b.id::text AND entry_type IN ('FOB_SETUP', 'FOB_MODULE');
    salvage := round(invested * pct, 2);
    IF salvage > 0 THEN
      INSERT INTO company_ledger(company_id, entry_type, debit_account, credit_account, amount, company_delta, balance_after, description, reference, idempotency_key)
      VALUES (b.company_id, 'FOB_SALVAGE', 'COMPANY_CASH', 'FOB_ASSET', salvage, salvage, p_bal - charged + salvage,
              'FBO decommission salvage · ' || b.airport_icao, b.id::text, 'fob:' || b.id || ':decom:salvage');
      charged := charged - salvage;
    END IF;
  END IF;
  UPDATE company_fobs SET closed_at = b.decommission_effective_at WHERE id = b.id AND closed_at IS NULL;
  RETURN charged;
END $$;

-- Plan przeprowadzki HQ (jedno źródło prawdy dla podglądu i akcji). Nie zmienia danych.
CREATE OR REPLACE FUNCTION public.cr46_relocation_plan(p_company uuid, p_airport text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; m company_fobs%ROWTYPE; t company_fobs%ROWTYPE;
  tgt text := upper(trim(coalesce(p_airport, ''))); base_fee numeric; cd numeric; ready timestamptz;
  diff numeric := 0; mode text; reason text;
BEGIN
  SELECT * INTO c FROM companies WHERE id = p_company;
  base_fee := economy_number_or('hq_relocation_fee', 20000);
  cd := economy_number_or('hq_relocation_cooldown_days', 14);
  ready := CASE WHEN c.hq_relocated_at IS NULL THEN NULL ELSE c.hq_relocated_at + cd * interval '1 day' END;
  SELECT * INTO m FROM company_fobs WHERE company_id = c.id AND base_type = 'MAIN' AND closed_at IS NULL;
  SELECT * INTO t FROM company_fobs WHERE company_id = c.id AND airport_icao = tgt AND closed_at IS NULL;
  IF c.is_personal THEN reason := 'Personal companies have no HQ';
  ELSIF tgt = '' THEN reason := 'Choose a target airport';
  ELSIF NOT EXISTS (SELECT 1 FROM airports WHERE icao = tgt) THEN reason := 'Unknown airport';
  ELSIF tgt = c.home_base_icao THEN reason := 'This airport is already your HQ';
  ELSIF ready IS NOT NULL AND ready > now() THEN reason := 'HQ relocation cooldown is active';
  ELSIF m.id IS NULL THEN mode := 'MOVE_ONLY';
  ELSIF t.id IS NULL THEN reason := 'With a Main FBO you can only move your HQ to one of your own Satellite FBOs — open a Satellite there first';
  ELSIF t.id = m.id THEN mode := 'HOME_ONLY';
  ELSIF t.decommission_requested_at IS NOT NULL THEN reason := 'That Satellite FBO is being decommissioned';
  ELSE
    mode := 'SWAP';
    diff := greatest(0, round((economy_number('fob_main_setup') - economy_number('fob_satellite_setup')) * fob_size_multiplier(tgt), 2));
  END IF;
  RETURN jsonb_build_object('allowed', reason IS NULL, 'reason', reason, 'mode', mode, 'target', tgt,
    'current_hq', c.home_base_icao, 'main_airport', m.airport_icao, 'main_base_id', m.id, 'target_base_id', t.id,
    'base_fee', base_fee, 'setup_difference', diff, 'fee', CASE WHEN reason IS NULL THEN base_fee + diff ELSE NULL END,
    'cooldown_days', cd, 'cooldown_ready_at', ready);
END $$;

-- 5) RPC dla gracza ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.decommission_fob(p_base uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; b company_fobs%ROWTYPE; eff timestamptz;
BEGIN
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  IF settle_company_vacation(c.id) THEN RAISE EXCEPTION 'End your vacation before decommissioning an FBO'; END IF;
  PERFORM process_due_obligations_core();
  SELECT * INTO b FROM company_fobs WHERE id = p_base AND company_id = c.id AND closed_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Base not found'; END IF;
  IF b.base_type <> 'SATELLITE' THEN RAISE EXCEPTION 'Only Satellite FBOs can be decommissioned — relocate your HQ first'; END IF;
  IF b.decommission_requested_at IS NOT NULL THEN RAISE EXCEPTION 'Decommissioning is already in progress'; END IF;
  eff := now() + economy_number_or('fob_decommission_grace_hours', 96) * interval '1 hour';
  UPDATE company_fobs SET decommission_requested_at = now(), decommission_effective_at = eff WHERE id = b.id;
  RETURN jsonb_build_object('base_id', b.id, 'airport', b.airport_icao, 'requested_at', now(), 'effective_at', eff);
END $$;

CREATE OR REPLACE FUNCTION public.cancel_fob_decommission(p_base uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; b company_fobs%ROWTYPE;
BEGIN
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  PERFORM process_due_obligations_core();
  SELECT * INTO b FROM company_fobs WHERE id = p_base AND company_id = c.id AND closed_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Base not found or already closed'; END IF;
  IF b.decommission_requested_at IS NULL THEN RAISE EXCEPTION 'This base is not being decommissioned'; END IF;
  UPDATE company_fobs SET decommission_requested_at = NULL, decommission_effective_at = NULL WHERE id = b.id;
  RETURN jsonb_build_object('base_id', b.id, 'airport', b.airport_icao, 'cancelled', true);
END $$;

CREATE OR REPLACE FUNCTION public.relocate_hq(p_airport text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; plan jsonb; mode text; fee numeric; bal numeric; tgt text;
  m uuid; t uuid; b company_fobs%ROWTYPE; stamp text := floor(extract(epoch FROM clock_timestamp()) * 1000)::text;
BEGIN
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  IF settle_company_vacation(c.id) THEN RAISE EXCEPTION 'End your vacation before relocating your HQ'; END IF;
  PERFORM process_due_obligations_core();
  PERFORM assert_company_investment();
  plan := cr46_relocation_plan(c.id, p_airport);
  IF NOT (plan->>'allowed')::boolean THEN RAISE EXCEPTION '%', plan->>'reason'; END IF;
  mode := plan->>'mode'; fee := (plan->>'fee')::numeric; tgt := plan->>'target';
  m := (plan->>'main_base_id')::uuid; t := (plan->>'target_base_id')::uuid;
  PERFORM 1 FROM company_fobs WHERE company_id = c.id AND closed_at IS NULL ORDER BY id FOR UPDATE;
  bal := company_balance(c.id);
  IF mode = 'SWAP' THEN
    FOR b IN SELECT * FROM company_fobs WHERE id IN (m, t) ORDER BY id LOOP
      bal := bal - cr46_accrue_upkeep(b.id, now(), bal, 'fob:' || b.id || ':reloc:' || stamp,
                                      'Pro-rata FBO upkeep (HQ relocation, ' || b.base_type || ')');
    END LOOP;
  END IF;
  IF bal < fee THEN RAISE EXCEPTION 'Insufficient Smooth Coins'; END IF;
  IF mode = 'SWAP' THEN
    -- kolejność chroni company_fobs_one_main: najpierw stary MAIN → SATELLITE, potem cel → MAIN
    UPDATE company_fobs SET base_type = 'SATELLITE', next_payment_due = now() + interval '7 days' WHERE id = m AND company_id = c.id;
    UPDATE company_fobs SET base_type = 'MAIN', next_payment_due = now() + interval '7 days' WHERE id = t AND company_id = c.id;
  END IF;
  IF fee > 0 THEN
    INSERT INTO company_ledger(company_id, entry_type, debit_account, credit_account, amount, company_delta, balance_after, description, reference, idempotency_key)
    VALUES (c.id, 'HQ_RELOCATION', 'HQ_EXPENSE', 'COMPANY_CASH', fee, -fee, bal - fee,
            'HQ relocation · ' || c.home_base_icao || ' → ' || tgt, c.id::text, 'hq:' || c.id || ':reloc:' || stamp);
  END IF;
  UPDATE companies SET home_base_icao = tgt, hq_relocated_at = now() WHERE id = c.id;
  RETURN jsonb_build_object('mode', mode, 'from', c.home_base_icao, 'to', tgt, 'fee', fee, 'balance_after', bal - fee);
END $$;

-- 6) Podglądy (tylko odczyt, bez synchronizacji zobowiązań → szacunki) ------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fob_decommission_preview(p_base uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; b company_fobs%ROWTYPE; eff timestamptz; weekly numeric; invested numeric; pct numeric;
BEGIN
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() AND NOT is_personal;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  SELECT * INTO b FROM company_fobs WHERE id = p_base AND company_id = c.id AND closed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Base not found'; END IF;
  eff := coalesce(b.decommission_effective_at, now() + economy_number_or('fob_decommission_grace_hours', 96) * interval '1 hour');
  weekly := fob_weekly_cost(b.id);
  SELECT coalesce(sum(amount), 0) INTO invested FROM company_ledger
   WHERE company_id = c.id AND reference = b.id::text AND entry_type IN ('FOB_SETUP', 'FOB_MODULE');
  pct := least(1, greatest(0, economy_number_or('fob_decommission_salvage_pct', 0)));
  RETURN jsonb_build_object(
    'base_id', b.id, 'airport', b.airport_icao, 'base_type', b.base_type,
    'allowed', b.base_type = 'SATELLITE', 'pending', b.decommission_requested_at IS NOT NULL,
    'effective_at', eff, 'grace_hours', economy_number_or('fob_decommission_grace_hours', 96),
    'weekly_upkeep', weekly,
    'upkeep_until_closure', round(weekly * greatest(0::numeric, extract(epoch FROM (eff - (b.next_payment_due - interval '7 days')))::numeric / 604800), 2),
    'sunk_investment', invested, 'salvage_pct', pct, 'salvage', round(invested * pct, 2),
    'modules', jsonb_build_object('fuel', b.has_fuel_contract, 'handling', b.has_handling_desk, 'maintenance', b.has_maintenance_bay),
    'aircraft_here', (SELECT count(*) FROM fleet_aircraft f WHERE f.company_id = c.id AND f.returned_at IS NULL AND f.location_icao = b.airport_icao),
    'aircraft_needing_maintenance_here', (SELECT count(*) FROM fleet_aircraft f WHERE f.company_id = c.id AND f.returned_at IS NULL
        AND f.location_icao = b.airport_icao AND f.maintenance_status <> 'OPERATIONAL'),
    'active_flights_touching', (SELECT count(*) FROM flights x WHERE x.company_id = c.id AND x.status IN ('DISPATCHED', 'EN_ROUTE', 'DIVERTED')
        AND (x.origin_icao = b.airport_icao OR x.destination_icao = b.airport_icao)));
END $$;

CREATE OR REPLACE FUNCTION public.hq_relocation_preview(p_airport text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; plan jsonb; accrual numeric := 0; b company_fobs%ROWTYPE;
BEGIN
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() AND NOT is_personal;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  plan := cr46_relocation_plan(c.id, p_airport);
  IF plan->>'mode' = 'SWAP' THEN
    FOR b IN SELECT * FROM company_fobs WHERE id IN ((plan->>'main_base_id')::uuid, (plan->>'target_base_id')::uuid) LOOP
      accrual := accrual + round(coalesce(fob_weekly_cost(b.id), 0) * cr46_cycle_fraction(b.next_payment_due, now()), 2);
    END LOOP;
  END IF;
  RETURN plan || jsonb_build_object('estimated_prorata_upkeep', accrual, 'cooldown_ready_at', plan->'cooldown_ready_at');
END $$;

-- 7) Łatki kotwicowe na ŻYWYCH definicjach (brak kotwicy = wycofanie całej migracji) -------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr46_patch(p_fn text, p_marker text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*CR46:' || p_marker || '*/' IN d) > 0 THEN RETURN; END IF;
  IF position(p_old IN d) = 0 THEN RAISE EXCEPTION 'CR46: anchor % not found in %', p_marker, p_fn; END IF;
  IF position(p_old IN substr(d, position(p_old IN d) + length(p_old))) > 0 THEN
    RAISE EXCEPTION 'CR46: anchor % is not unique in %', p_marker, p_fn; END IF;
  EXECUTE replace(d, p_old, p_new || '/*CR46:' || p_marker || '*/');
END $$;

-- 7a) Rata czynszu liczona tylko do decommission_effective_at + finalizacja zamknięcia po pętli rat
SELECT pg_temp.cr46_patch('public.process_due_obligations_core()', 'loop',
  'WHILE b.next_payment_due<=now() LOOP',
  'WHILE b.next_payment_due<=least(now(),coalesce(b.decommission_effective_at,''infinity''::timestamptz)) LOOP');
SELECT pg_temp.cr46_patch('public.process_due_obligations_core()', 'finalize',
  'UPDATE company_fobs SET next_payment_due=b.next_payment_due WHERE id=b.id;',
  'UPDATE company_fobs SET next_payment_due=b.next_payment_due WHERE id=b.id; IF b.decommission_effective_at IS NOT NULL AND b.decommission_effective_at<=now() THEN bal:=bal-public.cr46_finalize_fob(b.id,bal); END IF;');

-- 7b) Maintenance Bay przestaje działać z chwilą decommission_effective_at (także przed leniwą finalizacją)
SELECT pg_temp.cr46_patch('public.maintenance_quote(uuid,text)', 'bay',
  'airport_icao=a.location_icao AND closed_at IS NULL AND has_maintenance_bay',
  'airport_icao=a.location_icao AND closed_at IS NULL AND (decommission_effective_at IS NULL OR decommission_effective_at>now()) AND has_maintenance_bay');

-- 7c) Brak instalowania modułów w bazie, która się zamyka
SELECT pg_temp.cr46_patch('public.manage_fob(text,text,text,uuid,text)', 'module',
  'IF NOT FOUND THEN RAISE EXCEPTION ''Base not found''; END IF;',
  'IF NOT FOUND THEN RAISE EXCEPTION ''Base not found''; END IF; IF b.decommission_requested_at IS NOT NULL THEN RAISE EXCEPTION ''This base is being decommissioned''; END IF;');

-- 7d) Urlop CR-30 nie może zamrozić zamykania FBO
SELECT pg_temp.cr46_patch('public.start_vacation(integer)', 'vacation',
  'PERFORM process_due_obligations_core();',
  'PERFORM process_due_obligations_core(); IF EXISTS(SELECT 1 FROM company_fobs WHERE company_id=c.id AND closed_at IS NULL AND decommission_requested_at IS NOT NULL) THEN RAISE EXCEPTION ''Cancel or finish FBO decommissioning before starting a vacation''; END IF;');

-- 8) Uprawnienia -------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.cr46_cycle_fraction(timestamptz, timestamptz),
  public.cr46_accrue_upkeep(uuid, timestamptz, numeric, text, text), public.cr46_finalize_fob(uuid, numeric),
  public.cr46_relocation_plan(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cr46_cycle_fraction(timestamptz, timestamptz),
  public.cr46_accrue_upkeep(uuid, timestamptz, numeric, text, text), public.cr46_finalize_fob(uuid, numeric),
  public.cr46_relocation_plan(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.decommission_fob(uuid), public.cancel_fob_decommission(uuid), public.relocate_hq(text),
  public.fob_decommission_preview(uuid), public.hq_relocation_preview(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decommission_fob(uuid), public.cancel_fob_decommission(uuid), public.relocate_hq(text),
  public.fob_decommission_preview(uuid), public.hq_relocation_preview(text) TO authenticated, service_role;

COMMIT;
