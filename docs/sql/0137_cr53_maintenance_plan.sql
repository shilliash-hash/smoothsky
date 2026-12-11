-- 0137 · CR-53: karteczka „MRO · CHECK DUE” na Dashboardzie: plan przeglądu na żądanie (tylko odczyt)
-- Ręczna, powtarzalna migracja, jedna transakcja. Wymaga 0090, 0127 (/*CR48:bay*/) i 0129 (/*CR46:bay*/).
--
-- 1) public.mx_quote_at(company, ownership, tier, kind, icao): JEDYNA formuła wyceny przeglądu (rozmiar lotniska, +1 z własnym
--    Maintenance Bay, rabat bay OWNED/LEASED z CR-48, bay ignorowany po decommission_effective_at z CR-46, mnożnik Fly-in
--    Mechanic). Wewnętrzna: bez EXECUTE dla authenticated/anon.
-- 2) public.maintenance_quote(uuid,text) przepięta kotwicą /*CR53:quote*/ na mx_quote_at (te same klucze i wartości JSON;
--    znaczniki /*CR46:bay*/ i /*CR48:bay*/ zostają w treści, więc ponowne uruchomienie 0127/0129 nic nie zmienia).
--    perform_maintenance bez zmian (woła maintenance_quote).
-- 3) public.maintenance_plan(uuid): authenticated, STABLE, właściciel przez companies.user_id = auth.uid(). Zwraca ~1 KB:
--    liczniki A/C/D, próg ostrzeżenia, przegląd do wykonania i wycenę w miejscach: HERE (postój), NEXT (cel lotu w toku),
--    HQ i aktywne FBO firmy (max 10). Wołana przez frontend tylko po kliknięciu karteczki. Nic nie zapisuje: ledger,
--    rozliczenia, zamrożone wyceny i liczniki bez zmian.
-- 4) economy_config: maintenance_due_warn_hours (5) i maintenance_due_warn_pct (0.05): próg = max(5 FH, 5 % interwału).

BEGIN;

INSERT INTO public.economy_config(key, value, description) VALUES
 ('maintenance_due_warn_hours', '5',    'CR-53: Dashboard MRO tag, minimum warning window before a scheduled check (FH)'),
 ('maintenance_due_warn_pct',   '0.05', 'CR-53: Dashboard MRO tag, warning window as a share of the check interval (max of both)')
ON CONFLICT (key) DO NOTHING;

-- 1) Jedna formuła wyceny ------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mx_quote_at(p_company uuid, p_ownership text, p_tier int, p_kind text, p_icao text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE bay boolean; lvl int; need int; base numeric; cost numeric;
BEGIN
  bay := EXISTS(SELECT 1 FROM company_fobs WHERE company_id = p_company AND airport_icao = p_icao AND closed_at IS NULL
                  AND (decommission_effective_at IS NULL OR decommission_effective_at > now()) AND has_maintenance_bay);
  lvl := least(7, coalesce((SELECT size FROM airports WHERE icao = p_icao), 1) + CASE WHEN bay THEN 1 ELSE 0 END);
  need := CASE p_kind WHEN 'A' THEN 2 WHEN 'C' THEN 4 WHEN 'D' THEN 6 ELSE 1 END;
  base := CASE p_kind WHEN 'C' THEN mx_tier_cost('maintenance_c_check_by_tier', p_tier)
                      WHEN 'D' THEN mx_tier_cost('maintenance_d_check_by_tier', p_tier)
                      ELSE mx_tier_cost('maintenance_a_check_by_tier', p_tier) END;
  IF p_kind = 'MECHANIC' THEN base := base * mx_cfg('maintenance_fly_in_mechanic_multiplier', 2); END IF;
  cost := round(base * CASE WHEN bay THEN 1 - CASE WHEN p_ownership = 'OWNED'
            THEN mx_cfg('maintenance_fbo_bay_discount_owned', mx_cfg('maintenance_fbo_bay_discount', 0.35))
            ELSE mx_cfg('maintenance_fbo_bay_discount_leased', 0.15) END ELSE 1 END, 2);
  RETURN jsonb_build_object('kind', p_kind, 'airport_level', lvl, 'required_level', need, 'available', lvl >= need,
                            'fbo_bay', bay, 'base_cost', base, 'cost', cost);
END $$;
REVOKE ALL ON FUNCTION public.mx_quote_at(uuid, text, int, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mx_quote_at(uuid, text, int, text, text) TO service_role;

-- 2) maintenance_quote → mx_quote_at (kotwica /*CR53:quote*/) ------------------------------------------------------------
DO $$
DECLARE d text; s int; e int; tail text := '''cost'',cost);';
BEGIN
  d := pg_get_functiondef('public.maintenance_quote(uuid,text)'::regprocedure);
  IF position('/*CR53:quote*/' IN d) > 0 THEN RETURN; END IF;
  IF position('/*CR46:bay*/' IN d) = 0 OR position('/*CR48:bay*/' IN d) = 0 THEN
    RAISE EXCEPTION 'CR53: maintenance_quote lacks the CR46/CR48 bay patches, run 0127 and 0129 first'; END IF;
  s := position(' bay := EXISTS(' IN d);
  e := position(tail IN d);
  IF s = 0 OR e = 0 OR e < s THEN RAISE EXCEPTION 'CR53: maintenance_quote anchors not found'; END IF;
  IF position(tail IN substr(d, e + length(tail))) > 0 THEN RAISE EXCEPTION 'CR53: maintenance_quote tail anchor not unique'; END IF;
  EXECUTE substr(d, 1, s - 1)
    || ' /*CR46:bay*/ /*CR48:bay*/ -- formula moved to mx_quote_at (0137)' || chr(10)
    || ' RETURN mx_quote_at(a.company_id, a.ownership, t.tier, p_kind, a.location_icao);/*CR53:quote*/'
    || substr(d, e + length(tail));
END $$;

-- 3) Plan przeglądu dla karteczki (tylko odczyt, wołany po kliknięciu) ------------------------------------------------------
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
  kind text; rem numeric; leg numeric := 0; places jsonb := '[]'::jsonb; r record;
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
  -- Najwyższy rangą przegląd w oknie ostrzeżenia (D zeruje C i A, C zeruje A); defekt bez timera → A (tańszy niż mechanik).
  -- W locie liczymy po bieżącym rejsie (liczniki rosną dopiero przy rozliczeniu o estimated_minutes).
  kind := CASE WHEN rd - leg <= wd THEN 'D' WHEN rc - leg <= wc THEN 'C' WHEN ra - leg <= wa THEN 'A'
               WHEN a.maintenance_status <> 'OPERATIONAL' THEN 'A' END;
  rem := CASE kind WHEN 'D' THEN rd WHEN 'C' THEN rc WHEN 'A' THEN ra END;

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
    places := places || jsonb_build_array(jsonb_build_object('icao', r.icao, 'name', r.name, 'roles', to_jsonb(r.roles),
      'quote', CASE WHEN kind IS NULL THEN NULL ELSE mx_quote_at(a.company_id, a.ownership, t.tier, kind, r.icao) END,
      'mechanic', CASE WHEN a.maintenance_status <> 'OPERATIONAL' AND 'HERE' = ANY(r.roles)
                       THEN mx_quote_at(a.company_id, a.ownership, t.tier, 'MECHANIC', r.icao) END));
  END LOOP;

  RETURN jsonb_build_object(
    'aircraft_id', a.id, 'registration', a.registration, 'type', t.id, 'tier', t.tier, 'ownership', a.ownership,
    'status', a.status, 'maintenance_status', a.maintenance_status, 'location_icao', a.location_icao,
    'next_icao', nf.destination_icao, 'leg_hours', round(leg, 1),
    'remaining', jsonb_build_object('A', round(ra, 1), 'C', round(rc, 1), 'D', round(rd, 1)),
    'warn', jsonb_build_object('A', round(wa, 1), 'C', round(wc, 1), 'D', round(wd, 1)),
    'due_kind', kind, 'due_remaining', round(rem, 1),
    'due_remaining_after_leg', CASE WHEN rem IS NULL THEN NULL ELSE round(rem - leg, 1) END,
    'places', places);
END $$;
REVOKE ALL ON FUNCTION public.maintenance_plan(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.maintenance_plan(uuid) TO authenticated, service_role;

COMMIT;
