-- CR-30: Company Vacation Mode (60-day annual pool). Atomic; run manually on DEV and PROD.
-- Lazy evaluation only: no cron. Obligations freeze while a vacation is active; on return
-- every active lease contract, leased airframe due date and open FBO due date shifts by the
-- real vacation duration, and the used days are deducted from the calendar-year pool.
BEGIN;

ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS vacation_year integer NOT NULL DEFAULT extract(year FROM now())::integer,
  ADD COLUMN IF NOT EXISTS vacation_days_used integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS vacation_starts_at timestamptz,
  ADD COLUMN IF NOT EXISTS vacation_ends_at timestamptz;

INSERT INTO public.economy_config(key, value, description)
VALUES ('vacation_days_per_year', '60'::jsonb, 'CR-30: company vacation pool (days per calendar year)')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.vacation_pool_days() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT (value #>> '{}')::integer FROM economy_config WHERE key = 'vacation_days_per_year'), 60)
$$;

-- Internal: close a vacation at p_end, shifting contracts by the real duration.
CREATE OR REPLACE FUNCTION public.finish_company_vacation(p_company uuid, p_end timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; v_shift interval; v_days integer;
BEGIN
  SELECT * INTO c FROM companies WHERE id = p_company FOR UPDATE;
  IF NOT FOUND OR c.vacation_starts_at IS NULL THEN RETURN 0; END IF;
  p_end := least(greatest(p_end, c.vacation_starts_at), c.vacation_ends_at);
  v_shift := p_end - c.vacation_starts_at;
  v_days := least(greatest(1, ceil(extract(epoch FROM v_shift) / 86400.0)::integer),
                  greatest(0, vacation_pool_days() - c.vacation_days_used));
  UPDATE lease_contracts lc SET starts_at = lc.starts_at + v_shift, ends_at = lc.ends_at + v_shift
   WHERE lc.company_id = p_company AND lc.ended_at IS NULL
     AND EXISTS (SELECT 1 FROM fleet_aircraft fa WHERE fa.id = lc.aircraft_id AND fa.returned_at IS NULL AND fa.ownership = 'LEASED');
  UPDATE fleet_aircraft SET next_payment_due = next_payment_due + v_shift
   WHERE company_id = p_company AND returned_at IS NULL AND ownership = 'LEASED';
  UPDATE company_fobs SET next_payment_due = next_payment_due + v_shift
   WHERE company_id = p_company AND closed_at IS NULL;
  UPDATE companies SET vacation_days_used = vacation_days_used + v_days,
         vacation_starts_at = NULL, vacation_ends_at = NULL
   WHERE id = p_company;
  RETURN v_days;
END $$;

-- Lazy settlement: yearly reset + automatic return. Returns true while a vacation is active.
CREATE OR REPLACE FUNCTION public.settle_company_vacation(p_company uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; v_year integer := extract(year FROM now())::integer;
BEGIN
  SELECT * INTO c FROM companies WHERE id = p_company FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF c.vacation_starts_at IS NOT NULL AND c.vacation_ends_at <= now() THEN
    PERFORM finish_company_vacation(p_company, c.vacation_ends_at);
    SELECT * INTO c FROM companies WHERE id = p_company;
  END IF;
  IF c.vacation_starts_at IS NULL AND c.vacation_year <> v_year THEN
    UPDATE companies SET vacation_year = v_year, vacation_days_used = 0 WHERE id = p_company;
  END IF;
  RETURN c.vacation_starts_at IS NOT NULL;
END $$;

CREATE OR REPLACE FUNCTION public.vacation_status_json(p_company uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'pool_days', vacation_pool_days(),
    'year', c.vacation_year,
    'days_used', c.vacation_days_used,
    'days_remaining', greatest(0, vacation_pool_days() - c.vacation_days_used),
    'active', c.vacation_starts_at IS NOT NULL,
    'starts_at', c.vacation_starts_at,
    'ends_at', c.vacation_ends_at)
  FROM companies c WHERE c.id = p_company
$$;

CREATE OR REPLACE FUNCTION public.get_vacation_status() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid;
BEGIN
  SELECT id INTO cid FROM companies WHERE user_id = auth.uid() AND NOT is_personal;
  IF cid IS NULL THEN RETURN NULL; END IF;
  PERFORM settle_company_vacation(cid);
  RETURN vacation_status_json(cid);
END $$;

CREATE OR REPLACE FUNCTION public.start_vacation(p_days integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; v_remaining integer;
BEGIN
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Company not found'; END IF;
  IF settle_company_vacation(c.id) THEN RAISE EXCEPTION 'Vacation is already active'; END IF;
  SELECT * INTO c FROM companies WHERE id = c.id;
  v_remaining := greatest(0, vacation_pool_days() - c.vacation_days_used);
  IF p_days IS NULL OR p_days < 1 OR p_days > v_remaining THEN
    RAISE EXCEPTION 'Vacation length must be between 1 and % days', v_remaining;
  END IF;
  IF EXISTS (SELECT 1 FROM flights WHERE company_id = c.id AND status IN ('DISPATCHED','EN_ROUTE','DIVERTED')) THEN
    RAISE EXCEPTION 'Complete or cancel active flights before starting a vacation';
  END IF;
  -- Settle anything already due before the freeze.
  PERFORM process_due_obligations_core();
  UPDATE companies SET vacation_starts_at = now(), vacation_ends_at = now() + make_interval(days => p_days)
   WHERE id = c.id;
  RETURN vacation_status_json(c.id);
END $$;

CREATE OR REPLACE FUNCTION public.end_vacation_early() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid; v_days integer;
BEGIN
  SELECT id INTO cid FROM companies WHERE user_id = auth.uid() AND NOT is_personal FOR UPDATE;
  IF cid IS NULL THEN RAISE EXCEPTION 'Company not found'; END IF;
  IF NOT settle_company_vacation(cid) THEN RAISE EXCEPTION 'No active vacation'; END IF;
  v_days := finish_company_vacation(cid, now());
  RETURN vacation_status_json(cid) || jsonb_build_object('days_charged', v_days);
END $$;

-- Freeze weekly lease payments and FBO upkeep while on vacation.
CREATE OR REPLACE FUNCTION public.process_due_obligations_core()
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$ DECLARE c companies%ROWTYPE; b company_fobs%ROWTYPE; cost numeric; bal numeric; BEGIN SELECT * INTO c FROM companies WHERE user_id=auth.uid() FOR UPDATE; IF NOT FOUND THEN RETURN; END IF; IF settle_company_vacation(c.id) THEN RETURN; END IF; PERFORM sync_lease_payments(); bal:=company_balance(c.id); FOR b IN SELECT * FROM company_fobs WHERE company_id=c.id AND closed_at IS NULL ORDER BY next_payment_due,id FOR UPDATE LOOP WHILE b.next_payment_due<=now() LOOP cost:=fob_weekly_cost(b.id); bal:=bal-cost; INSERT INTO company_ledger(company_id,entry_type,debit_account,credit_account,amount,company_delta,balance_after,description,reference,idempotency_key) VALUES(c.id,'FOB_UPKEEP','FOB_EXPENSE','COMPANY_CASH',cost,-cost,bal,'Weekly FOB upkeep – '||b.base_type||' · '||b.airport_icao,b.id::text,'fob:'||b.id||':due:'||b.next_payment_due::text); b.next_payment_due:=b.next_payment_due+interval '7 days'; END LOOP; UPDATE company_fobs SET next_payment_due=b.next_payment_due WHERE id=b.id; END LOOP; END $function$;

CREATE OR REPLACE FUNCTION public.sync_lease_payments()
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$ DECLARE v_company companies%ROWTYPE; v_contract lease_contracts%ROWTYPE; v_aircraft fleet_aircraft%ROWTYPE; v_due integer; v_balance numeric; BEGIN SELECT * INTO v_company FROM companies WHERE user_id=auth.uid() FOR UPDATE; IF NOT FOUND THEN RETURN; END IF; IF settle_company_vacation(v_company.id) THEN RETURN; END IF; v_balance:=company_balance(v_company.id); FOR v_contract IN SELECT * FROM lease_contracts WHERE company_id=v_company.id AND EXISTS(SELECT 1 FROM fleet_aircraft fa WHERE fa.id=lease_contracts.aircraft_id AND fa.returned_at IS NULL AND fa.ownership='LEASED') ORDER BY starts_at,id FOR UPDATE LOOP SELECT * INTO v_aircraft FROM fleet_aircraft WHERE id=v_contract.aircraft_id; v_due:=least(v_contract.term_weeks,greatest(1,floor(extract(epoch FROM now()-v_contract.starts_at)/604800)::integer+1)); WHILE v_contract.paid_weeks<v_due LOOP v_contract.paid_weeks:=v_contract.paid_weeks+1; v_balance:=v_balance-v_contract.weekly_rate; INSERT INTO company_ledger(company_id,entry_type,debit_account,credit_account,amount,company_delta,balance_after,description,reference,idempotency_key) VALUES(v_company.id,'LEASE_PAYMENT','LESSOR_REVENUE','COMPANY_CASH',v_contract.weekly_rate,-v_contract.weekly_rate,v_balance,'Weekly lease payment – '||v_aircraft.registration,v_aircraft.registration,'contract:'||v_contract.id||':week:'||v_contract.paid_weeks); END LOOP; UPDATE lease_contracts SET paid_weeks=v_contract.paid_weeks WHERE id=v_contract.id; END LOOP; UPDATE fleet_aircraft fa SET next_payment_due=(SELECT least(lc.ends_at,lc.starts_at+make_interval(days=>lc.paid_weeks*7)) FROM lease_contracts lc WHERE lc.aircraft_id=fa.id ORDER BY lc.starts_at DESC LIMIT 1) WHERE fa.company_id=v_company.id AND fa.returned_at IS NULL AND fa.ownership='LEASED'; END $function$;

-- Block every dispatch path while on vacation (runs before the concurrency trigger).
CREATE OR REPLACE FUNCTION public.enforce_vacation_dispatch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_end timestamptz;
BEGIN
  SELECT vacation_ends_at INTO v_end FROM companies
   WHERE id = NEW.company_id AND vacation_starts_at IS NOT NULL AND vacation_ends_at > now();
  IF v_end IS NOT NULL THEN
    RAISE EXCEPTION 'Company is on vacation until % UTC — end vacation early to dispatch', to_char(v_end AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a0_enforce_vacation_dispatch ON public.flights;
CREATE TRIGGER a0_enforce_vacation_dispatch BEFORE INSERT ON public.flights
  FOR EACH ROW EXECUTE FUNCTION public.enforce_vacation_dispatch();

REVOKE EXECUTE ON FUNCTION public.finish_company_vacation(uuid, timestamptz), public.settle_company_vacation(uuid),
  public.vacation_status_json(uuid), public.enforce_vacation_dispatch() FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_vacation_status(), public.start_vacation(integer), public.end_vacation_early(), public.vacation_pool_days() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_vacation_status(), public.start_vacation(integer), public.end_vacation_early(), public.vacation_pool_days() TO authenticated, service_role;

COMMIT;
