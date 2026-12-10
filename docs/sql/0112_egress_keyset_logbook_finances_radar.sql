-- 0112 — Egress: keyset Logbook / Transaction history, slim Finances reads, on-demand radar route.
-- Manual, replayable migration (run on DEV first, then PROD). Read-only functions only:
-- no ledger, balance, quote or settlement is written or recalculated. Frozen quotes and settled
-- flights are only read, never changed.
--
-- ORDER: run this file BEFORE pushing the frontend changes (Logbook/Dashboard/Finances/Radar call
-- the new RPCs). Re-running is safe (IF NOT EXISTS / CREATE OR REPLACE).
--
-- Pre-check (optional): see which indexes already exist, to avoid duplicates under other names:
--   SELECT tablename, indexname, indexdef FROM pg_indexes
--   WHERE schemaname='public' AND tablename IN ('flights','company_ledger') ORDER BY 1,2;
-- Data check: the Logbook keyset skips COMPLETED rows without completed_at; expected 0:
--   SELECT count(*) FROM public.flights WHERE status='COMPLETED' AND completed_at IS NULL;
--
-- Indexes: plain CREATE INDEX briefly blocks writes to the table while it builds (seconds at 50k rows).
-- For zero write-blocking, run each CREATE INDEX on its own as CREATE INDEX CONCURRENTLY
-- (it cannot run inside a multi-statement transaction).

-- 1) Indexes ---------------------------------------------------------------------------------------

-- Logbook keyset (company, newest landing first) + Finances "completed in period".
CREATE INDEX IF NOT EXISTS idx_flights_logbook_keyset
  ON public.flights (company_id, completed_at DESC, id DESC)
  WHERE status = 'COMPLETED';

-- Logbook filtered by one aircraft.
CREATE INDEX IF NOT EXISTS idx_flights_logbook_aircraft_keyset
  ON public.flights (aircraft_id, completed_at DESC, id DESC)
  WHERE status = 'COMPLETED';

-- Live radar / ops board: only the active subset of 50k+ flights.
CREATE INDEX IF NOT EXISTS idx_flights_live_active
  ON public.flights (status)
  WHERE status IN ('DISPATCHED', 'EN_ROUTE');

-- Finances ledger keyset (created_at, id), 30-day chart (company_daily_results), opening balance.
CREATE INDEX IF NOT EXISTS idx_company_ledger_company_created_id
  ON public.company_ledger (company_id, created_at, id);

-- Latest balance + transaction history keyset by id DESC.
CREATE INDEX IF NOT EXISTS idx_company_ledger_company_id_desc
  ON public.company_ledger (company_id, id DESC);

-- 2) Logbook: aircraft filter options + exact counts (replaces downloading every flight) -----------

CREATE OR REPLACE FUNCTION public.logbook_aircraft_summary(p_company uuid)
RETURNS TABLE(aircraft_id uuid, registration text, manufacturer text, model text, flights bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT f.aircraft_id, a.registration::text, t.manufacturer::text, t.model::text, count(*)::bigint
  FROM public.flights f
  LEFT JOIN public.fleet_aircraft a ON a.id = f.aircraft_id
  LEFT JOIN public.aircraft_types t ON t.id = a.aircraft_type_id
  WHERE f.company_id = p_company
    AND f.status = 'COMPLETED'
    AND f.completed_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company AND c.user_id = auth.uid())
  GROUP BY f.aircraft_id, a.registration, t.manufacturer, t.model;
$$;
REVOKE ALL ON FUNCTION public.logbook_aircraft_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.logbook_aircraft_summary(uuid) TO authenticated;

-- 3) Dashboard transaction history: keyset pages, same columns as transaction_history_numbered -----
-- Before running, compare with the live definition (it must stay semantically identical):
--   SELECT pg_get_functiondef('public.transaction_history(uuid,uuid)'::regprocedure);
-- Differences vs. 0017/0018: keyset (p_before_id) + page size instead of a hard LIMIT 100, and the
-- flight join uses the flights primary key (guarded uuid cast) instead of f.id::text = reference.

CREATE OR REPLACE FUNCTION public.transaction_history_page(
  p_company uuid, p_aircraft uuid DEFAULT NULL, p_before_id bigint DEFAULT NULL, p_limit integer DEFAULT 20)
RETURNS TABLE(id bigint, entry_type text, debit_account text, credit_account text, company_delta numeric,
              balance_after numeric, description text, reference text, created_at timestamptz, aircraft_id uuid,
              registration text, flight_id uuid, origin_icao text, destination_icao text, flight_number text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT l.id, l.entry_type::text, l.debit_account::text, l.credit_account::text, l.company_delta::numeric,
         l.balance_after::numeric, l.description::text, l.reference::text, l.created_at, a.id, a.registration::text,
         f.id, f.origin_icao::text, f.destination_icao::text, f.flight_number::text
  FROM public.company_ledger l
  LEFT JOIN public.flights f
    ON f.company_id = l.company_id
   AND f.id = CASE WHEN l.reference ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                   THEN l.reference::uuid END
  LEFT JOIN public.fleet_aircraft a
    ON a.company_id = l.company_id
   AND (a.id = f.aircraft_id OR (f.id IS NULL AND a.registration = l.reference))
  WHERE l.company_id = p_company
    AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = l.company_id AND c.user_id = auth.uid())
    AND (p_before_id IS NULL OR l.id < p_before_id)
    AND (p_aircraft IS NULL OR a.id = p_aircraft)
  ORDER BY l.id DESC
  LIMIT least(greatest(coalesce(p_limit, 20), 1), 101);
$$;
REVOKE ALL ON FUNCTION public.transaction_history_page(uuid, uuid, bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transaction_history_page(uuid, uuid, bigint, integer) TO authenticated;

-- 4) Finances: slim ledger (no idempotency_key / description) with keyset pagination ---------------

CREATE OR REPLACE FUNCTION public.finance_report_ledger(
  p_company uuid, p_start timestamptz, p_now timestamptz,
  p_after_created timestamptz DEFAULT NULL, p_after_id bigint DEFAULT NULL, p_limit integer DEFAULT 1000)
RETURNS TABLE(id bigint, created_at timestamptz, entry_type text, company_delta numeric, balance_after numeric,
              reference text, spot_session text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT l.id, l.created_at, l.entry_type::text, l.company_delta::numeric, l.balance_after::numeric, l.reference::text,
         substring(l.idempotency_key from '^spot_(?:rental|deposit):([^:]+)')
  FROM public.company_ledger l
  WHERE l.company_id = p_company
    AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company AND c.user_id = auth.uid())
    AND l.created_at <= p_now
    AND (p_start IS NULL OR l.created_at >= p_start)
    AND (p_after_created IS NULL OR (l.created_at, l.id) > (p_after_created, p_after_id))
  ORDER BY l.created_at, l.id
  LIMIT least(greatest(coalesce(p_limit, 1000), 1), 1000);
$$;
REVOKE ALL ON FUNCTION public.finance_report_ledger(uuid, timestamptz, timestamptz, timestamptz, bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_report_ledger(uuid, timestamptz, timestamptz, timestamptz, bigint, integer) TO authenticated;

-- 5) Finances: flights for the period with JSONB reduced to the keys the report reads ---------------
-- Kept keys = exactly what buildFinancialReport + flightDebriefComparison read
-- (src/lib/finances.ts, src/lib/flight-debrief.ts). settlement is returned whole (legs[] needed);
-- telemetry is reduced to flight_time_hours (the GPS track is never sent).

CREATE OR REPLACE FUNCTION public.finance_slim_plan(p jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE WHEN jsonb_typeof(p) = 'object' THEN
    coalesce((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(p) e
              WHERE e.key IN ('fuel_gal', 'fuel_cost', 'net', 'minutes', 'mission_id', 'all_cargo',
                              'fuel_price_per_gal', 'fob_discounts', 'fuel_uplift_gal')), '{}'::jsonb)
    || CASE WHEN jsonb_typeof(p -> 'weight_budget') = 'object'
            THEN jsonb_build_object('weight_budget', jsonb_build_object(
                   'trip_fuel_gal', p -> 'weight_budget' -> 'trip_fuel_gal',
                   'reserve_fuel_gal', p -> 'weight_budget' -> 'reserve_fuel_gal'))
            ELSE '{}'::jsonb END
  ELSE p END;
$$;

CREATE OR REPLACE FUNCTION public.finance_report_flights(
  p_company uuid, p_start timestamptz, p_now timestamptz, p_ref_ids text[] DEFAULT '{}',
  p_after_id uuid DEFAULT NULL, p_limit integer DEFAULT 1000)
RETURNS TABLE(id uuid, aircraft_id uuid, status text, completed_at timestamptz, origin_icao text, destination_icao text,
              passengers integer, estimated_minutes numeric, estimate jsonb, settlement jsonb, telemetry jsonb,
              divert_state jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT f.id, f.aircraft_id, f.status::text, f.completed_at, f.origin_icao::text, f.destination_icao::text,
         f.passengers::integer, f.estimated_minutes::numeric,
         public.finance_slim_plan(f.estimate),
         f.settlement,
         CASE WHEN f.telemetry IS NULL THEN NULL ELSE jsonb_build_object(
           'flight_time_hours', f.telemetry -> 'flight_time_hours',
           'pirep', jsonb_build_object('flight_time_hours', f.telemetry -> 'pirep' -> 'flight_time_hours')) END,
         CASE WHEN jsonb_typeof(f.divert_state) = 'object' AND f.divert_state ? 'contract'
              THEN jsonb_build_object('contract', public.finance_slim_plan(f.divert_state -> 'contract')) END
  FROM public.flights f
  WHERE f.company_id = p_company
    AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company AND c.user_id = auth.uid())
    AND f.created_at <= p_now
    AND (p_start IS NULL
         OR (f.status = 'COMPLETED' AND f.completed_at >= p_start)
         OR f.id = ANY (ARRAY(SELECT r::uuid FROM unnest(coalesce(p_ref_ids, '{}')) r
                              WHERE r ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')))
    AND (p_after_id IS NULL OR f.id > p_after_id)
  ORDER BY f.id
  LIMIT least(greatest(coalesce(p_limit, 1000), 1), 1000);
$$;
REVOKE ALL ON FUNCTION public.finance_report_flights(uuid, timestamptz, timestamptz, text[], uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_report_flights(uuid, timestamptz, timestamptz, text[], uuid, integer) TO authenticated;

-- 6) Radar: planned route of ONE live flight, loaded only when the flight is focused ---------------
-- Same visibility as get_live_radar_flights (any active flight, already public on the radar).

CREATE OR REPLACE FUNCTION public.get_live_radar_route(p_flight uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT f.route_waypoints FROM public.flights f
  WHERE f.id = p_flight AND f.status IN ('EN_ROUTE', 'DISPATCHED');
$$;
REVOKE ALL ON FUNCTION public.get_live_radar_route(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_live_radar_route(uuid) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
