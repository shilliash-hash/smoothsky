-- CR-24 (fixed): term discounts on aircraft_types.weekly_rate (1w 0%, 2w 5%, 3w 7%, 4w+ 9%) + lease buyout.
-- Run manually on DEV and PROD.

CREATE OR REPLACE FUNCTION public.lease_term_discount(p_weeks integer)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN p_weeks >= 4 THEN 0.09 WHEN p_weeks = 3 THEN 0.07 WHEN p_weeks = 2 THEN 0.05 ELSE 0 END::numeric
$$;

CREATE OR REPLACE FUNCTION public.sign_lease(p_type text, p_weeks integer DEFAULT 4)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  c companies%ROWTYPE; t aircraft_types%ROWTYPE; bal numeric; rate numeric;
  fid uuid := gen_random_uuid(); reg text;
BEGIN
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  PERFORM process_due_obligations();
  PERFORM assert_company_investment();
  IF p_weeks IS NULL OR p_weeks NOT BETWEEN 1 AND 52 THEN RAISE EXCEPTION 'Lease term must be 1–52 weeks'; END IF;
  SELECT * INTO t FROM aircraft_types WHERE id = p_type AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown or inactive aircraft'; END IF;
  PERFORM public.assert_aircraft_tier_license(t.tier);
  IF (SELECT count(*) FROM fleet_aircraft WHERE company_id = c.id AND returned_at IS NULL AND ownership = 'LEASED') >= economy_number('max_active_leases') THEN
    RAISE EXCEPTION 'Lease limit reached';
  END IF;
  rate := round(t.weekly_rate * (1 - public.lease_term_discount(p_weeks)), 2);
  bal := public.company_balance(c.id);
  IF bal < (t.security_deposit + rate) THEN RAISE EXCEPTION 'Insufficient Smooth Coins'; END IF;
  PERFORM pg_advisory_xact_lock(814503);
  reg := public.aircraft_registration(p_type);
  INSERT INTO fleet_aircraft(id, company_id, aircraft_type_id, registration, location_icao, lease_deposit, weekly_rate, next_payment_due)
  VALUES (fid, c.id, t.id, reg, c.home_base_icao, t.security_deposit, rate, now() + interval '7 days');
  INSERT INTO lease_contracts(aircraft_id, company_id, starts_at, ends_at, term_weeks, base_weekly_rate, weekly_rate)
  VALUES (fid, c.id, now(), now() + make_interval(days => 7 * p_weeks), p_weeks, t.weekly_rate, rate);
  INSERT INTO company_ledger(company_id, entry_type, debit_account, credit_account, amount, company_delta, balance_after, description, reference, idempotency_key)
  VALUES
    (c.id, 'LEASE_DEPOSIT', 'LESSOR_DEPOSITS', 'COMPANY_CASH', t.security_deposit, -t.security_deposit, bal - t.security_deposit, 'Security deposit – ' || reg, reg, 'lease_deposit:' || fid),
    (c.id, 'LEASE_PAYMENT', 'LESSOR_REVENUE', 'COMPANY_CASH', rate, -rate, bal - t.security_deposit - rate, 'First weekly lease payment – ' || reg, reg, 'lease_payment:' || fid || ':1');
  RETURN fid;
END;
$function$;

CREATE OR REPLACE FUNCTION public.lease_buyout_quote(p_aircraft uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE f fleet_aircraft%ROWTYPE; t aircraft_types%ROWTYPE; paid integer; dep numeric; loyalty numeric; disc numeric;
BEGIN
  SELECT fa.* INTO f FROM fleet_aircraft fa JOIN companies c ON c.id = fa.company_id
   WHERE fa.id = p_aircraft AND c.user_id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  IF f.ownership <> 'LEASED' OR f.returned_at IS NOT NULL THEN RAISE EXCEPTION 'Only active leases can be bought out'; END IF;
  SELECT * INTO t FROM aircraft_types WHERE id = f.aircraft_type_id;
  SELECT coalesce(sum(paid_weeks),0) INTO paid FROM lease_contracts WHERE aircraft_id = f.id;
  dep := public.depreciated_value(t.purchase_price, f.airframe_hours);
  loyalty := least(0.10, floor(paid / 4.0) * 0.005);
  disc := round(dep * (1 - loyalty), 2);
  RETURN jsonb_build_object('catalog_price', t.purchase_price, 'airframe_hours', f.airframe_hours, 'depreciated_value', dep,
    'paid_weeks', paid, 'loyalty_pct', loyalty, 'discounted_value', disc, 'deposit', f.lease_deposit,
    'cash_due', greatest(0, round(disc - f.lease_deposit, 2)));
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.lease_buyout_quote(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.lease_buyout_quote(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.manage_lease(p_aircraft uuid, p_action text, p_weeks integer DEFAULT 4)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  c companies%ROWTYPE; f fleet_aircraft%ROWTYPE; k lease_contracts%ROWTYPE;
  bal numeric; rate numeric; base numeric; discount numeric; kid uuid; q jsonb; due numeric;
BEGIN
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  PERFORM process_due_obligations();
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft AND company_id = c.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  IF f.ownership = 'OWNED' THEN RAISE EXCEPTION 'Owned aircraft has no lease'; END IF;
  IF f.returned_at IS NOT NULL THEN RETURN f.id; END IF;
  SELECT * INTO k FROM lease_contracts WHERE aircraft_id = f.id ORDER BY starts_at DESC LIMIT 1 FOR UPDATE;
  IF now() < k.ends_at THEN RAISE EXCEPTION 'Contract has not expired yet'; END IF;
  IF EXISTS (SELECT 1 FROM flights WHERE aircraft_id = f.id
      AND (status IN ('DISPATCHED','EN_ROUTE') OR (status = 'DIVERTED' AND p_action <> 'renew'))) THEN
    RAISE EXCEPTION 'Complete or cancel the active flight first';
  END IF;
  bal := public.company_balance(c.id);

  IF p_action = 'return' THEN
    INSERT INTO company_ledger(company_id, entry_type, debit_account, credit_account, amount, company_delta, balance_after, description, reference, idempotency_key)
    VALUES (c.id, 'LEASE_DEPOSIT_REFUND', 'COMPANY_CASH', 'LESSOR_DEPOSITS', f.lease_deposit, f.lease_deposit, bal + f.lease_deposit,
      'Deposit refunded – ' || f.registration, f.registration, 'lease_refund:' || f.id);
    UPDATE fleet_aircraft SET returned_at = now(), status = 'RETURNED' WHERE id = f.id;
    RETURN f.id;

  ELSIF p_action = 'renew' THEN
    PERFORM assert_company_investment();
    IF p_weeks IS NULL OR p_weeks NOT BETWEEN 1 AND 52 THEN RAISE EXCEPTION 'Lease term must be 1–52 weeks'; END IF;
    SELECT weekly_rate INTO base FROM aircraft_types WHERE id = f.aircraft_type_id;
    SELECT renewal_discount INTO discount FROM operating_rules WHERE singleton;
    rate := round(base * (1.0 - discount) * (1 - public.lease_term_discount(p_weeks)), 2);
    IF bal < rate THEN RAISE EXCEPTION 'Insufficient Smooth Coins'; END IF;
    INSERT INTO lease_contracts(aircraft_id, company_id, starts_at, ends_at, term_weeks, base_weekly_rate, weekly_rate, renewal)
    VALUES (f.id, c.id, now(), now() + make_interval(days => 7 * p_weeks), p_weeks, base, rate, true) RETURNING id INTO kid;
    INSERT INTO company_ledger(company_id, entry_type, debit_account, credit_account, amount, company_delta, balance_after, description, reference, idempotency_key)
    VALUES (c.id, 'LEASE_PAYMENT', 'LESSOR_REVENUE', 'COMPANY_CASH', rate, -rate, bal - rate,
      'Renewal first weekly payment – ' || f.registration, f.registration, 'contract:' || kid || ':week:1');
    UPDATE fleet_aircraft SET weekly_rate = rate, next_payment_due = now() + interval '7 days',
      status = CASE WHEN f.status = 'DIVERTED' THEN 'DIVERTED' ELSE 'AVAILABLE' END WHERE id = f.id;
    RETURN kid;

  ELSIF p_action = 'buyout' THEN
    PERFORM assert_company_investment();
    q := public.lease_buyout_quote(f.id);
    due := (q->>'cash_due')::numeric;
    IF bal < due THEN RAISE EXCEPTION 'Insufficient Smooth Coins'; END IF;
    INSERT INTO company_ledger(company_id, entry_type, debit_account, credit_account, amount, company_delta, balance_after, description, reference, idempotency_key)
    VALUES (c.id, 'AIRCRAFT_PURCHASE', 'AIRCRAFT_ASSETS', 'COMPANY_CASH', due, -due, bal - due,
      'Lease buyout – ' || f.registration || ' (deposit ' || f.lease_deposit || ' applied)', f.registration, 'lease_buyout:' || f.id);
    UPDATE lease_contracts SET ended_at = now(), termination_status = 'BOUGHT_OUT' WHERE id = k.id;
    UPDATE fleet_aircraft SET ownership = 'OWNED', weekly_rate = 0, lease_deposit = 0,
      purchase_price = (q->>'discounted_value')::numeric,
      status = CASE WHEN f.status = 'DIVERTED' THEN 'DIVERTED' ELSE 'AVAILABLE' END WHERE id = f.id;
    RETURN f.id;
  ELSE
    RAISE EXCEPTION 'Unknown lease action';
  END IF;
END;
$function$;
