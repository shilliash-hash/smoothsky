-- 0138 · CR-54: kara za przekroczony przegląd (A/C/D) + publiczny Maintenance Bay (przeglądy gości w cudzym FBO)
-- Ręczna, powtarzalna migracja, jedna transakcja. Wymaga 0090, 0127, 0129, 0137 (uruchamiać w tej kolejności; po ewentualnym
-- ponownym uruchomieniu 0127 albo 0137 uruchom 0138 jeszcze raz: przywraca nadpisane funkcje, nic nie dubluje).
--
-- Co robi (decyzje D1–D9 zatwierdzone przez Maćka 2026-12-11):
--  A) Strefy na licznik A/C/D: OK → OVERDUE (do max(10 FH, 5 % interwału) po terminie, przegląd +25 %) → GROUNDED (dalej: tylko pusty
--     ferry, przegląd +50 %). Dispatch blokuje trigger enforce_maintenance_dispatch (ta sama reguła co MAJOR_DEFECT). Amnestia:
--     economy_config.mx_overdue_enforce_from (epoch, ustawiane na now()+7 dni przy pierwszym uruchomieniu), do tej chwili brak kar.
--  B) Zwrot leasingu (manage_lease 'return', terminate_lease_early): lessor potrąca najwyższy zaległy przegląd po cenie katalogowej
--     × (1 + lease_return_mx_admin_pct 0.5) jako LEASE_RETURN_CONDITION. Rezerwy pro rata: lease_return_mx_reserve_pct (domyślnie 0).
--  C) Sprzedaż brokerowi (cr48_ownership_terms_for): potrącenie 'overdue_deduction' tak samo × (1 + broker_overdue_mx_pct 0.5).
--  D) Publiczny bay: company_fobs.maintenance_level 1/2, upgrade_fob_module (140 000 SC), gość płaci cenę katalogową (bez rabatu baya,
--     +1 poziom lotnisk), właściciel FBO dostaje 20 % jako FBO_GUEST_REVENUE (reszta to sink), tabela fbo_guest_revenue.
--     Udział = 0 przy tym samym user_id, przeglądzie nienależnym (< mx_guest_min_due_pct interwału) i po limicie tygodniowym FBO/pary.
--  E) perform_maintenance: deterministyczny klucz idempotencji (fleet_aircraft.mx_seq), odrzucenie przeglądu, który nic by nie zmienił.
--
-- Nie dotyka: flight_quote, settle_flight, apply_flight_maintenance, ACARS, rozliczonych lotów, zamrożonych wycen, istniejących wpisów ledgera.
-- Uwaga SQL Editor: kotwice poniżej celowo nie zawierają frazy „I N T O” w literałach.

BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.maintenance_plan(uuid)') IS NULL OR to_regprocedure('public.mx_quote_at(uuid,text,integer,text,text)') IS NULL THEN
    RAISE EXCEPTION 'CR54: run 0137 first'; END IF;
END $$;

-- 0) economy_config (ON CONFLICT DO NOTHING: ręczne zmiany admina zostają) ----------------------------------------------------
INSERT INTO public.economy_config(key, value, description) VALUES
 ('mx_overdue_grace_hours',        '10',    'CR-54: overdue grace window after a check interval = max(this, pct × interval) FH'),
 ('mx_overdue_grace_pct',          '0.05',  'CR-54: overdue grace window as a share of the check interval'),
 ('mx_overdue_surcharge_pct',      '0.25',  'CR-54: check price surcharge while OVERDUE (inside the grace window)'),
 ('mx_grounded_surcharge_pct',     '0.5',   'CR-54: check price surcharge while GROUNDED (past the grace window; ferry-only dispatch)'),
 ('lease_return_mx_admin_pct',     '0.5',   'CR-54: lessor admin markup on the highest overdue check at lease return (catalogue price × (1 + pct))'),
 ('lease_return_mx_reserve_pct',   '0',     'CR-54: optional pro-rata maintenance reserves charged at lease return (share of used C/D value; 0 = off)'),
 ('broker_overdue_mx_pct',         '0.5',   'CR-54: broker buyback deduction for an overdue check = catalogue price × (1 + pct)'),
 ('mx_guest_price_factor',         '1',     'CR-54: guest price in a public Maintenance Bay = catalogue price × this (no bay discount)'),
 ('mx_guest_owner_share',          '0.2',   'CR-54: share of a guest check price paid to the FBO owner (the rest is a sink)'),
 ('mx_guest_min_due_pct',          '0.5',   'CR-54: a guest check earns the owner a share only when the counter is at least this share of the interval'),
 ('mx_guest_weekly_cap_per_fbo',   '150000','CR-54: max owner share per FBO over a rolling 7 days (SC)'),
 ('mx_guest_weekly_cap_per_pair',  '60000', 'CR-54: max owner share per owner/guest player pair over a rolling 7 days (SC)'),
 ('fob_maintenance_l2_setup',      '140000','CR-54/CR-45: one-off cost of upgrading a Maintenance Bay to L2 (public)')
ON CONFLICT (key) DO NOTHING;
INSERT INTO public.economy_config(key, value, description)
VALUES ('mx_overdue_enforce_from', to_jsonb(floor(extract(epoch FROM now() + interval '7 days'))::bigint),
        'CR-54: unix time from which overdue grounding, surcharges and lessor/broker deductions apply (amnesty)')
ON CONFLICT (key) DO NOTHING;

-- 1) Schemat ------------------------------------------------------------------------------------------------------------------
ALTER TABLE public.fleet_aircraft ADD COLUMN IF NOT EXISTS mx_seq integer NOT NULL DEFAULT 0;
ALTER TABLE public.company_fobs   ADD COLUMN IF NOT EXISTS maintenance_level smallint NOT NULL DEFAULT 1;
DO $$ BEGIN
  ALTER TABLE public.company_fobs ADD CONSTRAINT company_fobs_maintenance_level_chk CHECK (maintenance_level BETWEEN 1 AND 2);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS idx_company_fobs_cr54_public_bay ON public.company_fobs(airport_icao)
  WHERE closed_at IS NULL AND has_maintenance_bay AND maintenance_level >= 2 AND decommission_requested_at IS NULL AND decommission_effective_at IS NULL;

CREATE TABLE IF NOT EXISTS public.fbo_guest_revenue (
  id bigserial PRIMARY KEY,
  fob_id uuid NOT NULL, owner_company_id uuid NOT NULL, owner_user_id uuid NOT NULL,
  guest_company_id uuid NOT NULL, guest_user_id uuid NOT NULL, aircraft_id uuid NOT NULL,
  kind text NOT NULL DEFAULT 'MRO' CHECK (kind = 'MRO'),
  check_kind text NOT NULL CHECK (check_kind IN ('A','C','D')),
  base_amount numeric(14,2) NOT NULL, commission numeric(14,2) NOT NULL, sink_amount numeric(14,2) NOT NULL,
  ref text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fbo_guest_revenue_fob ON public.fbo_guest_revenue(fob_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fbo_guest_revenue_pair ON public.fbo_guest_revenue(owner_user_id, guest_user_id, created_at DESC);
ALTER TABLE public.fbo_guest_revenue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.fbo_guest_revenue FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.fbo_guest_revenue_id_seq FROM PUBLIC, anon, authenticated;

DO $$
DECLARE d text; vals text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint WHERE conname = 'company_ledger_entry_type_check';
  IF d IS NULL THEN RAISE EXCEPTION 'CR54: company_ledger_entry_type_check not found'; END IF;
  SELECT array_agg(DISTINCT m[1]) INTO vals
    FROM regexp_matches(substr(d, position('ANY' IN d) + 3), '([A-Z][A-Z0-9_]+)', 'g') m WHERE m[1] <> 'ARRAY';
  IF vals @> ARRAY['LEASE_RETURN_CONDITION','FBO_GUEST_REVENUE','FOB_MODULE_UPGRADE'] THEN RETURN; END IF;
  vals := ARRAY(SELECT DISTINCT x FROM unnest(vals || ARRAY['LEASE_RETURN_CONDITION','FBO_GUEST_REVENUE','FOB_MODULE_UPGRADE']) x ORDER BY 1);
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))',
                 '{' || array_to_string(vals, ',') || '}');
END $$;

-- 2) Strefy przekroczenia (jedno źródło prawdy dla triggera, wyceny, zwrotu leasingu i brokera) -------------------------------
CREATE OR REPLACE FUNCTION public.mx_overdue_active() RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT now() >= to_timestamp(mx_cfg('mx_overdue_enforce_from', 0)) $$;

CREATE OR REPLACE FUNCTION public.mx_overdue_state(a fleet_aircraft) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE k text; iv numeric; h numeric; gr numeric; ov numeric; z text; res jsonb := '{}'::jsonb;
        req text; grd text; act boolean := mx_overdue_active(); any_over boolean := false; any_ground boolean := false;
BEGIN
  IF a.ownership = 'RENTAL' THEN
    RETURN jsonb_build_object('active', act, 'overdue', false, 'grounded', false, 'required', NULL::text, 'grounded_kind', NULL::text);
  END IF;
  FOREACH k IN ARRAY ARRAY['A','C','D'] LOOP
    iv := mx_cfg('maintenance_' || lower(k) || '_check_interval_hours', CASE k WHEN 'A' THEN 100 WHEN 'C' THEN 600 ELSE 2400 END);
    h  := CASE k WHEN 'A' THEN a.hours_since_a_check WHEN 'C' THEN a.hours_since_c_check ELSE a.hours_since_d_check END;
    gr := greatest(mx_cfg('mx_overdue_grace_hours', 10), iv * mx_cfg('mx_overdue_grace_pct', 0.05));
    ov := h - iv;
    z  := CASE WHEN ov <= 0 THEN 'OK' WHEN ov <= gr THEN 'OVERDUE' ELSE 'GROUNDED' END;
    res := res || jsonb_build_object(k, jsonb_build_object('over', round(greatest(ov, 0), 1), 'grace', gr, 'zone', z));
    IF z <> 'OK' THEN any_over := true; req := k; END IF;       -- kolejność A, C, D: ostatni niezerowy = najwyższy rangą
    IF z = 'GROUNDED' THEN any_ground := true; grd := k; END IF;
  END LOOP;
  RETURN res || jsonb_build_object('active', act, 'overdue', any_over, 'grounded', act AND any_ground,
                                   'required', req, 'grounded_kind', CASE WHEN act THEN grd END);
END $$;

-- dopłata za wykonanie przeglądu danego rodzaju: wg strefy jego WŁASNEGO licznika (0 przed końcem amnestii)
CREATE OR REPLACE FUNCTION public.mx_overdue_surcharge(a fleet_aircraft, p_kind text) RETURNS numeric
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE z text;
BEGIN
  IF p_kind NOT IN ('A','C','D') OR a.ownership = 'RENTAL' OR NOT mx_overdue_active() THEN RETURN 0; END IF;
  z := mx_overdue_state(a) -> p_kind ->> 'zone';
  RETURN CASE z WHEN 'OVERDUE' THEN mx_cfg('mx_overdue_surcharge_pct', 0.25) WHEN 'GROUNDED' THEN mx_cfg('mx_grounded_surcharge_pct', 0.5) ELSE 0 END;
END $$;

-- 3) Publiczny bay ------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mx_bay_is_public(b company_fobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT b.closed_at IS NULL AND b.has_maintenance_bay AND b.maintenance_level >= 2
     AND b.decommission_requested_at IS NULL AND b.decommission_effective_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM companies c WHERE c.id = b.company_id
                      AND c.vacation_starts_at IS NOT NULL AND coalesce(c.vacation_ends_at, 'infinity'::timestamptz) > now()) $$;

CREATE OR REPLACE FUNCTION public.mx_public_bays(p_icao text, p_guest uuid)
RETURNS TABLE(fob_id uuid, company_id uuid, company_name text)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT b.id, b.company_id, c.name
    FROM company_fobs b JOIN companies c ON c.id = b.company_id
   WHERE b.airport_icao = p_icao AND b.company_id <> p_guest AND b.closed_at IS NULL AND b.has_maintenance_bay
     AND mx_bay_is_public(b)
   ORDER BY b.created_at, b.id LIMIT 5 $$;

-- 4) Jedna formuła wyceny (rozszerzenie mx_quote_at z 0137 o dopłatę i bay gościa) --------------------------------------------
CREATE OR REPLACE FUNCTION public.mx_quote_ex(p_company uuid, p_ownership text, p_tier int, p_kind text, p_icao text,
                                              p_surcharge numeric DEFAULT 0, p_host_fob uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE bay boolean; guest boolean := p_host_fob IS NOT NULL; host company_fobs%ROWTYPE; lvl int; need int; base numeric; cost numeric; sur numeric := greatest(coalesce(p_surcharge, 0), 0);
BEGIN
  IF guest THEN
    IF p_kind NOT IN ('A','C','D') THEN RAISE EXCEPTION 'A public bay services A, C and D checks only'; END IF;
    SELECT * INTO host FROM company_fobs WHERE id = p_host_fob;
    IF NOT FOUND OR host.airport_icao IS DISTINCT FROM p_icao OR host.company_id = p_company OR NOT mx_bay_is_public(host) THEN
      RAISE EXCEPTION 'Public Maintenance Bay not available here'; END IF;
    bay := true;
  ELSE
    bay := EXISTS(SELECT 1 FROM company_fobs WHERE company_id = p_company AND airport_icao = p_icao AND closed_at IS NULL
                    AND (decommission_effective_at IS NULL OR decommission_effective_at > now()) AND has_maintenance_bay);
  END IF;
  lvl := least(7, coalesce((SELECT size FROM airports WHERE icao = p_icao), 1) + CASE WHEN bay THEN 1 ELSE 0 END);
  need := CASE p_kind WHEN 'A' THEN 2 WHEN 'C' THEN 4 WHEN 'D' THEN 6 ELSE 1 END;
  base := CASE p_kind WHEN 'C' THEN mx_tier_cost('maintenance_c_check_by_tier', p_tier)
                      WHEN 'D' THEN mx_tier_cost('maintenance_d_check_by_tier', p_tier)
                      ELSE mx_tier_cost('maintenance_a_check_by_tier', p_tier) END;
  IF p_kind = 'MECHANIC' THEN base := base * mx_cfg('maintenance_fly_in_mechanic_multiplier', 2); END IF;
  cost := round(base
          * CASE WHEN bay AND NOT guest THEN 1 - CASE WHEN p_ownership = 'OWNED'
                   THEN mx_cfg('maintenance_fbo_bay_discount_owned', mx_cfg('maintenance_fbo_bay_discount', 0.35))
                   ELSE mx_cfg('maintenance_fbo_bay_discount_leased', 0.15) END ELSE 1 END
          * (1 + sur)
          * CASE WHEN guest THEN mx_cfg('mx_guest_price_factor', 1) ELSE 1 END, 2);
  RETURN jsonb_build_object('kind', p_kind, 'airport_level', lvl, 'required_level', need, 'available', lvl >= need,
                            'fbo_bay', bay AND NOT guest, 'base_cost', base, 'cost', cost,
                            'surcharge_pct', sur, 'guest_bay', guest, 'host_fob', p_host_fob);
END $$;
REVOKE ALL ON FUNCTION public.mx_quote_ex(uuid, text, int, text, text, numeric, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mx_quote_ex(uuid, text, int, text, text, numeric, uuid) TO service_role;

-- mx_quote_at (0137) zostaje jako cienki wrapper: brak dopłaty, własny bay
CREATE OR REPLACE FUNCTION public.mx_quote_at(p_company uuid, p_ownership text, p_tier int, p_kind text, p_icao text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT mx_quote_ex(p_company, p_ownership, p_tier, p_kind, p_icao, 0, NULL) $$;
REVOKE ALL ON FUNCTION public.mx_quote_at(uuid, text, int, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mx_quote_at(uuid, text, int, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.mx_aircraft_quote(a fleet_aircraft, p_kind text, p_host uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE tier int; sur numeric; q jsonb;
BEGIN
  SELECT t.tier INTO tier FROM aircraft_types t WHERE t.id = a.aircraft_type_id;
  sur := mx_overdue_surcharge(a, p_kind);
  q := mx_quote_ex(a.company_id, a.ownership, tier, p_kind, a.location_icao, sur, p_host);
  RETURN q || jsonb_build_object('zone', CASE WHEN p_kind IN ('A','C','D') THEN mx_overdue_state(a) -> p_kind ->> 'zone' END);
END $$;
REVOKE ALL ON FUNCTION public.mx_aircraft_quote(fleet_aircraft, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mx_aircraft_quote(fleet_aircraft, text, uuid) TO service_role;

-- maintenance_quote: te same klucze co dotąd (+ surcharge_pct, zone, guest_bay, guest_bays). Znaczniki CR46/CR48/CR53 zostają.
CREATE OR REPLACE FUNCTION public.maintenance_quote(p_aircraft uuid, p_kind text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE a fleet_aircraft%ROWTYPE; q jsonb; bays jsonb;
BEGIN
 SELECT f.* INTO a FROM fleet_aircraft f JOIN companies c ON c.id = f.company_id WHERE f.id = p_aircraft AND c.user_id = auth.uid() AND f.returned_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
 IF a.ownership = 'RENTAL' THEN RAISE EXCEPTION 'Spot Rental aircraft are maintained by the rental operator'; END IF;
 IF p_kind NOT IN ('A','C','D','MECHANIC') THEN RAISE EXCEPTION 'Unknown maintenance kind'; END IF;
 /*CR46:bay*/ /*CR48:bay*/ -- formula: mx_quote_ex (0137/0138)
 q := mx_aircraft_quote(a, p_kind, NULL);/*CR53:quote*//*CR54:quote*/
 IF p_kind IN ('A','C','D') THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('fob_id', pb.fob_id, 'company', pb.company_name,
            'quote', mx_aircraft_quote(a, p_kind, pb.fob_id)) ORDER BY pb.company_name), '[]'::jsonb)
     FROM mx_public_bays(a.location_icao, a.company_id) pb INTO bays;
   q := q || jsonb_build_object('guest_bays', bays);
 END IF;
 RETURN q;
END $$;
REVOKE ALL ON FUNCTION public.maintenance_quote(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.maintenance_quote(uuid, text) TO authenticated, service_role;

-- 5) Wykonanie przeglądu: własne lotnisko / własny bay (p_host NULL) albo publiczny bay gościa --------------------------------
CREATE OR REPLACE FUNCTION public.mx_perform(p_aircraft uuid, p_kind text, p_host uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a fleet_aircraft%ROWTYPE; host company_fobs%ROWTYPE; oc companies%ROWTYPE; gc companies%ROWTYPE;
        q jsonb; cost numeric; label text; h numeric; iv numeric; k text; share numeric := 0; used_fob numeric; used_pair numeric; desc_ text; old_claims text;
BEGIN
 SELECT f.* INTO a FROM fleet_aircraft f JOIN companies co ON co.id = f.company_id
  WHERE f.id = p_aircraft AND co.user_id = auth.uid() AND f.returned_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
 IF a.ownership = 'RENTAL' THEN RAISE EXCEPTION 'Spot Rental aircraft are maintained by the rental operator'; END IF;
 IF p_kind NOT IN ('A','C','D','MECHANIC') THEN RAISE EXCEPTION 'Unknown maintenance kind'; END IF;
 IF p_host IS NOT NULL THEN
   IF p_kind NOT IN ('A','C','D') THEN RAISE EXCEPTION 'A public bay services A, C and D checks only'; END IF;
   SELECT * INTO host FROM company_fobs WHERE id = p_host;
   IF NOT FOUND THEN RAISE EXCEPTION 'Public Maintenance Bay not available here'; END IF;
   -- kolejność blokad: obie firmy rosnąco po id (brak deadlocka przy wzajemnych przeglądach), potem samolot, potem FBO gospodarza
   PERFORM 1 FROM companies WHERE id IN (a.company_id, host.company_id) ORDER BY id FOR UPDATE;
   SELECT * INTO host FROM company_fobs WHERE id = p_host FOR SHARE;
   SELECT * INTO oc FROM companies WHERE id = host.company_id;
 ELSE
   PERFORM 1 FROM companies WHERE id = a.company_id FOR UPDATE;
 END IF;
 SELECT * INTO a FROM fleet_aircraft WHERE id = p_aircraft FOR UPDATE;
 SELECT * INTO gc FROM companies WHERE id = a.company_id;
 IF a.status <> 'AVAILABLE' THEN RAISE EXCEPTION 'Aircraft must be on the ground and idle'; END IF;

 h := CASE p_kind WHEN 'A' THEN a.hours_since_a_check WHEN 'C' THEN a.hours_since_c_check WHEN 'D' THEN a.hours_since_d_check END;
 IF p_kind = 'MECHANIC' THEN
   IF a.maintenance_status = 'OPERATIONAL' THEN RAISE EXCEPTION 'No open defect to repair'; END IF;
 ELSIF h = 0 AND a.maintenance_status = 'OPERATIONAL' THEN
   RAISE EXCEPTION '%-Check was just completed: fly some hours before the next one', p_kind;
 END IF;

 q := mx_aircraft_quote(a, p_kind, p_host);
 IF NOT (q->>'available')::boolean THEN RAISE EXCEPTION '%-Check needs airport level % (here %)', p_kind, q->>'required_level', q->>'airport_level'; END IF;
 cost := (q->>'cost')::numeric;
 IF company_balance(a.company_id) < cost THEN RAISE EXCEPTION 'Insufficient Smooth Coins'; END IF;
 label := CASE p_kind WHEN 'MECHANIC' THEN 'Fly-in Mechanic repair' ELSE p_kind || '-Check' END;
 desc_ := label || ' – ' || a.registration || ' at ' || a.location_icao
          || CASE WHEN p_host IS NOT NULL THEN ' (guest bay · ' || oc.name || ')' WHEN (q->>'fbo_bay')::boolean THEN ' (FBO Maintenance Bay)' ELSE '' END
          || CASE WHEN (q->>'surcharge_pct')::numeric > 0 THEN ' · overdue +' || round((q->>'surcharge_pct')::numeric * 100) || '%' ELSE '' END;
 IF cost > 0 THEN
   PERFORM company_post(a.company_id, 'MAINTENANCE', 'MAINTENANCE_EXPENSE', 'COMPANY_CASH', -cost, desc_, a.registration,
                        'mx:' || a.id || ':' || p_kind || ':' || a.mx_seq);
 END IF;

 IF p_host IS NOT NULL THEN
   k := lower(p_kind);
   iv := mx_cfg('maintenance_' || k || '_check_interval_hours', CASE p_kind WHEN 'A' THEN 100 WHEN 'C' THEN 600 ELSE 2400 END);
   IF oc.user_id <> gc.user_id AND h >= mx_cfg('mx_guest_min_due_pct', 0.5) * iv THEN
     share := round(cost * mx_cfg('mx_guest_owner_share', 0.2), 2);
     SELECT coalesce(sum(commission), 0) INTO used_fob  FROM fbo_guest_revenue WHERE fob_id = host.id AND created_at > now() - interval '7 days';
     SELECT coalesce(sum(commission), 0) INTO used_pair FROM fbo_guest_revenue
      WHERE owner_user_id = oc.user_id AND guest_user_id = gc.user_id AND created_at > now() - interval '7 days';
     share := greatest(0, least(share, mx_cfg('mx_guest_weekly_cap_per_fbo', 150000) - used_fob, mx_cfg('mx_guest_weekly_cap_per_pair', 60000) - used_pair));
   END IF;
   INSERT INTO fbo_guest_revenue(fob_id, owner_company_id, owner_user_id, guest_company_id, guest_user_id, aircraft_id, check_kind,
                                 base_amount, commission, sink_amount, ref)
   VALUES (host.id, oc.id, oc.user_id, gc.id, gc.user_id, a.id, p_kind, cost, share, cost - share, 'mx_guest:' || a.id || ':' || p_kind || ':' || a.mx_seq);
   IF share > 0 THEN
     -- company_balance() only sees the caller's own company, so the host is posted as its owner (same pattern as coop_post, CR-32)
     old_claims := act_as(oc.user_id);
     PERFORM company_post(oc.id, 'FBO_GUEST_REVENUE', 'COMPANY_CASH', 'FBO_REVENUE', share,
                          'Guest ' || label || ' – ' || a.registration || ' at ' || host.airport_icao, a.registration,
                          'mx_guest:' || a.id || ':' || p_kind || ':' || a.mx_seq);
     PERFORM set_config('request.jwt.claims', old_claims, true);
   END IF;
 END IF;

 UPDATE fleet_aircraft SET maintenance_status = 'OPERATIONAL', defect_hours = 0, mx_seq = mx_seq + 1,
  reliability_pct = CASE p_kind WHEN 'A' THEN least(100, reliability_pct + 10) WHEN 'C' THEN greatest(reliability_pct, 95) WHEN 'D' THEN 100 ELSE greatest(reliability_pct, 50) END,
  hours_since_a_check = CASE WHEN p_kind IN ('A','C','D') THEN 0 ELSE hours_since_a_check END,
  hours_since_c_check = CASE WHEN p_kind IN ('C','D') THEN 0 ELSE hours_since_c_check END,
  hours_since_d_check = CASE WHEN p_kind = 'D' THEN 0 ELSE hours_since_d_check END
 WHERE id = a.id;
 RETURN q || jsonb_build_object('owner_share', share);
END $$;
REVOKE ALL ON FUNCTION public.mx_perform(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mx_perform(uuid, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.perform_maintenance(p_aircraft uuid, p_kind text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$ SELECT mx_perform(p_aircraft, p_kind, NULL) $$;
REVOKE ALL ON FUNCTION public.perform_maintenance(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.perform_maintenance(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.perform_maintenance_guest(p_aircraft uuid, p_kind text, p_host_fob uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN p_host_fob IS NULL THEN NULL ELSE mx_perform(p_aircraft, p_kind, p_host_fob) END $$;
REVOKE ALL ON FUNCTION public.perform_maintenance_guest(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.perform_maintenance_guest(uuid, text, uuid) TO authenticated, service_role;

-- 6) Dispatch: GROUNDED = tylko pusty ferry (reguła MAJOR_DEFECT z 0090 bez zmian) ----------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_maintenance_dispatch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a fleet_aircraft%ROWTYPE; o jsonb; payload boolean;
BEGIN
 SELECT * INTO a FROM fleet_aircraft WHERE id = NEW.aircraft_id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF a.maintenance_status = 'AOG' THEN RAISE EXCEPTION 'Aircraft is AOG — repair it (local check or Fly-in Mechanic) before dispatch'; END IF;
 payload := coalesce(NEW.passengers, 0) > 0 OR coalesce((NEW.estimate->>'cargo_kg')::numeric, 0) > 0;
 IF a.maintenance_status = 'MAJOR_DEFECT' AND payload THEN
  RAISE EXCEPTION 'Major defect — only an empty ferry flight to a maintenance airport is allowed'; END IF;
 IF payload AND a.ownership <> 'RENTAL' THEN   /*CR54:grounded*/
  o := mx_overdue_state(a);
  IF (o->>'grounded')::boolean THEN
   RAISE EXCEPTION '%-Check overdue by % FH — ferry permit only (empty flight to a maintenance airport)', o->>'grounded_kind', o->(o->>'grounded_kind')->>'over'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.enforce_maintenance_dispatch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_maintenance_dispatch() TO service_role;

-- 7) Zwrot leasingu i sprzedaż brokerowi ------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mx_overdue_catalog_cost(a fleet_aircraft, p_kind text) RETURNS numeric
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT CASE p_kind WHEN 'A' THEN mx_tier_cost('maintenance_a_check_by_tier', t.tier)
                     WHEN 'C' THEN mx_tier_cost('maintenance_c_check_by_tier', t.tier)
                     WHEN 'D' THEN mx_tier_cost('maintenance_d_check_by_tier', t.tier) END
    FROM aircraft_types t WHERE t.id = a.aircraft_type_id $$;

CREATE OR REPLACE FUNCTION public.lease_return_charge(f fleet_aircraft) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE o jsonb; kind text; overdue numeric := 0; reserve numeric := 0; ic numeric; id_ numeric; rp numeric := mx_cfg('lease_return_mx_reserve_pct', 0);
BEGIN
  IF f.ownership <> 'LEASED' OR NOT mx_overdue_active() THEN
    RETURN jsonb_build_object('amount', 0, 'overdue_kind', NULL::text, 'overdue_amount', 0, 'reserve_amount', 0);
  END IF;
  o := mx_overdue_state(f);
  IF (o->>'overdue')::boolean THEN
    kind := o->>'required';
    overdue := round(mx_overdue_catalog_cost(f, kind) * (1 + mx_cfg('lease_return_mx_admin_pct', 0.5)), 2);
  END IF;
  IF rp > 0 THEN
    ic := mx_cfg('maintenance_c_check_interval_hours', 600); id_ := mx_cfg('maintenance_d_check_interval_hours', 2400);
    reserve := round(rp * (least(1, f.hours_since_c_check / ic) * mx_overdue_catalog_cost(f, 'C')
                         + least(1, f.hours_since_d_check / id_) * mx_overdue_catalog_cost(f, 'D')), 2);
  END IF;
  RETURN jsonb_build_object('amount', overdue + reserve, 'overdue_kind', kind, 'overdue_amount', overdue, 'reserve_amount', reserve);
END $$;
REVOKE ALL ON FUNCTION public.lease_return_charge(fleet_aircraft) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lease_return_charge(fleet_aircraft) TO service_role;

CREATE OR REPLACE FUNCTION pg_temp.cr54_patch(p_fn text, p_marker text, p_old text, p_new text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef(p_fn::regprocedure);
  IF position('/*CR54:' || p_marker || '*/' IN d) > 0 THEN RETURN; END IF;
  IF position(p_old IN d) = 0 THEN RAISE EXCEPTION 'CR54: anchor % not found in %', p_marker, p_fn; END IF;
  IF position(p_old IN substr(d, position(p_old IN d) + length(p_old))) > 0 THEN RAISE EXCEPTION 'CR54: anchor % is not unique in %', p_marker, p_fn; END IF;
  EXECUTE replace(d, p_old, p_new || '/*CR54:' || p_marker || '*/');
END $$;

-- 7a) Zwrot po wygaśnięciu umowy
SELECT pg_temp.cr54_patch('public.manage_lease(uuid,text,integer)', 'return',
  $a$    UPDATE fleet_aircraft SET returned_at = now(), status = 'RETURNED' WHERE id = f.id;$a$,
  $a$    IF (lease_return_charge(f)->>'amount')::numeric > 0 THEN
      PERFORM company_post(c.id, 'LEASE_RETURN_CONDITION', 'LESSOR_REVENUE', 'COMPANY_CASH', -(lease_return_charge(f)->>'amount')::numeric,
        'Lessor return condition – ' || f.registration || ' (' || coalesce(lease_return_charge(f)->>'overdue_kind', 'reserves') || ')', f.registration, 'lease_return_mx:' || f.id);
    END IF;
    UPDATE fleet_aircraft SET returned_at = now(), status = 'RETURNED' WHERE id = f.id;$a$);
-- 7b) Wcześniejsze zakończenie: wykonanie i wycena
SELECT pg_temp.cr54_patch('public.terminate_lease_early(uuid)', 'terminate',
  $a$ IF rent > 0 THEN$a$,
  $a$ IF (lease_return_charge(f)->>'amount')::numeric > 0 THEN
   PERFORM company_post(c,'LEASE_RETURN_CONDITION','LESSOR_REVENUE','COMPANY_CASH',-(lease_return_charge(f)->>'amount')::numeric,
     'Lessor return condition – '||f.registration||' ('||coalesce(lease_return_charge(f)->>'overdue_kind','reserves')||')',f.registration,'lease_return_mx:'||f.id);
 END IF;
 IF rent > 0 THEN$a$);
SELECT pg_temp.cr54_patch('public.lease_termination_quote(uuid)', 'quote',
  $a$'net_refund',f.lease_deposit-fee+rent_refund,'balance_before',bal,'balance_after',bal+f.lease_deposit-fee+rent_refund);$a$,
  $a$'return_condition',(lease_return_charge(f)->>'amount')::numeric,'return_condition_detail',lease_return_charge(f),
   'net_refund',f.lease_deposit-fee+rent_refund-(lease_return_charge(f)->>'amount')::numeric,'balance_before',bal,
   'balance_after',bal+f.lease_deposit-fee+rent_refund-(lease_return_charge(f)->>'amount')::numeric);$a$);

-- 7c) Broker (OWNED): potrącenie za zaległy przegląd; LEASED: informacja 'return_condition' dla panelu własności
CREATE OR REPLACE FUNCTION public.cr48_ownership_terms_for(f fleet_aircraft) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE t aircraft_types%ROWTYPE; market numeric; book numeric; factor numeric; c_ok boolean; d_ok boolean;
        eligible timestamptz; blocked text; offer numeric; ded numeric := 0; dkind text; o jsonb;
BEGIN
  SELECT * INTO t FROM aircraft_types WHERE id = f.aircraft_type_id;
  IF f.ownership <> 'OWNED' THEN
    RETURN jsonb_build_object('ownership', f.ownership,
      'lease_hull_insurance_pct', CASE WHEN f.ownership = 'LEASED' THEN economy_number_or('lease_hull_insurance_pct', 0.04) ELSE 0 END,
      'bay_discount', CASE WHEN f.ownership = 'LEASED' THEN economy_number_or('maintenance_fbo_bay_discount_leased', 0.15) ELSE 0 END,
      'return_condition', CASE WHEN f.ownership = 'LEASED' THEN lease_return_charge(f) END);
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
  offer := round(least(market, book) * factor, 2);
  IF mx_overdue_active() THEN   /*CR54:broker*/
    o := mx_overdue_state(f);
    IF (o->>'overdue')::boolean THEN
      dkind := o->>'required';
      ded := round(mx_overdue_catalog_cost(f, dkind) * (1 + mx_cfg('broker_overdue_mx_pct', 0.5)), 2);
    END IF;
  END IF;
  blocked := CASE
    WHEN f.returned_at IS NOT NULL THEN 'Aircraft is no longer in the fleet'
    WHEN (SELECT is_personal FROM companies WHERE id = f.company_id) THEN 'Personal aircraft are sold on the Used Market'
    WHEN now() < eligible THEN 'Broker buyback opens ' || to_char(eligible AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC'
    WHEN f.status <> 'AVAILABLE' THEN 'Aircraft must be available (not flying, diverted or listed for sale)'
    WHEN f.maintenance_status IN ('AOG', 'MAJOR_DEFECT') THEN 'Repair the aircraft before selling it'
    WHEN f.reserved_until IS NOT NULL AND f.reserved_until > now() THEN 'Aircraft is reserved by a pilot'
    WHEN EXISTS (SELECT 1 FROM flights WHERE aircraft_id = f.id AND status IN ('DISPATCHED', 'EN_ROUTE', 'DIVERTED')) THEN 'Complete or cancel the active flight first'
    WHEN ded > 0 AND offer - ded <= 0 THEN 'The overdue ' || dkind || '-check deduction exceeds the offer: service the aircraft first'
  END;
  RETURN jsonb_build_object('ownership', 'OWNED',
    'market_value', market, 'book_value', book, 'acquired_at', f.acquired_at,
    'buyback_factor', factor, 'c_check_current', c_ok, 'd_check_current', d_ok,
    'buyback_payout', greatest(0, offer - ded), 'buyback_offer_before_deductions', offer,
    'overdue_deduction', ded, 'overdue_kind', dkind,
    'buyback_eligible_at', eligible, 'buyback_blocked', blocked,
    'retrofit_at', f.retrofit_at, 'retrofit_cost', aircraft_retrofit_cost(t.id),
    'retrofit_fuel_discount', economy_number_or('owned_retrofit_fuel_discount', 0.04),
    'bay_discount', economy_number_or('maintenance_fbo_bay_discount_owned', economy_number_or('maintenance_fbo_bay_discount', 0.35)),
    'nickname', f.nickname);
END $$;

-- 8) Upgrade baya do L2 (publiczny) + przychód od gości ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upgrade_fob_module(p_base uuid, p_module text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; b company_fobs%ROWTYPE; cost numeric := mx_cfg('fob_maintenance_l2_setup', 140000); bal numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT * INTO c FROM companies WHERE user_id = auth.uid() AND NOT is_personal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No company'; END IF;
  PERFORM process_due_obligations(); PERFORM assert_company_investment();
  IF p_module IS DISTINCT FROM 'maintenance' THEN RAISE EXCEPTION 'Only the Maintenance Bay has an L2 upgrade'; END IF;
  SELECT * INTO b FROM company_fobs WHERE id = p_base AND company_id = c.id AND closed_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Base not found'; END IF;
  IF b.decommission_requested_at IS NOT NULL THEN RAISE EXCEPTION 'This base is being decommissioned'; END IF;
  IF NOT b.has_maintenance_bay THEN RAISE EXCEPTION 'Install the Maintenance Bay first'; END IF;
  IF b.maintenance_level >= 2 THEN RAISE EXCEPTION 'Maintenance Bay is already L2'; END IF;
  IF company_balance(c.id) < cost THEN RAISE EXCEPTION 'Insufficient Smooth Coins'; END IF;
  bal := company_post(c.id, 'FOB_MODULE_UPGRADE', 'FOB_EXPENSE', 'COMPANY_CASH', -cost,
                      'Maintenance Bay L2 (public) · ' || b.airport_icao, b.id::text, 'fob_upgrade:' || b.id || ':maintenance:2');
  UPDATE company_fobs SET maintenance_level = 2 WHERE id = b.id;
  RETURN jsonb_build_object('fob_id', b.id, 'level', 2, 'cost', cost, 'balance_after', bal);
END $$;
REVOKE ALL ON FUNCTION public.upgrade_fob_module(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upgrade_fob_module(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fbo_guest_revenue_summary(p_base uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE b company_fobs%ROWTYPE;
BEGIN
  SELECT f.* INTO b FROM company_fobs f JOIN companies c ON c.id = f.company_id WHERE f.id = p_base AND c.user_id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Base not found'; END IF;
  RETURN jsonb_build_object('fob_id', b.id, 'level', b.maintenance_level, 'public', mx_bay_is_public(b),
    'share_pct', mx_cfg('mx_guest_owner_share', 0.2), 'weekly_cap', mx_cfg('mx_guest_weekly_cap_per_fbo', 150000),
    'd7',  (SELECT jsonb_build_object('checks', count(*), 'commission', coalesce(sum(commission), 0)) FROM fbo_guest_revenue WHERE fob_id = b.id AND created_at > now() - interval '7 days'),
    'd30', (SELECT jsonb_build_object('checks', count(*), 'commission', coalesce(sum(commission), 0)) FROM fbo_guest_revenue WHERE fob_id = b.id AND created_at > now() - interval '30 days'));
END $$;
REVOKE ALL ON FUNCTION public.fbo_guest_revenue_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fbo_guest_revenue_summary(uuid) TO authenticated, service_role;

-- 9) maintenance_plan (0137) + strefy przekroczenia i publiczne baye gości przy HERE / NEXT ---------------------------------------
CREATE OR REPLACE FUNCTION public.maintenance_plan(p_aircraft uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  a fleet_aircraft%ROWTYPE; t aircraft_types%ROWTYPE; c companies%ROWTYPE; nf flights%ROWTYPE;
  ia numeric := mx_cfg('maintenance_a_check_interval_hours', 100);
  ic numeric := mx_cfg('maintenance_c_check_interval_hours', 600);
  id_ numeric := mx_cfg('maintenance_d_check_interval_hours', 2400);
  wh numeric := mx_cfg('maintenance_due_warn_hours', 5);
  wp numeric := mx_cfg('maintenance_due_warn_pct', 0.05);
  ra numeric; rc numeric; rd numeric; wa numeric; wc numeric; wd numeric;
  kind text; rem numeric; leg numeric := 0; places jsonb := '[]'::jsonb; r record; sur numeric := 0; gb jsonb;
BEGIN
  SELECT f.* INTO a FROM fleet_aircraft f JOIN companies co ON co.id = f.company_id
   WHERE f.id = p_aircraft AND co.user_id = auth.uid() AND f.returned_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  IF a.ownership = 'RENTAL' THEN RAISE EXCEPTION 'Spot Rental aircraft are maintained by the rental operator'; END IF;
  SELECT * INTO t FROM aircraft_types WHERE id = a.aircraft_type_id;
  SELECT * INTO c FROM companies WHERE id = a.company_id;
  SELECT * INTO nf FROM flights WHERE aircraft_id = a.id AND status IN ('DISPATCHED', 'EN_ROUTE')
   ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN leg := greatest(0, coalesce(nf.estimated_minutes, 0) / 60.0); END IF;

  ra := ia - a.hours_since_a_check; rc := ic - a.hours_since_c_check; rd := id_ - a.hours_since_d_check;
  wa := greatest(wh, ia * wp); wc := greatest(wh, ic * wp); wd := greatest(wh, id_ * wp);
  kind := CASE WHEN rd - leg <= wd THEN 'D' WHEN rc - leg <= wc THEN 'C' WHEN ra - leg <= wa THEN 'A'
               WHEN a.maintenance_status <> 'OPERATIONAL' THEN 'A' END;
  rem := CASE kind WHEN 'D' THEN rd WHEN 'C' THEN rc WHEN 'A' THEN ra END;
  IF kind IS NOT NULL THEN sur := mx_overdue_surcharge(a, kind); END IF;

  FOR r IN
    WITH p(icao, role, ord) AS (
      SELECT a.location_icao, 'HERE', 1
      UNION ALL SELECT nf.destination_icao, 'NEXT', 2 WHERE nf.id IS NOT NULL AND nf.destination_icao IS DISTINCT FROM a.location_icao
      UNION ALL SELECT c.home_base_icao, 'HQ', 3 WHERE c.home_base_icao IS NOT NULL
      UNION ALL SELECT * FROM (SELECT b.airport_icao, 'FBO', 4 FROM company_fobs b
                 WHERE b.company_id = a.company_id AND b.closed_at IS NULL
                   AND (b.decommission_effective_at IS NULL OR b.decommission_effective_at > now())
                 ORDER BY b.has_maintenance_bay DESC, b.created_at LIMIT 10) f)
    SELECT p.icao, array_agg(p.role ORDER BY p.ord) AS roles, min(p.ord) AS ord, ap.name
      FROM p LEFT JOIN airports ap ON ap.icao = p.icao
     WHERE p.icao IS NOT NULL GROUP BY p.icao, ap.name ORDER BY min(p.ord), p.icao
  LOOP
    gb := NULL;
    IF kind IS NOT NULL AND (r.roles && ARRAY['HERE', 'NEXT']) THEN
      SELECT jsonb_agg(jsonb_build_object('fob_id', pb.fob_id, 'company', pb.company_name,
               'quote', mx_quote_ex(a.company_id, a.ownership, t.tier, kind, r.icao, sur, pb.fob_id)) ORDER BY pb.company_name)
        FROM mx_public_bays(r.icao, a.company_id) pb INTO gb;
    END IF;
    places := places || jsonb_build_array(jsonb_build_object('icao', r.icao, 'name', r.name, 'roles', to_jsonb(r.roles),
      'quote', CASE WHEN kind IS NULL THEN NULL ELSE mx_quote_ex(a.company_id, a.ownership, t.tier, kind, r.icao, sur, NULL) END,
      'mechanic', CASE WHEN a.maintenance_status <> 'OPERATIONAL' AND 'HERE' = ANY(r.roles)
                       THEN mx_quote_ex(a.company_id, a.ownership, t.tier, 'MECHANIC', r.icao, 0, NULL) END,
      'guest_bays', gb));
  END LOOP;

  RETURN jsonb_build_object(
    'aircraft_id', a.id, 'registration', a.registration, 'type', t.id, 'tier', t.tier, 'ownership', a.ownership,
    'status', a.status, 'maintenance_status', a.maintenance_status, 'location_icao', a.location_icao,
    'next_icao', nf.destination_icao, 'leg_hours', round(leg, 1),
    'remaining', jsonb_build_object('A', round(ra, 1), 'C', round(rc, 1), 'D', round(rd, 1)),
    'warn', jsonb_build_object('A', round(wa, 1), 'C', round(wc, 1), 'D', round(wd, 1)),
    'due_kind', kind, 'due_remaining', round(rem, 1),
    'due_remaining_after_leg', CASE WHEN rem IS NULL THEN NULL ELSE round(rem - leg, 1) END,
    'overdue', mx_overdue_state(a), 'enforce_from', to_timestamp(mx_cfg('mx_overdue_enforce_from', 0)),
    'places', places);
END $$;
REVOKE ALL ON FUNCTION public.maintenance_plan(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.maintenance_plan(uuid) TO authenticated, service_role;

COMMIT;

-- Post-check (tylko odczyt). Oczekiwane: patched = 3 (manage_lease, terminate_lease_early, lease_termination_quote), two_arg_ok = true,
-- helpers_private = true, enforce_from w przyszłości tylko do końca amnestii.
-- SELECT (SELECT count(*) FROM pg_proc WHERE pg_get_functiondef(oid) LIKE '%/*CR54:%' AND proname IN ('manage_lease','terminate_lease_early','lease_termination_quote')) AS patched,
--        has_function_privilege('authenticated','public.perform_maintenance(uuid,text)','execute') AS two_arg_ok,
--        NOT has_function_privilege('authenticated','public.mx_perform(uuid,text,uuid)','execute') AS helpers_private,
--        to_timestamp((SELECT (value#>>'{}')::numeric FROM economy_config WHERE key='mx_overdue_enforce_from')) AS enforce_from;
