-- 0189 · CR-94 Relay Freight: "Lifts from TX" label + server-side filters
-- Ręczna, powtarzalna migracja (DEV → PROD), jedna transakcja. NAJPIERW ta migracja, POTEM frontend.
-- Wymaga: 0117 (CR-32), 0126 (CR-47 crisis_tag), 0155 (CR-65 special_ops_id).
-- Decyzja (Maciek, 2026-12-21): Relay to osobna kategoria — bez pigułek misji (CR-71) i bez blokady tierów, tylko informacja.
-- Zakres:
--   1) relay_lift_tier(kg) = najniższy tier aktywnego katalogu, w którym choć jeden typ uniesie ładunek (nośność jak
--      w reserve_coop_leg: bonus All-Cargo poza frachtowcami). Tylko masa: zasięg i pasy zależą od etapu i sprawdza je wycena.
--   2) coop_cargo_contracts.lift_tier + trigger BEFORE INSERT (zwykłe, kryzysowe, Special Ops) bez zmian w generatorach
--   3) backfill tylko kontraktów aktywnych (AVAILABLE / RESERVED / IN_FLIGHT); zmienia się wyłącznie nowa kolumna
--   4) get_relay_board(): strona keyset z filtrami p_tier i p_fits + liczniki w tej samej odpowiedzi (tylko 1. strona)
-- Nie zmienia: reserve_coop_leg, flight_quote_coop, stawek, wycen, escrow, etapów, ledgera, generatorów, ACARS.
-- get_coop_board zostaje (otwarte karty, rollback).
-- ROLLBACK (najpierw cofnij frontend):
--   DROP FUNCTION public.get_relay_board(integer, boolean, timestamptz, uuid, integer);
--   DROP TRIGGER coop_contracts_cr94_lift ON public.coop_cargo_contracts;
--   DROP FUNCTION public.coop_contracts_cr94_lift(), public.relay_lift_tier(numeric);   (kolumna lift_tier może zostać)
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.coop_cargo_contracts') IS NULL THEN RAISE EXCEPTION '0189 needs 0117 (CR-32) first'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='coop_cargo_contracts' AND column_name='crisis_tag')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='coop_cargo_contracts' AND column_name='special_ops_id')
    THEN RAISE EXCEPTION '0189 needs 0126 (CR-47) and 0155 (CR-65) first'; END IF;
END $$;

-- 0) Sprzątanie po wycofanej pierwszej wersji 0189 (pigułki klas), gdyby ktoś zdążył ją uruchomić ------------------------------
DROP TRIGGER IF EXISTS coop_contracts_cr94_class ON public.coop_cargo_contracts;
DROP FUNCTION IF EXISTS public.coop_contracts_cr94_class();
DROP FUNCTION IF EXISTS public.get_relay_board(text, boolean, timestamptz, uuid, integer);
ALTER TABLE public.coop_cargo_contracts DROP COLUMN IF EXISTS aircraft_class;

-- 1) Reguła -------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.relay_lift_tier(p_kg numeric) RETURNS smallint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT min(t.tier)::smallint FROM aircraft_types t
   WHERE coalesce(t.active, true)
     AND t.cargo_kg * (1 + CASE WHEN t.is_freighter THEN 0
           ELSE coalesce((SELECT r.all_cargo_capacity_bonus FROM operating_rules r WHERE r.singleton), 0.5) END) >= p_kg $$;
REVOKE ALL ON FUNCTION public.relay_lift_tier(numeric) FROM PUBLIC, anon, authenticated;

-- 2) Kolumna + trigger --------------------------------------------------------------------------------------------------------
ALTER TABLE public.coop_cargo_contracts ADD COLUMN IF NOT EXISTS lift_tier smallint;
ALTER TABLE public.coop_cargo_contracts DROP CONSTRAINT IF EXISTS coop_cargo_contracts_lift_tier_check;
ALTER TABLE public.coop_cargo_contracts ADD CONSTRAINT coop_cargo_contracts_lift_tier_check CHECK (lift_tier IS NULL OR lift_tier BETWEEN 1 AND 7);
COMMENT ON COLUMN public.coop_cargo_contracts.lift_tier IS
  'CR-94: lowest catalogue tier with an aircraft able to lift the load (information, not a limit). NULL = nothing lifts it.';

CREATE OR REPLACE FUNCTION public.coop_contracts_cr94_lift() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  NEW.lift_tier := public.relay_lift_tier(NEW.cargo_kg);
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.coop_contracts_cr94_lift() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS coop_contracts_cr94_lift ON public.coop_cargo_contracts;
CREATE TRIGGER coop_contracts_cr94_lift BEFORE INSERT ON public.coop_cargo_contracts
  FOR EACH ROW EXECUTE FUNCTION public.coop_contracts_cr94_lift();

-- 3) Backfill aktywnych -------------------------------------------------------------------------------------------------------
UPDATE public.coop_cargo_contracts SET lift_tier = public.relay_lift_tier(cargo_kg)
 WHERE lift_tier IS NULL AND status IN ('AVAILABLE','RESERVED','IN_FLIGHT');

CREATE INDEX IF NOT EXISTS coop_contracts_board_lift_idx ON public.coop_cargo_contracts (lift_tier, board_at DESC, id DESC)
  WHERE status IN ('AVAILABLE','RESERVED','IN_FLIGHT');

-- 4) Tablica ------------------------------------------------------------------------------------------------------------------
-- Te same pola i ta sama widoczność co get_coop_board (0117 + 0126 + 0155) + lift_tier.
-- p_tier: jeden próg udźwigu (NULL = wszystkie). p_fits: tylko ładunki, które uniesie jakiś samolot linii gracza.
-- counts / open / my_lift_tier tylko na pierwszej stronie; counts uwzględnia p_fits, nie uwzględnia p_tier.
CREATE OR REPLACE FUNCTION public.get_relay_board(p_tier integer DEFAULT NULL, p_fits boolean DEFAULT false,
  p_cursor_at timestamptz DEFAULT NULL, p_cursor_id uuid DEFAULT NULL, p_limit integer DEFAULT 25)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  uid uuid := auth.uid(); my_company uuid; max_kg numeric; res jsonb; lim int := least(greatest(coalesce(p_limit, 25), 1), 50);
  expiry interval := make_interval(days => coop_cfg('coop_hub_expiry_days', 14)::int);
  max_legs int := coop_cfg('coop_max_legs', 6)::int;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  IF p_tier IS NOT NULL AND p_tier NOT BETWEEN 1 AND 7 THEN
    RAISE EXCEPTION 'Unknown aircraft tier' USING ERRCODE = '22023';
  END IF;
  SELECT c.id INTO my_company FROM companies c WHERE c.user_id = uid AND NOT c.is_personal ORDER BY c.created_at LIMIT 1;
  IF coalesce(p_fits, false) THEN      -- ta sama nośność co w reserve_coop_leg
    SELECT coalesce(max(t.cargo_kg * (1 + CASE WHEN t.is_freighter THEN 0
             ELSE coalesce((SELECT r.all_cargo_capacity_bonus FROM operating_rules r WHERE r.singleton), 0.5) END)), 0)
      INTO max_kg FROM fleet_aircraft fa JOIN aircraft_types t ON t.id = fa.aircraft_type_id
     WHERE fa.company_id = my_company AND fa.returned_at IS NULL;
  END IF;

  SELECT jsonb_build_object('rows', coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.board_at DESC, p.id DESC), '[]'::jsonb)) INTO res
    FROM (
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
             coalesce((SELECT sum(x.progress_nm) FROM coop_cargo_legs x WHERE x.contract_id = k.id AND x.company_id = my_company), 0) AS my_progress_nm,
             k.board_at, k.crisis_tag,
             (SELECT so.origin_level FROM airport_special_ops so WHERE so.id = k.special_ops_id) AS special_ops_level,
             k.lift_tier
        FROM coop_cargo_contracts k
        LEFT JOIN LATERAL (SELECT l.status, l.user_id FROM coop_cargo_legs l
                            WHERE l.contract_id = k.id AND (l.status = 'DISPATCHED' OR (l.status = 'RESERVED' AND l.reserved_until >= now()))
                            LIMIT 1) al ON true
       WHERE k.status IN ('AVAILABLE','RESERVED','IN_FLIGHT')
         AND (al.status IS NOT NULL OR k.hub_since >= now() - expiry)
         AND (p_tier IS NULL OR k.lift_tier = p_tier)
         AND (max_kg IS NULL OR k.cargo_kg <= max_kg)
         AND (p_cursor_at IS NULL OR (k.board_at, k.id) < (p_cursor_at, p_cursor_id))
       ORDER BY k.board_at DESC, k.id DESC
       LIMIT lim) p;

  IF p_cursor_at IS NULL THEN
    res := res || (
      SELECT jsonb_build_object('open', coalesce(sum(g.n), 0),
               'counts', coalesce(jsonb_object_agg(g.tier, g.n) FILTER (WHERE g.tier IS NOT NULL), '{}'::jsonb))
        FROM (SELECT k.lift_tier AS tier, count(*)::int AS n FROM coop_cargo_contracts k
               WHERE k.status IN ('AVAILABLE','RESERVED','IN_FLIGHT')
                 AND (max_kg IS NULL OR k.cargo_kg <= max_kg)
                 AND (k.hub_since >= now() - expiry OR EXISTS (SELECT 1 FROM coop_cargo_legs l WHERE l.contract_id = k.id
                        AND (l.status = 'DISPATCHED' OR (l.status = 'RESERVED' AND l.reserved_until >= now()))))
               GROUP BY 1) g)
      || jsonb_build_object('my_lift_tier', (SELECT k.lift_tier FROM coop_cargo_legs l JOIN coop_cargo_contracts k ON k.id = l.contract_id
           WHERE l.user_id = uid AND (l.status = 'DISPATCHED' OR (l.status = 'RESERVED' AND l.reserved_until >= now())) LIMIT 1));
  END IF;
  RETURN res;
END $function$;
REVOKE ALL ON FUNCTION public.get_relay_board(integer, boolean, timestamptz, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_relay_board(integer, boolean, timestamptz, uuid, integer) TO authenticated, service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';

-- Post-check (tylko odczyt): każdy aktywny kontrakt powinien mieć lift_tier.
SELECT lift_tier, count(*) AS contracts, min(cargo_kg) AS min_kg, max(cargo_kg) AS max_kg
  FROM public.coop_cargo_contracts WHERE status IN ('AVAILABLE','RESERVED','IN_FLIGHT') GROUP BY 1 ORDER BY 1;
