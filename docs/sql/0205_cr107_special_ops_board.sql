-- 0205 · CR-107 Missions: zakładka Airport Special Ops (jeden odczyt tablicy)
-- Ręczna, powtarzalna migracja (Supabase SQL Editor → PROD), jedna transakcja. NAJPIERW ta migracja, POTEM frontend
--   (bez niej frontend działa jak dotąd: zakładka się nie pokazuje).
-- Wymaga: 0117 (CR-32), 0126 (CR-47), 0155 (CR-65), 0189 (CR-94 lift_tier).
-- Zakres: get_special_ops_board() — aktywne misje specjalne lotnisk razem z przesyłkami, tylko odczyt, najwyżej 60 misji.
--   Przesyłki mają te same pola i tę samą widoczność co get_relay_board (0189): nowa kolumna tam = dopisz ją też tutaj.
-- Nie zmienia: tabel, nagród, reserve_coop_leg, wycen, escrow, ledgera, ACARS, special_ops_map, special_ops_detail.
-- ROLLBACK (najpierw cofnij frontend): DROP FUNCTION public.get_special_ops_board();
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.airport_special_ops') IS NULL THEN RAISE EXCEPTION '0205 needs 0155 (CR-65) first'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='coop_cargo_contracts' AND column_name='lift_tier')
    THEN RAISE EXCEPTION '0205 needs 0189 (CR-94) first'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.get_special_ops_board() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  uid uuid := auth.uid(); my_company uuid; res jsonb;
  expiry interval := make_interval(days => coop_cfg('coop_hub_expiry_days', 14)::int);
  max_legs int := coop_cfg('coop_max_legs', 6)::int;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  SELECT c.id INTO my_company FROM companies c WHERE c.user_id = uid AND NOT c.is_personal ORDER BY c.created_at LIMIT 1;

  WITH ops AS (
    SELECT s.*, jsonb_agg(to_jsonb(x) - 'contract_created' ORDER BY x.contract_created, x.id) AS contracts
      FROM airport_special_ops s
      CROSS JOIN LATERAL (
        SELECT k.id, k.cargo_category, k.cargo_kg, k.origin_icao, k.final_dest_icao, k.current_icao, k.total_distance_nm,
               k.min_distance_to_dest_nm AS remaining_nm, k.rate_per_nm, k.total_reward, k.legs_count,
               max_legs - k.legs_count AS legs_left,
               least(k.min_distance_to_dest_nm, coop_min_leg_progress(k.min_distance_to_dest_nm)) AS min_leg_nm,
               k.cargo_condition,
               CASE WHEN al.status = 'DISPATCHED' THEN 'IN_FLIGHT' WHEN al.status IS NOT NULL THEN 'RESERVED'
                    WHEN k.rofr_until > now() THEN 'ROFR' ELSE 'AVAILABLE' END AS state,
               coalesce(al.user_id = uid, false) AS mine,
               coalesce(k.rofr_company_id = my_company AND k.rofr_until > now(), false) AS rofr_mine,
               CASE WHEN k.rofr_until > now() THEN k.rofr_until END AS rofr_until,
               k.hub_since + expiry AS expires_at,
               coalesce((SELECT sum(l.progress_nm) FROM coop_cargo_legs l WHERE l.contract_id = k.id AND l.company_id = my_company), 0) AS my_progress_nm,
               k.board_at, k.crisis_tag, s.origin_level AS special_ops_level, k.lift_tier, k.created_at AS contract_created
          FROM coop_cargo_contracts k
          LEFT JOIN LATERAL (SELECT l.status, l.user_id FROM coop_cargo_legs l
                              WHERE l.contract_id = k.id AND (l.status = 'DISPATCHED' OR (l.status = 'RESERVED' AND l.reserved_until >= now()))
                              LIMIT 1) al ON true
         WHERE k.special_ops_id = s.id AND k.status IN ('AVAILABLE','RESERVED','IN_FLIGHT')
           AND (al.status IS NOT NULL OR k.hub_since >= now() - expiry)) x
     WHERE s.status = 'ACTIVE'
     GROUP BY s.id
     ORDER BY s.expires_at, s.id
     LIMIT 60)
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', o.id, 'origin_icao', o.origin_icao, 'dest_icao', o.dest_icao, 'origin_name', ao.name, 'dest_name', ad.name,
           'origin_level', o.origin_level, 'tier', o.tier, 'reference_type', t.manufacturer || ' ' || t.model,
           'min_runway_ft', t.minimum_runway_ft, 'distance_nm', o.distance_nm, 'cargo_kg', o.cargo_kg, 'shipments', o.shipments,
           'delivered', (SELECT count(*)::int FROM coop_cargo_contracts d WHERE d.special_ops_id = o.id AND d.status = 'DELIVERED'),
           'reward_each', o.reward_each, 'expires_at', o.expires_at, 'contracts', o.contracts) ORDER BY o.expires_at, o.id), '[]'::jsonb)
    INTO res
    FROM ops o
    JOIN airports ao ON ao.icao = o.origin_icao
    JOIN airports ad ON ad.icao = o.dest_icao
    LEFT JOIN aircraft_types t ON t.id = o.aircraft_type_id;
  RETURN res;
END $function$;
REVOKE ALL ON FUNCTION public.get_special_ops_board() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_special_ops_board() TO authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';

-- Post-check (tylko odczyt): ile misji powinna pokazać zakładka.
SELECT count(DISTINCT s.id) AS ops, count(k.id) AS shipments
  FROM public.airport_special_ops s JOIN public.coop_cargo_contracts k ON k.special_ops_id = s.id
 WHERE s.status = 'ACTIVE' AND k.status IN ('AVAILABLE','RESERVED','IN_FLIGHT');
