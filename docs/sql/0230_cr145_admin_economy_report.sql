-- 0230 — CR-145: raport zarobków graczy w adminie (do strojenia ekonomii).
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). Wymaga: 0114 (specialization_jnum), 0146 (pirep_reviews), 0192 (companies.business_type).
-- Uruchom PRZED wypchnięciem frontendu.
--
-- TYLKO ODCZYT istniejących danych, więc działa wstecz: bez nowej tabeli, kolumny, indeksu, triggera i crona.
-- Liczy się wyłącznie wtedy, gdy admin otworzy raport (7, 30 albo 90 dni).
--   admin_economy_report(dni)                     = sumy, loty wg maszyny / tieru / rodzaju lotu, gracze (do 200), księga wg typu wpisu
--   admin_economy_player(gracz, dni, kursor)      = księga jednego gracza i jego loty, po 50 (keyset)
--
-- Definicje:
--   * lot        = COMPLETED z zamrożonym settlement; bez lotów cofniętych w PIREP review (CLAWED_BACK) i bez porzuconych;
--   * zysk lotu  = settlement.net (przychód z napiwkiem minus paliwo, opłaty, handling, rezerwa MRO, ubezpieczenie). Nie zawiera leasingu,
--                  Spot Rental, FBO, prowizji pilota ani bonusów, bo te są osobnymi wpisami w księdze;
--   * czas       = czas z PIREP (z odcinkami divertu), a bez niego minuty z rozliczenia; tak samo jak w Finances i debriefie;
--   * wynik      = wpisy operacyjne z company_ledger wszystkich firm gracza + prowizje i type ratingi z portfela pilota.
--                  Zakupy, sprzedaże, depozyty, granty, udziały i przelewy między firmą a portfelem są pokazane osobno.
-- NIE zmienia: company_ledger, pilot_ledger, lotów, wycen, rozliczeń, kont ani firm.
-- Rollback: DROP FUNCTION public.admin_economy_report(int), public.admin_economy_player(uuid,int,timestamptz,uuid),
--           public.admin_econ_flights(timestamptz,uuid), public.admin_econ_operating(text);
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.specialization_jnum(jsonb)') IS NULL THEN RAISE EXCEPTION '0230 needs 0114 (specialization_jnum)'; END IF;
  IF to_regclass('public.pirep_reviews') IS NULL THEN RAISE EXCEPTION '0230 needs 0146 (pirep_reviews)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'business_type') THEN
    RAISE EXCEPTION '0230 needs 0192 (companies.business_type)';
  END IF;
END $$;

-- Które wpisy to codzienny wynik. Ten sam podział co w Finances (src/lib/finances.ts), plus bonusy i opłaty dodane później.
CREATE OR REPLACE FUNCTION public.admin_econ_operating(p_type text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT p_type = ANY (ARRAY[
    'TICKET_REVENUE','PASSENGER_TIP','HUB_DEV_BONUS','WEATHER_OPS_BONUS','ROUTE_PLEDGE_BONUS','AIRLIFT_BONUS','FBO_GUEST_REVENUE','FBO_CONCESSION',
    'FLIGHT_CLAWBACK','FUEL_EXPENSE','FUEL_REFUND','AIRPORT_FEES','HANDLING_FEES','MAINTENANCE_RESERVE','MAINTENANCE','AIRCRAFT_RETROFIT','RENTAL_DAMAGE',
    'LEASE_PAYMENT','LEASE_PAYMENT_REFUND','LEASE_INSURANCE','LEASE_TERMINATION_FEE','LEASE_RETURN_CONDITION','SPOT_RENTAL',
    'FOB_UPKEEP','FOB_MODULE_UPGRADE','HQ_RELOCATION','WAREHOUSE_FACTORY_FEE','PILOT_COMMISSION','TYPE_RATING',
    -- portfel pilota
    'FLIGHT_COMMISSION','ALLIANCE_COMMISSION'])
$$;
REVOKE ALL ON FUNCTION public.admin_econ_operating(text) FROM PUBLIC, anon, authenticated;

-- Wspólna, wąska projekcja lotów. p_user = NULL: wszyscy; inaczej loty firm gracza oraz loty, które wykonał dla innych.
CREATE OR REPLACE FUNCTION public.admin_econ_flights(p_from timestamptz, p_user uuid DEFAULT NULL)
RETURNS TABLE (flight_id uuid, completed_at timestamptz, owner_id uuid, pilot uuid, aircraft_type_id text, ownership text,
               kind text, minutes numeric, revenue numeric, fuel numeric, net numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT f.id, f.completed_at, c.user_id, coalesce(f.operator_id, f.pilot_id, c.user_id), a.aircraft_type_id::text, a.ownership::text,
         CASE WHEN p.plan ? 'coop_leg_id' THEN 'RELAY'
              WHEN coalesce(f.settlement->>'mission_category', p.plan->>'mission_category') IS NOT NULL
                THEN coalesce(f.settlement->>'mission_category', p.plan->>'mission_category')
              WHEN p.plan->>'cargo_pool' = 'WAREHOUSE' THEN 'WAREHOUSE'
              WHEN p.plan->>'all_cargo' = 'true' THEN 'CARGO'
              ELSE 'PAX' END,
         greatest(coalesce(h.hours * 60 + l.minutes, specialization_jnum(f.settlement->'minutes'), f.estimated_minutes, 0), 0),
         coalesce(specialization_jnum(f.settlement->'revenue'), 0) + coalesce(specialization_jnum(f.settlement->'passenger_tip'), 0),
         coalesce(specialization_jnum(f.settlement->'fuel_cost'), 0) + l.fuel,
         coalesce(specialization_jnum(f.settlement->'net'), 0)
    FROM flights f
    JOIN companies c ON c.id = f.company_id
    LEFT JOIN fleet_aircraft a ON a.id = f.aircraft_id
    CROSS JOIN LATERAL (SELECT coalesce(f.divert_state->'contract', f.estimate, '{}'::jsonb) AS plan) p
    CROSS JOIN LATERAL (SELECT coalesce(specialization_jnum(f.telemetry->'pirep'->'flight_time_hours'),
                                        specialization_jnum(f.telemetry->'flight_time_hours')) AS hours) h
    -- wcześniejsze odcinki lotu z divertem: ich paliwo i czas są tylko w legs
    CROSS JOIN LATERAL (SELECT coalesce(sum(specialization_jnum(x->'fuel_cost')), 0) AS fuel, coalesce(sum(specialization_jnum(x->'minutes')), 0) AS minutes
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.settlement->'legs') = 'array' THEN f.settlement->'legs' ELSE '[]'::jsonb END) x) l
   WHERE f.status = 'COMPLETED' AND f.completed_at >= p_from AND f.settlement IS NOT NULL
     AND (p_user IS NULL OR f.company_id IN (SELECT o.id FROM companies o WHERE o.user_id = p_user) OR f.pilot_id = p_user)
     AND NOT EXISTS (SELECT 1 FROM pirep_reviews r WHERE r.flight_id = f.id AND r.state = 'CLAWED_BACK')
$$;
REVOKE ALL ON FUNCTION public.admin_econ_flights(timestamptz, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_economy_report(p_days int DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_days int := least(greatest(coalesce(p_days, 30), 1), 90);
  v_from timestamptz := now() - make_interval(days => v_days);
  v_res  jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;

  WITH fl AS MATERIALIZED (
    SELECT x.*, t.model, t.tier, CASE WHEN x.minutes >= 1 THEN x.net / x.minutes * 60 END AS per_hour
      FROM admin_econ_flights(v_from) x LEFT JOIN aircraft_types t ON t.id::text = x.aircraft_type_id
  ), led AS MATERIALIZED (
    -- po firmach, bo indeks księgi zaczyna się od company_id
    SELECT c.user_id, s.entry_type, s.amount, s.entries
      FROM companies c CROSS JOIN LATERAL (
        SELECT l.entry_type::text AS entry_type, sum(l.company_delta) AS amount, count(*) AS entries
          FROM company_ledger l WHERE l.company_id = c.id AND l.created_at >= v_from GROUP BY 1) s
  ), wal AS MATERIALIZED (
    SELECT w.user_id, w.entry_type::text AS entry_type, sum(w.amount) AS amount, count(*) AS entries
      FROM pilot_ledger w WHERE w.created_at >= v_from AND admin_econ_operating(w.entry_type::text) GROUP BY 1, 2
  ), g AS (
    SELECT CASE WHEN grouping(x.aircraft_type_id) = 0 THEN 'aircraft' WHEN grouping(x.tier) = 0 THEN 'tier'
                WHEN grouping(x.kind) = 0 THEN 'kind' ELSE 'total' END AS dim,
           x.aircraft_type_id, max(x.model) AS model, max(x.tier) AS any_tier, x.tier, x.kind,
           count(*) AS flights, count(DISTINCT x.pilot) AS pilots, sum(x.minutes) AS minutes, sum(x.revenue) AS revenue, sum(x.fuel) AS fuel,
           sum(x.net) AS net, count(*) FILTER (WHERE x.net < 0) AS losses,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY x.per_hour) AS median_hour
      FROM fl x GROUP BY GROUPING SETS ((), (x.aircraft_type_id), (x.tier), (x.kind))
  ), gj AS (
    SELECT g.dim, g.net, g.flights, jsonb_build_object(
        'id', CASE g.dim WHEN 'aircraft' THEN coalesce(g.aircraft_type_id, '?') WHEN 'tier' THEN coalesce(g.tier::text, '?') WHEN 'kind' THEN g.kind ELSE 'total' END,
        'model', CASE WHEN g.dim = 'aircraft' THEN g.model END, 'tier', CASE WHEN g.dim IN ('aircraft', 'tier') THEN g.any_tier END,
        'flights', g.flights, 'pilots', g.pilots, 'hours', round(g.minutes / 60, 1), 'revenue', round(g.revenue), 'fuel', round(g.fuel),
        'net', round(g.net), 'losses', g.losses, 'median_hour', round(g.median_hour::numeric)) AS j
      FROM g
  ), pf AS (
    SELECT x.owner_id AS user_id, count(*) AS flights, sum(x.minutes) AS minutes, sum(x.net) AS net, count(*) FILTER (WHERE x.net < 0) AS losses
      FROM fl x GROUP BY 1
  ), po AS (
    SELECT x.pilot AS user_id, count(*) AS flights FROM fl x WHERE x.pilot <> x.owner_id GROUP BY 1
  ), pr AS (
    SELECT u.user_id, sum(u.amount) AS result
      FROM (SELECT user_id, amount FROM led WHERE admin_econ_operating(entry_type) UNION ALL SELECT user_id, amount FROM wal) u GROUP BY 1
  ), ids AS (
    SELECT user_id FROM pf UNION SELECT user_id FROM po UNION SELECT user_id FROM pr
  ), pl AS MATERIALIZED (
    SELECT i.user_id, coalesce(pf.flights, 0) AS flights, coalesce(po.flights, 0) AS for_others, coalesce(pf.minutes, 0) AS minutes,
           coalesce(pf.net, 0) AS net, coalesce(pf.losses, 0) AS losses, coalesce(pr.result, 0) AS result
      FROM ids i LEFT JOIN pf USING (user_id) LEFT JOIN po USING (user_id) LEFT JOIN pr USING (user_id)
     WHERE i.user_id IS NOT NULL
  ), shown AS MATERIALIZED (
    SELECT * FROM pl ORDER BY (flights + for_others) DESC, abs(result) DESC, user_id LIMIT 200
  )
  SELECT jsonb_build_object(
    'generated_at', now(), 'days', v_days,
    'total', (SELECT j FROM gj WHERE dim = 'total'),
    'aircraft', coalesce((SELECT jsonb_agg(j ORDER BY flights DESC, j->>'id') FROM gj WHERE dim = 'aircraft'), '[]'::jsonb),
    'tiers',    coalesce((SELECT jsonb_agg(j ORDER BY j->>'id') FROM gj WHERE dim = 'tier'), '[]'::jsonb),
    'kinds',    coalesce((SELECT jsonb_agg(j ORDER BY flights DESC, j->>'id') FROM gj WHERE dim = 'kind'), '[]'::jsonb),
    'ledger',   coalesce((SELECT jsonb_agg(jsonb_build_object('type', e.entry_type, 'operating', admin_econ_operating(e.entry_type),
                    'amount', round(e.amount), 'entries', e.entries, 'players', e.players) ORDER BY e.amount DESC)
                  FROM (SELECT entry_type, sum(amount) AS amount, sum(entries) AS entries, count(DISTINCT user_id) AS players
                          FROM led GROUP BY 1) e), '[]'::jsonb),
    'players_total', (SELECT count(*) FROM pl),
    'players',  coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'user_id', s.user_id, 'name', coalesce(p.callsign, c.name, 'Pilot ' || left(s.user_id::text, 8)),
                    'company', c.name, 'icao_code', c.icao_code,
                    'type', CASE WHEN c.business_type = 'FREELANCER' THEN 'FREELANCER' WHEN c.id IS NOT NULL THEN 'AIRLINE' ELSE 'CONTRACT' END,
                    'flights', s.flights, 'for_others', s.for_others, 'hours', round(s.minutes / 60, 1), 'net', round(s.net), 'losses', s.losses,
                    'result', round(s.result),
                    'balance', (SELECT round(b.balance_after) FROM company_ledger b WHERE b.company_id = c.id ORDER BY b.id DESC LIMIT 1)
                  ) ORDER BY s.result DESC, s.user_id)
                  FROM shown s LEFT JOIN profiles p ON p.id = s.user_id
                  LEFT JOIN companies c ON c.user_id = s.user_id AND NOT c.is_personal), '[]'::jsonb)
  ) INTO v_res;
  RETURN v_res;
END $$;
REVOKE ALL ON FUNCTION public.admin_economy_report(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_economy_report(int) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_economy_player(p_user uuid, p_days int DEFAULT 30, p_before_at timestamptz DEFAULT NULL, p_before_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_from timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90));
  v_res  jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.is_admin(), false) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  IF p_user IS NULL THEN RAISE EXCEPTION 'Player required'; END IF;

  WITH page AS MATERIALIZED (
    SELECT x.* FROM admin_econ_flights(v_from, p_user) x
     WHERE p_before_at IS NULL OR p_before_id IS NULL OR (x.completed_at, x.flight_id) < (p_before_at, p_before_id)
     ORDER BY x.completed_at DESC, x.flight_id DESC LIMIT 51
  ), shown AS (SELECT * FROM page ORDER BY completed_at DESC, flight_id DESC LIMIT 50)
  SELECT jsonb_build_object(
    'flights', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', s.flight_id, 'completed_at', s.completed_at, 'flight_number', f.flight_number, 'origin', f.origin_icao, 'destination', f.destination_icao,
        'aircraft', s.aircraft_type_id, 'ownership', s.ownership, 'kind', s.kind, 'distance_nm', round(f.distance_nm), 'hours', round(s.minutes / 60, 2),
        'revenue', round(s.revenue), 'fuel', round(s.fuel), 'net', round(s.net),
        'for_company', CASE WHEN s.owner_id <> p_user THEN (SELECT c.icao_code FROM companies c WHERE c.id = f.company_id) END,
        'hired_pilot', s.owner_id = p_user AND s.pilot <> p_user) ORDER BY s.completed_at DESC, s.flight_id DESC)
      FROM shown s JOIN flights f ON f.id = s.flight_id), '[]'::jsonb),
    'has_more', (SELECT count(*) FROM page) > 50,
    -- księga tylko z pierwszą stroną lotów
    'ledger', CASE WHEN p_before_id IS NULL THEN coalesce((SELECT jsonb_agg(jsonb_build_object('source', e.source, 'type', e.entry_type,
          'operating', admin_econ_operating(e.entry_type), 'amount', round(e.amount), 'entries', e.entries) ORDER BY e.amount DESC, e.entry_type)
        FROM (SELECT 'COMPANY' AS source, l.entry_type::text AS entry_type, sum(l.company_delta) AS amount, count(*) AS entries
                FROM companies c JOIN company_ledger l ON l.company_id = c.id AND l.created_at >= v_from
               WHERE c.user_id = p_user GROUP BY 2
              UNION ALL
              SELECT 'WALLET', w.entry_type::text, sum(w.amount), count(*) FROM pilot_ledger w
               WHERE w.user_id = p_user AND w.created_at >= v_from GROUP BY 2) e), '[]'::jsonb) END
  ) INTO v_res;
  RETURN v_res;
END $$;
REVOKE ALL ON FUNCTION public.admin_economy_player(uuid, int, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_economy_player(uuid, int, timestamptz, uuid) TO authenticated;

COMMIT;

-- Wynik (tylko odczyt): trzy razy true, false, oraz liczba lotów z 30 dni, które zobaczysz w raporcie.
SELECT to_regprocedure('public.admin_economy_report(integer)') IS NOT NULL                                      AS report_ok,
       to_regprocedure('public.admin_economy_player(uuid,integer,timestamptz,uuid)') IS NOT NULL                AS player_ok,
       NOT has_function_privilege('anon', 'public.admin_economy_report(integer)', 'EXECUTE')                    AS anon_blocked,
       has_function_privilege('authenticated', 'public.admin_econ_flights(timestamptz,uuid)', 'EXECUTE')        AS players_can_call_helper,
       (SELECT count(*) FROM public.admin_econ_flights(now() - interval '30 days'))                             AS flights_30d;
