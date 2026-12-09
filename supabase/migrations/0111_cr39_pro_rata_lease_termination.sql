-- CR-39: Pro-rata refund of the unused prepaid lease week on early termination.
-- Atomic, replayable. Manual run on DEV and PROD.
-- 25% deposit penalty unchanged. Any started 24h counts as used (CEIL); only whole unused
-- days of the current paid week are refunded as LEASE_PAYMENT_REFUND (idempotent key).
BEGIN;

DO $$ DECLARE def text; BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
   WHERE conrelid = 'public.company_ledger'::regclass AND conname = 'company_ledger_entry_type_check';
  IF def IS NOT NULL AND position('''LEASE_PAYMENT_REFUND''' IN def) = 0 THEN
    ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
    EXECUTE 'ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check '
      || regexp_replace(def, '\]\)', ', ''LEASE_PAYMENT_REFUND''::text])');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.lease_termination_quote(p_aircraft_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE c companies%ROWTYPE; f fleet_aircraft%ROWTYPE; k lease_contracts%ROWTYPE; rate numeric; fee numeric; bal numeric;
  week_start timestamptz; used_days integer; remaining integer; rent_refund numeric;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 SELECT * INTO c FROM companies WHERE user_id=auth.uid() AND NOT is_personal FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Company required'; END IF;
 PERFORM process_due_obligations();
 SELECT * INTO f FROM fleet_aircraft WHERE id=p_aircraft_id AND company_id=c.id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
 IF f.ownership <> 'LEASED' THEN RAISE EXCEPTION 'Only leased aircraft can be terminated'; END IF;
 IF f.returned_at IS NOT NULL THEN RAISE EXCEPTION 'Aircraft already returned'; END IF;
 IF f.status <> 'AVAILABLE' OR EXISTS(SELECT 1 FROM flights WHERE aircraft_id=f.id AND status IN ('DISPATCHED','EN_ROUTE')) THEN RAISE EXCEPTION 'Complete or cancel active flights before terminating lease'; END IF;
 IF f.reserved_by IS NOT NULL AND f.reserved_until > now() THEN RAISE EXCEPTION 'Aircraft is currently reserved by a crew pilot'; END IF;
 SELECT * INTO k FROM lease_contracts WHERE aircraft_id=f.id AND company_id=c.id ORDER BY starts_at DESC LIMIT 1 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Lease contract not found'; END IF;
 IF k.ended_at IS NOT NULL THEN RAISE EXCEPTION 'Lease already terminated'; END IF;
 IF now() >= k.ends_at THEN RAISE EXCEPTION 'Contract expired: use the standard return for a full deposit refund'; END IF;
 SELECT lease_termination_penalty_rate INTO rate FROM operating_rules WHERE singleton;
 IF rate IS NULL THEN RAISE EXCEPTION 'Termination rules unavailable'; END IF;
 fee := round(f.lease_deposit * rate);
 -- Current paid week: [starts_at + (paid_weeks-1)·7d, +7d). Unpaid weeks refund nothing.
 IF k.paid_weeks >= 1 THEN
   week_start := k.starts_at + make_interval(days => (k.paid_weeks - 1) * 7);
   used_days := least(7, greatest(0, ceil(extract(epoch FROM (now() - week_start)) / 86400.0)::integer));
   remaining := greatest(0, 7 - used_days);
 ELSE remaining := 0; END IF;
 rent_refund := round(k.weekly_rate * remaining / 7.0, 2);
 bal := company_balance(c.id);
 RETURN jsonb_build_object('aircraft_id',f.id,'contract_id',k.id,'registration',f.registration,'deposit',f.lease_deposit,
   'penalty_rate',rate,'penalty',fee,'refund',f.lease_deposit-fee,'deposit_refund',f.lease_deposit-fee,
   'weekly_rate',k.weekly_rate,'remaining_days',remaining,'rent_refund',rent_refund,
   'net_refund',f.lease_deposit-fee+rent_refund,'balance_before',bal,'balance_after',bal+f.lease_deposit-fee+rent_refund);
END $$;
REVOKE ALL ON FUNCTION public.lease_termination_quote(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lease_termination_quote(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.terminate_lease_early(p_aircraft_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE q jsonb; c uuid; f fleet_aircraft%ROWTYPE; fee numeric; rent numeric;
BEGIN
 -- The quote synchronizes billing and holds the company, aircraft and contract locks until commit.
 q := public.lease_termination_quote(p_aircraft_id);
 SELECT * INTO f FROM fleet_aircraft WHERE id=p_aircraft_id;
 c := f.company_id; fee := (q->>'penalty')::numeric; rent := coalesce((q->>'rent_refund')::numeric, 0);
 PERFORM company_post(c,'LEASE_DEPOSIT_REFUND','COMPANY_CASH','LESSOR_DEPOSITS',f.lease_deposit,'Early termination deposit refund – '||f.registration,f.registration,'lease_refund:'||f.id);
 PERFORM company_post(c,'LEASE_TERMINATION_FEE','LESSOR_REVENUE','COMPANY_CASH',-fee,'Early lease termination fee – '||f.registration,f.registration,'lease_termination:'||f.id);
 IF rent > 0 THEN
   PERFORM company_post(c,'LEASE_PAYMENT_REFUND','COMPANY_CASH','LESSOR_REVENUE',rent,'Unused lease rent refund – '||f.registration||' · '||(q->>'remaining_days')||' unused days',f.registration,'lease_rent_refund:'||(q->>'contract_id'));
 END IF;
 UPDATE lease_contracts SET ended_at=now(),termination_status='TERMINATED' WHERE id=(q->>'contract_id')::uuid;
 UPDATE fleet_aircraft SET status='RETURNED',returned_at=now(),reserved_by=NULL,reserved_until=NULL WHERE id=f.id;
 RETURN q || jsonb_build_object('balance_after',company_balance(c));
END $$;
REVOKE ALL ON FUNCTION public.terminate_lease_early(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.terminate_lease_early(uuid) TO authenticated;

COMMIT;
