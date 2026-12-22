-- 0196 · CR-101 Commodity Warehouse (magazyn produkcji boomu): magazyn, deal z fabryką, dostawy, termin przydatności, wysyłka
-- Ręczna, powtarzalna migracja (DEV → PROD), jedna transakcja. NAJPIERW ta migracja, POTEM frontend.
-- Wymaga: 0175 (CR-82 boom wspólny), 0191 (CR-96, airport_dev_state), 0192 (CR-97 freelancer), 0193 (company_cash), pg_cron,
--   oraz PROD-owych definicji z markerami CR43 w flight_quote_cargo, dispatch_flight_full, release_cancelled_mission,
--   acars_invalidate (odczyt Q1 z 2026-12-22). Łatki tekstowe zatrzymują migrację, jeśli anchor nie występuje dokładnie raz.
--
-- Zasady (decyzje Maćka 2026-12-22, audits/scheduled-routes-warehouse-2026-12-22):
--   * Tylko linie lotnicze (business_type = 'AIRLINE'). Freelancer CR-97 nie ma dostępu.
--   * Magazyn = własne otwarte FBO na lotnisku z poziomem rozwoju >= warehouse_min_level (L2, CR-65). Commercial FBO nie jest wymagane.
--     Pojemność = warehouse_capacity_kg × (poziom − min + 1). Spadek poziomu nie zabiera towaru; nowych zamówień brak.
--   * Źródło towaru: „Direct factory deal”. Osobna pula fabryczna, NIGDY wspólna pula cargo ani boom. Zamówienie tylko w trakcie
--     ACTIVE boomu na tym lotnisku, tylko kategorie eksportowe lotniska, limit kg na firmę na jeden boom.
--     Opłata z góry (sink, bez zwrotu) = fee_pct × wartość bazowa towaru na dystansie odniesienia.
--     Dostawa w transzach; odstęp skracany tak, by ostatnia transza dotarła przed końcem boomu.
--   * Każda transza = partia z terminem przydatności (warehouse_shelf_h_<kategoria>, 0 = tej kategorii nie wolno składować).
--     Przeterminowana partia przepada bez zwrotu. Wysyłka zawsze od najstarszej (FIFO).
--   * Wartość: partia ma zamrożony bonus = warehouse_locked_share × freight_boom_rate_bonus (domyślnie 0.5 × 0.30 = 15 %).
--     Wysyłka tylko do celu, który importuje kategorię; cena = stawka cargo × mnożnik kategorii × (1 + max(zamrożony, rynek)),
--     zamrożona przy dispatchu jak każda wycena. Do progu boomu w celu liczy się 50 % ładunku (warehouse_boom_credit).
--   * Towaru nie da się przekazać ani sprzedać innej firmie (brak takiego RPC; pranie SC niemożliwe).
-- Nie zmienia: zwykłych wycen i dispatchu (gałąź magazynu działa tylko z ustawionym smoothsky.warehouse), rozliczeń, pul cargo,
--   boomu CR-82, istniejących lotów i ledgera z przeszłości.
-- WYŁĄCZNIK: warehouse_enabled (domyślnie false; Admin → Economy → Commodity warehouse). Wyłączony = brak zamówień i dostaw (transze czekają).
-- ROLLBACK (najpierw frontend): UPDATE economy_config SET value='false' WHERE key='warehouse_enabled';
--   SELECT cron.unschedule('smoothsky-warehouse');  Tabele mogą zostać.
BEGIN;

DO $$ BEGIN
  IF to_regclass('public.airport_industry_booms') IS NULL THEN RAISE EXCEPTION '0196 needs 0175 (CR-82) first'; END IF;
  IF to_regclass('public.airport_dev_state') IS NULL THEN RAISE EXCEPTION '0196 needs airport_dev_state (CR-65)'; END IF;
  IF to_regprocedure('public.freelancer_module_guard()') IS NULL THEN RAISE EXCEPTION '0196 needs 0192 (CR-97) first'; END IF;
  IF to_regprocedure('public.company_cash(uuid)') IS NULL THEN RAISE EXCEPTION '0196 needs 0193 (CR-98) first'; END IF;
  IF to_regprocedure('public.airport_industry_profile(text)') IS NULL THEN RAISE EXCEPTION '0196 needs airport_industry_profile'; END IF;
  IF to_regprocedure('public.freight_cycle_signal(text,text,numeric,timestamptz)') IS NULL THEN RAISE EXCEPTION '0196 needs 0095 (CR-18)'; END IF;
  IF to_regprocedure('public.act_as(uuid)') IS NULL THEN RAISE EXCEPTION '0196 needs act_as(uuid)'; END IF;
END $$;

-- 1) Konfiguracja ---------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('warehouse_enabled',              'false', 'CR-101: Commodity warehouse. Off = no factory orders, no tranche deliveries, no shipments.'),
 ('warehouse_min_level',            '2',     'CR-101: airport development level (CR-65) needed for a warehouse at your own FBO.'),
 ('warehouse_capacity_kg',          '2000',  'CR-101: warehouse capacity at the minimum level; each level above adds the same again.'),
 ('warehouse_factory_kg_per_boom',  '3000',  'CR-101: kg one airline can order from the factories during one production boom at an airport.'),
 ('warehouse_factory_tranches',     '6',     'CR-101: a factory order arrives in this many tranches.'),
 ('warehouse_factory_tranche_hours','4',     'CR-101: hours between tranches (shortened so the last one arrives before the boom ends).'),
 ('warehouse_factory_fee_pct',      '0.10',  'CR-101: order fee as a share of the base cargo value at the reference distance, paid up front, no refund.'),
 ('warehouse_fee_ref_nm',           '500',   'CR-101: reference distance for the order fee.'),
 ('warehouse_locked_share',         '0.50',  'CR-101: share of the maximum boom bonus locked into stored goods.'),
 ('warehouse_dest_radius_nm',       '1500',  'CR-101: radius of the destination list in the warehouse window.'),
 ('warehouse_boom_credit',          '0.50',  'CR-101: share of a warehouse delivery that counts towards a boom threshold at the destination.'),
 ('warehouse_shelf_h_perishable',      '36',  'CR-101: shelf life of stored Fresh Seafood & Perishables in hours (0 = cannot be stored).'),
 ('warehouse_shelf_h_pharma_cold',     '72',  'CR-101: shelf life of stored Pharma & Cold Chain in hours (0 = cannot be stored).'),
 ('warehouse_shelf_h_electronics',     '336', 'CR-101: shelf life of stored Precision Electronics in hours (0 = cannot be stored).'),
 ('warehouse_shelf_h_aerospace_auto',  '336', 'CR-101: shelf life of stored Aerospace & Auto Parts in hours (0 = cannot be stored).'),
 ('warehouse_shelf_h_mining_offshore', '336', 'CR-101: shelf life of stored Offshore & Heavy Industry in hours (0 = cannot be stored).'),
 ('warehouse_shelf_h_ecommerce_luxury','336', 'CR-101: shelf life of stored E-Commerce & Express Luxury in hours (0 = cannot be stored).')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.warehouse_config_ok(k text, v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN k NOT LIKE 'warehouse\_%' THEN true
    WHEN k = 'warehouse_enabled' THEN jsonb_typeof(v) = 'boolean'
    WHEN v IS NULL OR jsonb_typeof(v) <> 'number' THEN false
    WHEN k LIKE 'warehouse\_shelf\_h\_%' THEN (v #>> '{}')::numeric BETWEEN 0 AND 2160
    ELSE CASE k
      WHEN 'warehouse_min_level'             THEN (v #>> '{}')::numeric BETWEEN 1 AND 5 AND mod((v #>> '{}')::numeric, 1) = 0
      WHEN 'warehouse_capacity_kg'           THEN (v #>> '{}')::numeric BETWEEN 0 AND 1000000
      WHEN 'warehouse_factory_kg_per_boom'   THEN (v #>> '{}')::numeric BETWEEN 0 AND 1000000
      WHEN 'warehouse_factory_tranches'      THEN (v #>> '{}')::numeric BETWEEN 1 AND 24 AND mod((v #>> '{}')::numeric, 1) = 0
      WHEN 'warehouse_factory_tranche_hours' THEN (v #>> '{}')::numeric BETWEEN 0.25 AND 24
      WHEN 'warehouse_factory_fee_pct'       THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'warehouse_fee_ref_nm'            THEN (v #>> '{}')::numeric BETWEEN 50 AND 5000
      WHEN 'warehouse_locked_share'          THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN 'warehouse_dest_radius_nm'        THEN (v #>> '{}')::numeric BETWEEN 100 AND 6000
      WHEN 'warehouse_boom_credit'           THEN (v #>> '{}')::numeric BETWEEN 0 AND 1
      ELSE false END
  END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'warehouse_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT warehouse_config_bounds CHECK (public.warehouse_config_ok(key, value));
  END IF;
END $$;

-- 2) Typ wpisu opłaty za zamówienie (z ŻYWEGO constraintu, wzór 0191/0195). Przychód z wysyłki idzie zwykłym rozliczeniem lotu. ----
DO $$
DECLARE d text; types text[]; add text[] := ARRAY['WAREHOUSE_FACTORY_FEE']; n int;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO d FROM pg_constraint
   WHERE conname = 'company_ledger_entry_type_check' AND conrelid = 'public.company_ledger'::regclass;
  IF d IS NULL THEN RAISE EXCEPTION 'CR-101: company_ledger_entry_type_check missing'; END IF;
  IF position('WAREHOUSE_FACTORY_FEE' IN d) > 0 THEN RETURN; END IF;
  SELECT array_agg(DISTINCT t) INTO types FROM (
    SELECT m[1] AS t FROM regexp_matches(d, '''([A-Z0-9_]+)''', 'g') m
    UNION
    SELECT trim(x) AS t FROM regexp_matches(d, '\{([A-Z0-9_,]+)\}', 'g') b, regexp_split_to_table(b[1], ',') x
  ) s WHERE t <> '';
  n := coalesce(array_length(types, 1), 0);
  IF n < 5 THEN RAISE EXCEPTION 'CR-101: could not parse the live ledger constraint: %', d; END IF;
  SELECT array_agg(DISTINCT t) INTO types FROM unnest(types || add) t;
  ALTER TABLE public.company_ledger DROP CONSTRAINT company_ledger_entry_type_check;
  EXECUTE format('ALTER TABLE public.company_ledger ADD CONSTRAINT company_ledger_entry_type_check CHECK (entry_type = ANY (%L::text[]))', types);
END $$;

-- 3) Tabele (tylko serwer: RLS bez polityk, gracze czytają przez RPC) -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.warehouse_orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL,
  airport_icao     text NOT NULL REFERENCES public.airports(icao),
  category         text NOT NULL CHECK (category IN ('PERISHABLE','PHARMA_COLD','MINING_OFFSHORE','AEROSPACE_AUTO','ELECTRONICS','ECOMMERCE_LUXURY')),
  kg_ordered       integer NOT NULL CHECK (kg_ordered > 0),
  kg_delivered     integer NOT NULL DEFAULT 0 CHECK (kg_delivered >= 0),
  tranches         integer NOT NULL CHECK (tranches BETWEEN 1 AND 24),
  tranches_done    integer NOT NULL DEFAULT 0,
  interval_minutes integer NOT NULL CHECK (interval_minutes > 0),
  next_at          timestamptz NOT NULL,
  boom_started_at  timestamptz NOT NULL,                      -- identyfikuje boom (limit kg na firmę na jeden boom)
  boom_expires_at  timestamptz NOT NULL,
  locked_pct       numeric(6,4) NOT NULL CHECK (locked_pct >= 0),
  fee_sc           numeric(14,2) NOT NULL CHECK (fee_sc >= 0),
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','CANCELLED')),
  end_reason       text CHECK (end_reason IN ('FBO_CLOSED')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  ended_at         timestamptz,
  CONSTRAINT warehouse_orders_delivered CHECK (kg_delivered <= kg_ordered AND tranches_done <= tranches)
);
CREATE INDEX IF NOT EXISTS warehouse_orders_due_idx ON public.warehouse_orders (next_at) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS warehouse_orders_company_idx ON public.warehouse_orders (company_id, airport_icao, created_at DESC);

CREATE TABLE IF NOT EXISTS public.warehouse_lots (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  airport_icao text NOT NULL REFERENCES public.airports(icao),
  category     text NOT NULL,
  order_id     uuid REFERENCES public.warehouse_orders(id) ON DELETE SET NULL,
  tranche      integer NOT NULL DEFAULT 1,
  kg           integer NOT NULL CHECK (kg > 0),
  kg_left      integer NOT NULL CHECK (kg_left >= 0),
  kg_reserved  integer NOT NULL DEFAULT 0 CHECK (kg_reserved >= 0),     -- towar na pokładzie lotu w drodze
  kg_expired   integer NOT NULL DEFAULT 0 CHECK (kg_expired >= 0),
  locked_pct   numeric(6,4) NOT NULL,
  produced_at  timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'STORED' CHECK (status IN ('STORED','EMPTY','EXPIRED')),
  CONSTRAINT warehouse_lots_kg CHECK (kg_left + kg_reserved + kg_expired <= kg),
  CONSTRAINT warehouse_lots_tranche UNIQUE (order_id, tranche)
);
CREATE INDEX IF NOT EXISTS warehouse_lots_stock_idx ON public.warehouse_lots (company_id, airport_icao, category, expires_at) WHERE status = 'STORED';
CREATE INDEX IF NOT EXISTS warehouse_lots_expiry_idx ON public.warehouse_lots (expires_at) WHERE status = 'STORED';

ALTER TABLE public.warehouse_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouse_lots   ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.warehouse_orders, public.warehouse_lots FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.warehouse_orders, public.warehouse_lots TO service_role;

DROP TRIGGER IF EXISTS a97_freelancer_module_guard ON public.warehouse_orders;
CREATE TRIGGER a97_freelancer_module_guard BEFORE INSERT ON public.warehouse_orders
  FOR EACH ROW EXECUTE FUNCTION public.freelancer_module_guard('Commodity warehouse');

-- 4) Pomocnicze ------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.wh_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT value FROM economy_config WHERE key = 'warehouse_enabled') = 'true'::jsonb, false) $$;

CREATE OR REPLACE FUNCTION public.wh_my_airline() RETURNS companies
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.* FROM companies c WHERE c.user_id = auth.uid() AND NOT c.is_personal AND c.business_type = 'AIRLINE'
   ORDER BY c.created_at LIMIT 1 $$;

CREATE OR REPLACE FUNCTION public.wh_shelf_hours(p_cat text) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT greatest(0, economy_number_or('warehouse_shelf_h_' || lower(p_cat), 0)) $$;

-- Mnożnik kategorii z CR-18 (te same klucze co freight_market_snapshot).
CREATE OR REPLACE FUNCTION public.wh_cat_multiplier(p_cat text) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT economy_number_or(CASE p_cat
    WHEN 'PERISHABLE' THEN 'freight_multiplier_perishable' WHEN 'MINING_OFFSHORE' THEN 'freight_multiplier_mining'
    WHEN 'ELECTRONICS' THEN 'freight_multiplier_electronics' WHEN 'AEROSPACE_AUTO' THEN 'freight_multiplier_aerospace'
    WHEN 'PHARMA_COLD' THEN 'freight_multiplier_pharma' ELSE 'freight_multiplier_ecommerce' END, 1) $$;

-- Bazowa wartość 1 kg na dystansie (bez bonusów, bez krzywej long-haul): kg/100 × cargo_pax_rate_ratio × fare_per_nm × NM.
CREATE OR REPLACE FUNCTION public.wh_base_unit(p_nm numeric) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT cargo_pax_rate_ratio FROM operating_rules WHERE singleton), 1)
         * economy_number_or('fare_per_nm', 0.18) * greatest(p_nm, 0) / 100 $$;

CREATE OR REPLACE FUNCTION public.wh_level(p_icao text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT level FROM airport_dev_state WHERE icao = p_icao), 1) $$;

CREATE OR REPLACE FUNCTION public.wh_capacity(p_icao text) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN wh_level(p_icao) < economy_number_or('warehouse_min_level', 2) THEN 0
    ELSE floor(economy_number_or('warehouse_capacity_kg', 2000) * (wh_level(p_icao) - economy_number_or('warehouse_min_level', 2) + 1))::int END $$;

-- Stan magazynu: towar dostępny (nieprzeterminowany), zarezerwowany na lotach i w drodze z fabryki.
CREATE OR REPLACE FUNCTION public.wh_stock(p_company uuid, p_icao text) RETURNS TABLE (stored int, reserved int, incoming int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((SELECT sum(kg_left) FROM warehouse_lots WHERE company_id = p_company AND airport_icao = p_icao AND status = 'STORED' AND expires_at > now()), 0)::int,
         coalesce((SELECT sum(kg_reserved) FROM warehouse_lots WHERE company_id = p_company AND airport_icao = p_icao AND kg_reserved > 0), 0)::int,
         coalesce((SELECT sum(kg_ordered - kg_delivered) FROM warehouse_orders WHERE company_id = p_company AND airport_icao = p_icao AND status = 'ACTIVE'), 0)::int $$;

CREATE OR REPLACE FUNCTION public.wh_post(p_company uuid, p_type text, p_delta numeric, p_desc text, p_ref text, p_key text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE old_claims text; own uuid;
BEGIN
  IF p_delta = 0 OR EXISTS (SELECT 1 FROM company_ledger WHERE idempotency_key = p_key) THEN RETURN; END IF;
  SELECT user_id INTO own FROM companies WHERE id = p_company;
  IF own IS NULL THEN RETURN; END IF;
  old_claims := act_as(own);
  PERFORM company_post(p_company, p_type, CASE WHEN p_delta > 0 THEN 'COMPANY_CASH' ELSE 'WAREHOUSE_EXPENSE' END,
                       CASE WHEN p_delta > 0 THEN 'WAREHOUSE_REVENUE' ELSE 'COMPANY_CASH' END, p_delta, p_desc, p_ref, p_key);
  PERFORM set_config('request.jwt.claims', coalesce(nullif(old_claims, ''), '{}'), true);
END $$;

-- 5) Zamówienie u fabryk (gracz) ---------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.warehouse_order(p_icao text, p_category text, p_kg integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; b airport_industry_booms%ROWTYPE; v_icao text := upper(trim(p_icao)); cat text := upper(trim(p_category));
  shelf numeric; cap int; s record; per_boom numeric; used numeric; n int; step_min int; left_min numeric; fee numeric; locked numeric;
  oid_ uuid;
BEGIN
  IF NOT wh_on() THEN RAISE EXCEPTION 'The commodity warehouse is not available right now'; END IF;
  c := wh_my_airline();
  IF c.id IS NULL THEN RAISE EXCEPTION 'The commodity warehouse needs an airline. Freelancers cannot store goods.'; END IF;
  PERFORM 1 FROM companies WHERE id = c.id FOR UPDATE;                                   -- jedno zamówienie naraz na firmę
  IF NOT EXISTS (SELECT 1 FROM company_fobs f WHERE f.company_id = c.id AND f.airport_icao = v_icao AND f.closed_at IS NULL
                   AND f.decommission_requested_at IS NULL) THEN
    RAISE EXCEPTION 'You need your own open FBO at % for a warehouse', v_icao; END IF;
  IF wh_level(v_icao) < economy_number_or('warehouse_min_level', 2) THEN
    RAISE EXCEPTION '% must reach airport level L% before it can hold a warehouse', v_icao, economy_number_or('warehouse_min_level', 2)::int; END IF;
  SELECT * INTO b FROM airport_industry_booms WHERE airport_icao = v_icao AND starts_at <= now() AND expires_at > now();
  IF NOT FOUND THEN RAISE EXCEPTION 'Factories at % take direct orders only during an active production boom', v_icao; END IF;
  IF NOT coalesce((airport_industry_profile(v_icao)->'exports') ? cat, false) THEN
    RAISE EXCEPTION '% does not produce this category', v_icao; END IF;
  shelf := wh_shelf_hours(cat);
  IF shelf <= 0 THEN RAISE EXCEPTION 'This category cannot be stored'; END IF;
  IF p_kg IS NULL OR p_kg < 1 THEN RAISE EXCEPTION 'Order at least 1 kg'; END IF;
  per_boom := economy_number_or('warehouse_factory_kg_per_boom', 3000);
  SELECT coalesce(sum(kg_ordered), 0) INTO used FROM warehouse_orders
   WHERE company_id = c.id AND airport_icao = v_icao AND boom_started_at = b.starts_at AND status <> 'CANCELLED';
  IF used + p_kg > per_boom THEN RAISE EXCEPTION 'The factories accept % kg more from you during this boom', greatest(0, per_boom - used)::int; END IF;
  cap := wh_capacity(v_icao);
  SELECT * INTO s FROM wh_stock(c.id, v_icao);
  IF s.stored + s.reserved + s.incoming + p_kg > cap THEN
    RAISE EXCEPTION 'Not enough warehouse space: % kg free', greatest(0, cap - s.stored - s.reserved - s.incoming); END IF;
  n := economy_number_or('warehouse_factory_tranches', 6)::int;
  left_min := extract(epoch FROM (b.expires_at - now())) / 60;
  -- ostatnia transza przed końcem boomu: pierwsza od razu przy następnym ticku, kolejne co step_min
  step_min := greatest(1, floor(least(economy_number_or('warehouse_factory_tranche_hours', 4) * 60, (left_min - 5) / greatest(n, 1))))::int;
  IF left_min < 15 THEN RAISE EXCEPTION 'The boom at % ends too soon for a factory order', v_icao; END IF;
  n := least(n, p_kg);
  fee := round(economy_number_or('warehouse_factory_fee_pct', 0.10) * p_kg * wh_base_unit(economy_number_or('warehouse_fee_ref_nm', 500)) * wh_cat_multiplier(cat), 2);
  IF company_cash(c.id) < fee THEN RAISE EXCEPTION 'Not enough company cash for the order fee (% SC)', fee; END IF;
  locked := round(economy_number_or('warehouse_locked_share', 0.5) * economy_number_or('freight_boom_rate_bonus', 0.30), 4);
  INSERT INTO warehouse_orders (company_id, user_id, airport_icao, category, kg_ordered, tranches, interval_minutes, next_at,
                                boom_started_at, boom_expires_at, locked_pct, fee_sc)
  VALUES (c.id, auth.uid(), v_icao, cat, p_kg, n, step_min, now(), b.starts_at, b.expires_at, locked, fee) RETURNING id INTO oid_;
  PERFORM wh_post(c.id, 'WAREHOUSE_FACTORY_FEE', -fee, format('Factory deal %s: %s kg %s', v_icao, p_kg, cat), oid_::text, 'warehouse:' || oid_ || ':FEE');
  PERFORM wh_deliver(oid_);                                                               -- pierwsza transza od razu
  RETURN jsonb_build_object('order_id', oid_, 'fee', fee, 'tranches', n, 'interval_minutes', step_min, 'locked_pct', locked);
END $$;

-- Dostawa należnych transz jednego zamówienia (tick i zamówienie). FBO zamknięte = reszta przepada.
CREATE OR REPLACE FUNCTION public.wh_deliver(p_order uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE o warehouse_orders%ROWTYPE; kg int; made int := 0; shelf numeric;
BEGIN
  SELECT * INTO o FROM warehouse_orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND OR o.status <> 'ACTIVE' THEN RETURN 0; END IF;
  IF NOT EXISTS (SELECT 1 FROM company_fobs f WHERE f.company_id = o.company_id AND f.airport_icao = o.airport_icao AND f.closed_at IS NULL) THEN
    UPDATE warehouse_orders SET status = 'CANCELLED', end_reason = 'FBO_CLOSED', ended_at = now() WHERE id = o.id;
    RETURN 0;
  END IF;
  shelf := wh_shelf_hours(o.category);
  WHILE o.tranches_done < o.tranches AND o.next_at <= now() LOOP
    kg := CASE WHEN o.tranches_done + 1 = o.tranches THEN o.kg_ordered - o.kg_delivered ELSE floor(o.kg_ordered::numeric / o.tranches)::int END;
    IF kg > 0 THEN
      -- termin przydatności liczony od chwili dostawy transzy; 0 (admin wyłączył składowanie kategorii) = partia psuje się od razu
      INSERT INTO warehouse_lots (company_id, airport_icao, category, order_id, tranche, kg, kg_left, locked_pct, produced_at, expires_at, status)
      VALUES (o.company_id, o.airport_icao, o.category, o.id, o.tranches_done + 1, kg, kg, o.locked_pct, now(),
              now() + make_interval(secs => (shelf * 3600)::double precision), CASE WHEN shelf > 0 THEN 'STORED' ELSE 'EXPIRED' END)
      ON CONFLICT (order_id, tranche) DO NOTHING;
    END IF;
    o.tranches_done := o.tranches_done + 1;
    o.kg_delivered := o.kg_delivered + greatest(kg, 0);
    o.next_at := o.next_at + make_interval(mins => o.interval_minutes);
    made := made + 1;
  END LOOP;
  UPDATE warehouse_orders SET tranches_done = o.tranches_done, kg_delivered = o.kg_delivered, next_at = o.next_at,
         status = CASE WHEN o.tranches_done >= o.tranches THEN 'COMPLETED' ELSE 'ACTIVE' END,
         ended_at = CASE WHEN o.tranches_done >= o.tranches THEN now() END
   WHERE id = o.id;
  RETURN made;
END $$;

-- 6) Tick (cron co 15 min): dostawy transz i przeterminowanie partii -----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.warehouse_tick() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; delivered int := 0; expired int := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('smoothsky.warehouse_tick')) THEN RETURN jsonb_build_object('skipped', true); END IF;
  -- przeterminowanie działa zawsze (także przy wyłączonym przełączniku), żeby towar nie leżał w nieskończoność
  -- towar na pokładzie (kg_reserved) leci dalej; partia dostaje status EXPIRED, gdy nic na niej nie zostało
  WITH x AS (
    UPDATE warehouse_lots SET kg_expired = kg_expired + kg_left, kg_left = 0,
           status = CASE WHEN kg_reserved = 0 THEN 'EXPIRED' ELSE status END
     WHERE status = 'STORED' AND expires_at <= now() AND (kg_left > 0 OR kg_reserved = 0) RETURNING 1)
  SELECT count(*) INTO expired FROM x;
  -- wysyłki, których lot zakończył się inaczej niż trigger obsługuje (np. divert) albo zniknął: po 72 h rozliczane
  FOR r IN SELECT s.id, f.status AS fs FROM warehouse_shipments s LEFT JOIN flights f ON f.id = s.flight_id
            WHERE s.status = 'IN_FLIGHT' AND s.created_at < now() - interval '72 hours'
              AND (f.id IS NULL OR f.status NOT IN ('DISPATCHED','EN_ROUTE')) LIMIT 200 LOOP
    PERFORM wh_resolve(r.id, CASE WHEN r.fs = 'CANCELLED' THEN 'RETURNED' ELSE 'LOST' END);
  END LOOP;
  IF wh_on() THEN
    FOR r IN SELECT id FROM warehouse_orders WHERE status = 'ACTIVE' AND next_at <= now() ORDER BY next_at LIMIT 500 LOOP
      delivered := delivered + wh_deliver(r.id);
    END LOOP;
  END IF;
  RETURN jsonb_build_object('delivered', delivered, 'expired', expired);
END $$;

-- 7) Odczyt dla gracza: magazyny w hubach (jedno wywołanie przy otwarciu /bases; staleTime 10 min) -------------------------------------
CREATE OR REPLACE FUNCTION public.my_warehouses() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; minl numeric := economy_number_or('warehouse_min_level', 2); hubs jsonb; cats jsonb;
BEGIN
  c := wh_my_airline();
  SELECT jsonb_object_agg(k, jsonb_build_object('shelf_h', wh_shelf_hours(k), 'multiplier', wh_cat_multiplier(k))) INTO cats
    FROM unnest(ARRAY['PERISHABLE','PHARMA_COLD','MINING_OFFSHORE','AEROSPACE_AUTO','ELECTRONICS','ECOMMERCE_LUXURY']) k;
  IF c.id IS NULL OR NOT wh_on() THEN
    RETURN jsonb_build_object('enabled', wh_on(), 'eligible', c.id IS NOT NULL, 'hubs', '[]'::jsonb, 'server_time', now());
  END IF;
  SELECT coalesce(jsonb_agg(h ORDER BY h->>'base_type', h->>'icao'), '[]'::jsonb) INTO hubs FROM (
    SELECT jsonb_build_object(
      'icao', f.airport_icao, 'base_type', f.base_type, 'level', wh_level(f.airport_icao),
      'eligible', wh_level(f.airport_icao) >= minl, 'closing', f.decommission_requested_at IS NOT NULL,
      'capacity', wh_capacity(f.airport_icao), 'stored', s.stored, 'reserved', s.reserved, 'incoming', s.incoming,
      'exports', coalesce(airport_industry_profile(f.airport_icao)->'exports', '[]'::jsonb),
      'boom', (SELECT jsonb_build_object('starts_at', b.starts_at, 'expires_at', b.expires_at,
                 'active', b.starts_at <= now() AND b.expires_at > now(),
                 'ordered_kg', (SELECT coalesce(sum(kg_ordered), 0) FROM warehouse_orders o WHERE o.company_id = c.id
                                  AND o.airport_icao = f.airport_icao AND o.boom_started_at = b.starts_at AND o.status <> 'CANCELLED'))
                 FROM airport_industry_booms b WHERE b.airport_icao = f.airport_icao AND b.expires_at > now()),
      'lots', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'category', l.category, 'kg', l.kg, 'kg_left', l.kg_left,
                 'kg_reserved', l.kg_reserved, 'kg_expired', l.kg_expired, 'locked_pct', l.locked_pct, 'produced_at', l.produced_at,
                 'expires_at', l.expires_at, 'status', CASE WHEN l.status = 'STORED' AND l.expires_at <= now() THEN 'EXPIRED' ELSE l.status END)
                 ORDER BY l.expires_at), '[]'::jsonb)
                 FROM (SELECT * FROM warehouse_lots l WHERE l.company_id = c.id AND l.airport_icao = f.airport_icao
                         AND (l.status = 'STORED' OR l.kg_reserved > 0 OR l.expires_at > now() - interval '3 days')
                       ORDER BY l.expires_at DESC LIMIT 40) l),
      'orders', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'category', o.category, 'kg_ordered', o.kg_ordered,
                 'kg_delivered', o.kg_delivered, 'tranches', o.tranches, 'tranches_done', o.tranches_done, 'next_at', o.next_at,
                 'fee_sc', o.fee_sc, 'status', o.status, 'created_at', o.created_at) ORDER BY o.created_at DESC), '[]'::jsonb)
                 FROM (SELECT * FROM warehouse_orders o WHERE o.company_id = c.id AND o.airport_icao = f.airport_icao
                         AND (o.status = 'ACTIVE' OR o.created_at > now() - interval '3 days') ORDER BY o.created_at DESC LIMIT 10) o),
      'shipments', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'category', s.category, 'kg', s.kg, 'destination', s.destination_icao,
                 'status', s.status, 'flight_id', s.flight_id, 'created_at', s.created_at) ORDER BY s.created_at DESC), '[]'::jsonb)
                 FROM (SELECT * FROM warehouse_shipments s WHERE s.company_id = c.id AND s.origin_icao = f.airport_icao
                         AND (s.status = 'IN_FLIGHT' OR s.resolved_at > now() - interval '3 days') ORDER BY s.created_at DESC LIMIT 10) s),
      'aircraft', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'registration', a.registration, 'model', t.model,
                 'is_freighter', coalesce(t.is_freighter, false), 'cargo_kg', t.cargo_kg, 'pax', t.pax) ORDER BY t.is_freighter DESC, t.cargo_kg DESC), '[]'::jsonb)
                 FROM (SELECT * FROM fleet_aircraft a WHERE a.company_id = c.id AND a.location_icao = f.airport_icao AND a.status = 'AVAILABLE' LIMIT 30) a
                 JOIN aircraft_types t ON t.id = a.aircraft_type_id)
    ) AS h
    FROM company_fobs f CROSS JOIN LATERAL wh_stock(c.id, f.airport_icao) s
   WHERE f.company_id = c.id AND f.closed_at IS NULL
  ) z;
  RETURN jsonb_build_object('enabled', true, 'eligible', true, 'shipping', true, 'hubs', hubs, 'categories', cats,
    'rules', jsonb_build_object(
      'min_level', minl, 'capacity_kg', economy_number_or('warehouse_capacity_kg', 2000),
      'per_boom_kg', economy_number_or('warehouse_factory_kg_per_boom', 3000),
      'tranches', economy_number_or('warehouse_factory_tranches', 6), 'tranche_hours', economy_number_or('warehouse_factory_tranche_hours', 4),
      'fee_pct', economy_number_or('warehouse_factory_fee_pct', 0.10), 'fee_ref_nm', economy_number_or('warehouse_fee_ref_nm', 500),
      'fee_per_kg_base', round(wh_base_unit(economy_number_or('warehouse_fee_ref_nm', 500)) * economy_number_or('warehouse_factory_fee_pct', 0.10), 6),
      'locked_pct', round(economy_number_or('warehouse_locked_share', 0.5) * economy_number_or('freight_boom_rate_bonus', 0.30), 4),
      'radius_nm', economy_number_or('warehouse_dest_radius_nm', 1500), 'boom_credit', economy_number_or('warehouse_boom_credit', 0.5)),
    'server_time', now());
END $$;

-- 8) Cele dostaw (modal; jedno wywołanie po otwarciu, LIMIT 20). p_category NULL = kategorie, które leżą w magazynie.
--    Szacunek bez krzywej long-haul, short-hop i reputacji; dokładną cenę daje warehouse_shipment_quote / dispatch.
CREATE OR REPLACE FUNCTION public.warehouse_destinations(p_icao text, p_category text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; v_icao text := upper(trim(p_icao)); cats text[]; o airports%ROWTYPE;
  rad numeric := economy_number_or('warehouse_dest_radius_nm', 1500); dlat numeric; dlon numeric; cyc numeric; rows_ jsonb;
  locked numeric := round(economy_number_or('warehouse_locked_share', 0.5) * economy_number_or('freight_boom_rate_bonus', 0.30), 4);
  match_cap numeric := economy_number_or('freight_high_demand_bonus', 0.20); maxb numeric := greatest(0, economy_number_or('freight_max_multiplier', 1.5) - 1);
BEGIN
  c := wh_my_airline();
  IF c.id IS NULL OR NOT wh_on() THEN RETURN '[]'::jsonb; END IF;
  IF NOT EXISTS (SELECT 1 FROM company_fobs f WHERE f.company_id = c.id AND f.airport_icao = v_icao AND f.closed_at IS NULL) THEN RETURN '[]'::jsonb; END IF;
  IF p_category IS NOT NULL THEN cats := ARRAY[upper(trim(p_category))];
  ELSE SELECT array_agg(DISTINCT l.category) INTO cats FROM warehouse_lots l
        WHERE l.company_id = c.id AND l.airport_icao = v_icao AND l.status = 'STORED' AND l.expires_at > now() AND l.kg_left > 0;
  END IF;
  IF cats IS NULL THEN RETURN '[]'::jsonb; END IF;
  SELECT * INTO o FROM airports WHERE airports.icao = v_icao;
  IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  cyc := economy_number_or('freight_cycle_hours', 12);
  dlat := rad / 60.0;
  dlon := rad / greatest(60.0 * cos(radians(least(abs(o.lat), 85))), 1);
  WITH box AS MATERIALIZED (
    SELECT a.icao, a.name, a.size, round(airport_distance_nm(o.lat, o.lon, a.lat, a.lon)::numeric) AS nm
      FROM airports a
     WHERE a.icao <> o.icao AND a.size >= 3 AND a.lat BETWEEN o.lat - dlat AND o.lat + dlat
       AND (abs(o.lon) + dlon > 180 OR a.lon BETWEEN o.lon - dlon AND o.lon + dlon)
     ORDER BY a.size DESC LIMIT 400
  ), fit AS MATERIALIZED (
    SELECT b.*, ARRAY(SELECT x FROM jsonb_array_elements_text(airport_industry_profile(b.icao)->'imports') x WHERE x = ANY (cats)) AS needs
      FROM box b WHERE b.nm BETWEEN 50 AND rad
  ), scored AS (
    SELECT f.*, (freight_cycle_signal(f.icao, 'demand', cyc, now())->>'ratio')::numeric AS demand FROM fit f WHERE cardinality(f.needs) > 0
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('icao', x.icao, 'name', x.name, 'nm', x.nm, 'needs', to_jsonb(x.needs),
           'demand_pct', round(x.demand, 3), 'market_pct', x.mkt, 'bonus_pct', greatest(locked, x.mkt),
           'boom', EXISTS (SELECT 1 FROM airport_industry_booms bb WHERE bb.airport_icao = x.icao AND bb.starts_at <= now() AND bb.expires_at > now()),
           'est_per_kg', round(wh_base_unit(x.nm) * (SELECT max(wh_cat_multiplier(n)) FROM unnest(x.needs) n) * (1 + greatest(locked, x.mkt)), 4))
           ORDER BY x.demand DESC, x.nm), '[]'::jsonb)
    INTO rows_
    FROM (SELECT s.*, round(least(maxb, greatest(0, least(1, s.demand)) * match_cap), 4) AS mkt FROM scored s ORDER BY s.demand DESC, s.nm LIMIT 20) x;
  RETURN rows_;
END $$;

-- 9) CZĘŚĆ B: wysyłka z magazynu ------------------------------------------------------------------------------------------------
-- Przepływ: dispatch_warehouse_shipment() rezerwuje partie FIFO (FOR UPDATE), zakłada wysyłkę PENDING i woła zwykły
-- dispatch_flight_loaded z cargo_kg = 0 oraz smoothsky.warehouse = id wysyłki. flight_quote_cargo (łatka /*CR101:route*/) kieruje
-- taką wycenę do flight_quote_warehouse: ładunek = towar z magazynu, cena zamrożona przy dispatchu jak każda wycena
-- (max(zamrożony bonus partii, bieżący rynek celu)), cargo_pool = 'WAREHOUSE'. Wspólne pule cargo i terminal freighterów
-- nie są ani obciążane (łatka /*CR101:debit*/), ani zasilane przy anulowaniu (/*CR101:credit*/, /*CR101:acars*/).
-- Anulowanie = towar wraca do tych samych partii dokładnie raz; lądowanie = towar zużyty; ABANDONED = towar stracony.
-- Do progu boomu w celu liczy się warehouse_boom_credit (50 %) ładunku (freight_load.specialist_kg).
CREATE TABLE IF NOT EXISTS public.warehouse_shipments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL,
  origin_icao      text NOT NULL,
  destination_icao text NOT NULL,
  category         text NOT NULL,
  kg               integer NOT NULL CHECK (kg > 0),
  locked_pct       numeric(6,4) NOT NULL,
  flight_id        uuid UNIQUE,
  status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','IN_FLIGHT','DELIVERED','RETURNED','LOST')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz
);
CREATE INDEX IF NOT EXISTS warehouse_shipments_open_idx ON public.warehouse_shipments (created_at) WHERE status IN ('PENDING','IN_FLIGHT');
CREATE TABLE IF NOT EXISTS public.warehouse_shipment_lots (
  shipment_id uuid NOT NULL REFERENCES public.warehouse_shipments(id) ON DELETE CASCADE,
  lot_id      uuid NOT NULL REFERENCES public.warehouse_lots(id) ON DELETE CASCADE,
  kg          integer NOT NULL CHECK (kg > 0),
  PRIMARY KEY (shipment_id, lot_id)
);
ALTER TABLE public.warehouse_shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouse_shipment_lots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.warehouse_shipments, public.warehouse_shipment_lots FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.warehouse_shipments, public.warehouse_shipment_lots TO service_role;

-- Bieżący rynek celu (jak freight_market_snapshot: pełny cel = popyt 100 %; aktywny boom w porcie wylotu = sufit boomu).
CREATE OR REPLACE FUNCTION public.wh_live_pct(p_origin text, p_destination text) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE cap numeric := coalesce(cargo_capacity(p_destination), 0); demand numeric;
BEGIN
  demand := CASE WHEN cap > 0 AND cargo_stock(p_destination) >= cap - 0.000001 THEN 1
    ELSE (freight_cycle_signal(p_destination, 'demand', economy_number_or('freight_cycle_hours', 12), now())->>'ratio')::numeric END;
  RETURN freight_demand_bonus(demand,
    CASE WHEN airport_boom_active(p_origin) THEN economy_number_or('freight_boom_rate_bonus', 0.30) ELSE economy_number_or('freight_high_demand_bonus', 0.20) END,
    greatest(0, economy_number_or('freight_max_multiplier', 1.5) - 1));
END $$;

-- Wycena ładunku z magazynu. smoothsky.warehouse = {"shipment": uuid} (dispatch) albo {"preview": {...}} (podgląd; strażnik nie
-- przepuści takiej wyceny do tabeli flights).
CREATE OR REPLACE FUNCTION public.flight_quote_warehouse(q jsonb, p_aircraft uuid, p_destination text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE w jsonb := nullif(current_setting('smoothsky.warehouse', true), '')::jsonb; s warehouse_shipments%ROWTYPE;
  r operating_rules%ROWTYPE; f fleet_aircraft%ROWTYPE; t aircraft_types%ROWTYPE; fr boolean; pax int; kg numeric; cap numeric;
  room numeric; cat text; locked numeric; live numeric; bonus numeric; fare numeric; base_unit numeric; mult numeric; unit numeric;
  cargo_rev numeric; revenue numeric; landing numeric; handling numeric; hd numeric; credit numeric; preview boolean := false; sid uuid;
BEGIN
  IF w ? 'shipment' THEN
    SELECT * INTO s FROM warehouse_shipments WHERE id = (w->>'shipment')::uuid AND status = 'PENDING';
    IF NOT FOUND THEN RAISE EXCEPTION 'Warehouse shipment is not prepared'; END IF;
    kg := s.kg; cat := s.category; locked := s.locked_pct; sid := s.id;
  ELSIF w ? 'preview' THEN
    preview := true; kg := (w->'preview'->>'kg')::numeric; cat := w->'preview'->>'category'; locked := coalesce((w->'preview'->>'locked_pct')::numeric, 0);
  ELSE RAISE EXCEPTION 'Warehouse shipment is not prepared'; END IF;
  SELECT * INTO r FROM operating_rules WHERE singleton;
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft;
  SELECT * INTO t FROM aircraft_types WHERE id = f.aircraft_type_id;
  IF NOT preview AND (f.company_id <> s.company_id OR f.location_icao <> s.origin_icao OR p_destination <> s.destination_icao) THEN
    RAISE EXCEPTION 'Warehouse shipment does not match this aircraft or route'; END IF;
  fr := coalesce(t.is_freighter, false);
  pax := CASE WHEN fr THEN 0 ELSE coalesce((q->>'passengers')::int, 0) END;
  cap := coalesce(t.cargo_kg, 0);
  IF kg > cap THEN RAISE EXCEPTION 'The hold takes at most % kg', floor(cap); END IF;
  room := (q->'weight_budget'->>'available_payload_kg')::numeric - pax * (q->'weight_budget'->>'passenger_weight_kg')::numeric;
  IF kg > room THEN RAISE EXCEPTION 'Payload exceeds MTOW: at most % kg of goods with % passengers and this fuel', greatest(0, floor(room)), pax; END IF;
  live := wh_live_pct(f.location_icao, p_destination);
  bonus := greatest(locked, live);
  fare := (q->>'distance_nm')::numeric * (q->'rules'->>'fare_per_nm')::numeric + coalesce((q->'short_hop_charter'->>'rate')::numeric, 0);
  base_unit := r.cargo_pax_rate_ratio * fare / 100 * coalesce((q->'reputation'->>'cargo_rate_mult')::numeric, 1);
  mult := wh_cat_multiplier(cat);
  unit := base_unit * mult * (1 + bonus);
  cargo_rev := round(kg * unit, 2);
  revenue := CASE WHEN fr THEN cargo_rev ELSE coalesce((q->>'revenue')::numeric, 0) + cargo_rev END;
  hd := ((coalesce((q->'fob_discounts'->>'handling_origin')::numeric, 0) + coalesce((q->'fob_discounts'->>'handling_destination')::numeric, 0)) / 2);
  IF fr THEN
    landing := round((q->>'landing_fee')::numeric * (1 - r.cargo_airport_fee_discount), 2);
    handling := round(revenue * economy_number('handling_rate') * 2 * (1 - hd) * (1 - r.cargo_airport_fee_discount), 2);
  ELSE
    landing := (q->>'landing_fee')::numeric;
    handling := round(revenue * economy_number('handling_rate') * 2 * (1 - hd), 2);
  END IF;
  credit := floor(kg * economy_number_or('warehouse_boom_credit', 0.5));
  RETURN public.remote_airport_quote(public.finalize_flight_weight(q || jsonb_build_object(
    'passengers', pax, 'cargo_kg', kg, 'cargo_capacity_kg', cap, 'cargo_revenue', cargo_rev,
    'ticket_revenue', CASE WHEN fr THEN 0 ELSE coalesce((q->>'revenue')::numeric, 0) END, 'revenue', revenue, 'all_cargo', fr,
    'landing_fee', landing, 'handling_fee', handling,
    'net', revenue - (q->>'fuel_cost')::numeric - landing - handling - (q->>'maintenance')::numeric,
    'cargo_pool', 'WAREHOUSE',
    'warehouse', jsonb_build_object('shipment_id', sid, 'preview', preview, 'category', cat, 'kg', kg, 'locked_pct', locked,
                                    'live_pct', live, 'bonus_pct', bonus, 'unit_revenue', round(unit, 6), 'boom_credit_kg', credit),
    'freight_load', jsonb_build_object('specialist_kg', credit, 'air_mail_kg', 0, 'warehouse_kg', kg, 'category', cat,
      'category_multiplier', mult, 'demand_bonus_pct', bonus, 'specialist_unit_revenue', unit, 'air_mail_unit_revenue', 0,
      'specialist_revenue', cargo_rev, 'air_mail_revenue', 0),
    'freight_match', credit > 0, 'freight_match_categories', jsonb_build_array(cat), 'freight_boom_active', false,
    'freight_bonus_pct', bonus, 'freight_bonus', round(kg * base_unit * mult * bonus, 2)
  )), p_destination);
END $$;

-- Strażnik: żaden lot z ładunkiem z magazynu nie powstanie bez przygotowanej wysyłki (podgląd nigdy nie zostaje dispatchem).
CREATE OR REPLACE FUNCTION public.warehouse_flight_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF coalesce(NEW.estimate->>'cargo_pool', '') = 'WAREHOUSE' AND NOT EXISTS (
       SELECT 1 FROM warehouse_shipments s WHERE s.id = nullif(NEW.estimate->'warehouse'->>'shipment_id', '')::uuid
          AND s.status = 'PENDING' AND s.company_id = NEW.company_id AND s.origin_icao = NEW.origin_icao
          AND s.destination_icao = NEW.destination_icao AND s.kg = (NEW.estimate->>'cargo_kg')::numeric) THEN
    RAISE EXCEPTION 'Warehouse cargo needs a prepared shipment';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS a1_warehouse_flight_guard ON public.flights;
CREATE TRIGGER a1_warehouse_flight_guard BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.warehouse_flight_guard();

-- Rezerwacja FIFO (najkrótszy termin najpierw). Zwraca ważony zamrożony bonus.
CREATE OR REPLACE FUNCTION public.wh_reserve(p_shipment uuid, p_company uuid, p_icao text, p_cat text, p_kg int) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l record; need int := p_kg; take int; wsum numeric := 0;
BEGIN
  FOR l IN SELECT * FROM warehouse_lots WHERE company_id = p_company AND airport_icao = p_icao AND category = p_cat
              AND status = 'STORED' AND expires_at > now() AND kg_left > 0 ORDER BY expires_at, produced_at, id FOR UPDATE LOOP
    EXIT WHEN need <= 0;
    take := least(need, l.kg_left);
    UPDATE warehouse_lots SET kg_left = kg_left - take, kg_reserved = kg_reserved + take WHERE id = l.id;
    INSERT INTO warehouse_shipment_lots (shipment_id, lot_id, kg) VALUES (p_shipment, l.id, take);
    wsum := wsum + take * l.locked_pct; need := need - take;
  END LOOP;
  IF need > 0 THEN RAISE EXCEPTION 'Only % kg of this category is in the warehouse', p_kg - need; END IF;
  RETURN round(wsum / p_kg, 4);
END $$;

-- Zamknięcie wysyłki dokładnie raz. RETURNED = towar wraca do tych samych partii (partia już przeterminowana → kg_expired).
CREATE OR REPLACE FUNCTION public.wh_resolve(p_shipment uuid, p_result text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s warehouse_shipments%ROWTYPE; x record;
BEGIN
  SELECT * INTO s FROM warehouse_shipments WHERE id = p_shipment FOR UPDATE;
  IF NOT FOUND OR s.status NOT IN ('PENDING','IN_FLIGHT') THEN RETURN; END IF;
  FOR x IN SELECT sl.kg, l.id, l.expires_at FROM warehouse_shipment_lots sl JOIN warehouse_lots l ON l.id = sl.lot_id
            WHERE sl.shipment_id = s.id ORDER BY l.id FOR UPDATE OF l LOOP
    IF p_result = 'RETURNED' AND x.expires_at > now() THEN
      UPDATE warehouse_lots SET kg_reserved = kg_reserved - x.kg, kg_left = kg_left + x.kg, status = 'STORED' WHERE id = x.id;
    ELSIF p_result = 'RETURNED' THEN
      UPDATE warehouse_lots SET kg_reserved = kg_reserved - x.kg, kg_expired = kg_expired + x.kg WHERE id = x.id;
    ELSE
      UPDATE warehouse_lots SET kg_reserved = kg_reserved - x.kg WHERE id = x.id;
    END IF;
    UPDATE warehouse_lots SET status = CASE WHEN expires_at <= now() THEN 'EXPIRED' ELSE 'EMPTY' END
     WHERE id = x.id AND kg_left = 0 AND kg_reserved = 0;
  END LOOP;
  UPDATE warehouse_shipments SET status = p_result, resolved_at = now() WHERE id = s.id;
END $$;

CREATE OR REPLACE FUNCTION public.warehouse_flight_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE sid uuid;
BEGIN
  SELECT id INTO sid FROM warehouse_shipments WHERE flight_id = NEW.id AND status = 'IN_FLIGHT';
  IF sid IS NOT NULL THEN
    PERFORM wh_resolve(sid, CASE NEW.status WHEN 'COMPLETED' THEN 'DELIVERED' WHEN 'CANCELLED' THEN 'RETURNED' ELSE 'LOST' END);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS warehouse_flight_status ON public.flights;
CREATE TRIGGER warehouse_flight_status AFTER UPDATE OF status ON public.flights FOR EACH ROW
  WHEN (NEW.status IN ('COMPLETED','CANCELLED','ABANDONED') AND OLD.status IS DISTINCT FROM NEW.status
        AND coalesce(NEW.estimate->>'cargo_pool', '') = 'WAREHOUSE')
  EXECUTE FUNCTION public.warehouse_flight_status();

-- Dispatch z magazynu (gracz). Jedna transakcja: rezerwacja, zwykły dispatch, kontrola wyniku.
CREATE OR REPLACE FUNCTION public.dispatch_warehouse_shipment(p_aircraft uuid, p_destination text, p_flight_number text, p_category text,
  p_kg integer, p_target_fuel_gal numeric DEFAULT NULL, p_passengers integer DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; f fleet_aircraft%ROWTYPE; dest text := upper(trim(p_destination)); cat text := upper(trim(p_category));
  sid uuid; locked numeric; fid uuid; est jsonb;
BEGIN
  IF NOT wh_on() THEN RAISE EXCEPTION 'The commodity warehouse is not available right now'; END IF;
  c := wh_my_airline();
  IF c.id IS NULL THEN RAISE EXCEPTION 'The commodity warehouse needs an airline'; END IF;
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft AND company_id = c.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM company_fobs x WHERE x.company_id = c.id AND x.airport_icao = f.location_icao AND x.closed_at IS NULL) THEN
    RAISE EXCEPTION 'The aircraft must be at one of your FBOs with a warehouse'; END IF;
  IF NOT coalesce((airport_industry_profile(dest)->'imports') ? cat, false) THEN
    RAISE EXCEPTION '% does not import this category: only matched destinations take warehouse goods', dest; END IF;
  IF p_kg IS NULL OR p_kg < 1 THEN RAISE EXCEPTION 'Load at least 1 kg'; END IF;
  INSERT INTO warehouse_shipments (company_id, user_id, origin_icao, destination_icao, category, kg, locked_pct)
  VALUES (c.id, auth.uid(), f.location_icao, dest, cat, p_kg, 0) RETURNING id INTO sid;
  locked := wh_reserve(sid, c.id, f.location_icao, cat, p_kg);
  UPDATE warehouse_shipments SET locked_pct = locked WHERE id = sid;
  PERFORM set_config('smoothsky.warehouse', jsonb_build_object('shipment', sid)::text, true);
  fid := dispatch_flight_loaded(p_aircraft, dest, coalesce(p_flight_number, ''), 0, false, NULL, p_target_fuel_gal, p_passengers);
  PERFORM set_config('smoothsky.warehouse', '', true);
  SELECT estimate INTO est FROM flights WHERE id = fid;
  IF coalesce(est->>'cargo_pool', '') <> 'WAREHOUSE' OR (est->>'cargo_kg')::numeric <> p_kg THEN
    RAISE EXCEPTION 'Warehouse load could not be dispatched'; END IF;
  UPDATE warehouse_shipments SET status = 'IN_FLIGHT', flight_id = fid WHERE id = sid;
  RETURN fid;
END $$;

-- Podgląd wyceny bez zapisu (ta sama funkcja wyceny w trybie preview).
CREATE OR REPLACE FUNCTION public.warehouse_shipment_quote(p_aircraft uuid, p_destination text, p_category text, p_kg integer,
  p_target_fuel_gal numeric DEFAULT NULL, p_passengers integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; f fleet_aircraft%ROWTYPE; dest text := upper(trim(p_destination)); cat text := upper(trim(p_category));
  locked numeric; have int; q jsonb;
BEGIN
  IF NOT wh_on() THEN RETURN jsonb_build_object('error', 'The commodity warehouse is not available right now'); END IF;
  c := wh_my_airline();
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft AND company_id = c.id;
  IF c.id IS NULL OR NOT FOUND THEN RETURN jsonb_build_object('error', 'Aircraft not found'); END IF;
  IF NOT coalesce((airport_industry_profile(dest)->'imports') ? cat, false) THEN
    RETURN jsonb_build_object('error', dest || ' does not import this category'); END IF;
  IF p_kg IS NULL OR p_kg < 1 THEN RETURN jsonb_build_object('error', 'Load at least 1 kg'); END IF;
  -- FIFO jak wh_reserve, tylko liczone: ważony bonus z partii, które poleciałyby tym lotem
  SELECT coalesce(sum(least(kg_left, p_kg - before)), 0), sum(least(kg_left, p_kg - before) * locked_pct) / nullif(sum(least(kg_left, p_kg - before)), 0)
    INTO have, locked
    FROM (SELECT kg_left, locked_pct, coalesce(sum(kg_left) OVER (ORDER BY expires_at, produced_at, id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
            FROM warehouse_lots WHERE company_id = c.id AND airport_icao = f.location_icao AND category = cat
             AND status = 'STORED' AND expires_at > now() AND kg_left > 0) z
   WHERE z.before < p_kg;
  IF have < p_kg THEN RETURN jsonb_build_object('error', format('Only %s kg of this category is in the warehouse', have)); END IF;
  BEGIN
    PERFORM set_target_fuel(p_aircraft, p_target_fuel_gal);
    PERFORM set_selected_passengers(p_passengers);
    PERFORM set_config('smoothsky.cargo', jsonb_build_object('cargo_kg', 0, 'all_cargo', false, 'mission', NULL)::text, true);
    PERFORM set_config('smoothsky.warehouse', jsonb_build_object('preview', jsonb_build_object('kg', p_kg, 'category', cat, 'locked_pct', round(locked, 4)))::text, true);
    q := public.cr48_ownership_terms(p_aircraft, flight_quote_cargo(p_aircraft, dest));
  EXCEPTION WHEN raise_exception THEN
    PERFORM set_config('smoothsky.warehouse', '', true); PERFORM set_config('smoothsky.cargo', '', true);
    PERFORM set_config('smoothsky.passengers', '', true); PERFORM set_config('smoothsky.target_fuel', '', true);
    RETURN jsonb_build_object('error', SQLERRM);
  END;
  PERFORM set_config('smoothsky.warehouse', '', true); PERFORM set_config('smoothsky.cargo', '', true);
  PERFORM set_config('smoothsky.passengers', '', true); PERFORM set_config('smoothsky.target_fuel', '', true);
  RETURN jsonb_build_object('error', NULL, 'passengers', q->'passengers', 'cargo_kg', q->'cargo_kg', 'revenue', q->'revenue',
    'cargo_revenue', q->'cargo_revenue', 'net', q->'net', 'distance_nm', q->'distance_nm', 'minutes', q->'minutes',
    'warehouse', q->'warehouse', 'available_payload_kg', q->'weight_budget'->'available_payload_kg');
END $$;

-- 10) Łatki funkcji PROD (anchor musi wystąpić dokładnie raz; marker = już załatane, powtórka nic nie robi) --------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr101_patch(fn text, marker text, anchor text, repl text) RETURNS void LANGUAGE plpgsql AS $p$
DECLARE src text := pg_get_functiondef(('public.' || fn)::regprocedure);
BEGIN
  IF position(marker IN src) > 0 THEN RETURN; END IF;
  IF (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR101: % — anchor missing or not unique', fn; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;
SELECT pg_temp.cr101_patch('flight_quote_cargo(uuid,text)', '/*CR101:route*/', ' /*CR43:route*/',
  $r$ /*CR101:route*/ IF nullif(current_setting('smoothsky.warehouse',true),'') IS NOT NULL AND nullif(coalesce(opt->>'mission',''),'') IS NULL AND nullif(coalesce(opt->>'coop_leg',''),'') IS NULL THEN RETURN public.flight_quote_warehouse(q,p_aircraft,p_destination); END IF;
 /*CR43:route*/$r$);
SELECT pg_temp.cr101_patch('dispatch_flight_full(uuid,text,text,integer,boolean,uuid)', '/*CR101:debit*/',
  $a$ELSIF coalesce((est->>'cargo_kg')::numeric,0) > 0 AND est->>'cargo_pool'='FREIGHTER' THEN /*CR43:debit*/$a$,
  $r$ELSIF est->>'cargo_pool'='WAREHOUSE' THEN NULL; /*CR101:debit*/
  ELSIF coalesce((est->>'cargo_kg')::numeric,0) > 0 AND est->>'cargo_pool'='FREIGHTER' THEN /*CR43:debit*/$r$);
SELECT pg_temp.cr101_patch('release_cancelled_mission()', '/*CR101:credit*/',
  $a$IF coalesce((OLD.estimate->>'cargo_kg')::numeric,0) > 0 AND OLD.estimate->>'mission_id' IS NULL AND OLD.estimate->>'cargo_pool'='FREIGHTER' THEN /*CR43:credit*/$a$,
  $r$IF OLD.estimate->>'cargo_pool'='WAREHOUSE' THEN NULL; /*CR101:credit*/
    ELSIF coalesce((OLD.estimate->>'cargo_kg')::numeric,0) > 0 AND OLD.estimate->>'mission_id' IS NULL AND OLD.estimate->>'cargo_pool'='FREIGHTER' THEN /*CR43:credit*/$r$);
SELECT pg_temp.cr101_patch('acars_invalidate(flights,text,jsonb)', '/*CR101:acars*/',
  $a$AND coalesce(f.estimate->>'cargo_pool','')<>'FREIGHTER' /*CR43:acars*/$a$,
  $r$AND coalesce(f.estimate->>'cargo_pool','')<>'FREIGHTER' /*CR43:acars*/ AND coalesce(f.estimate->>'cargo_pool','')<>'WAREHOUSE' /*CR101:acars*/$r$);

-- 11) Uprawnienia i cron ------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.wh_on(), public.wh_my_airline(), public.wh_shelf_hours(text), public.wh_cat_multiplier(text),
  public.wh_base_unit(numeric), public.wh_level(text), public.wh_capacity(text), public.wh_stock(uuid, text),
  public.wh_post(uuid, text, numeric, text, text, text), public.wh_deliver(uuid), public.warehouse_tick(),
  public.warehouse_order(text, text, integer), public.my_warehouses(), public.warehouse_destinations(text, text),
  public.warehouse_config_ok(text, jsonb), public.wh_live_pct(text, text), public.flight_quote_warehouse(jsonb, uuid, text),
  public.warehouse_flight_guard(), public.wh_reserve(uuid, uuid, text, text, integer), public.wh_resolve(uuid, text),
  public.warehouse_flight_status(), public.dispatch_warehouse_shipment(uuid, text, text, text, integer, numeric, integer),
  public.warehouse_shipment_quote(uuid, text, text, integer, numeric, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_config_ok(text, jsonb) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.warehouse_order(text, text, integer), public.my_warehouses(), public.warehouse_destinations(text, text),
  public.dispatch_warehouse_shipment(uuid, text, text, text, integer, numeric, integer),
  public.warehouse_shipment_quote(uuid, text, text, integer, numeric, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_tick() TO service_role;

DO $$ BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'smoothsky-warehouse';
  PERFORM cron.schedule('smoothsky-warehouse', '*/15 * * * *', 'SELECT public.warehouse_tick()');
END $$;

COMMIT;

-- Kontrola (tylko odczyt)
SELECT key, value FROM public.economy_config WHERE key LIKE 'warehouse\_%' ORDER BY key;
SELECT jobname, schedule FROM cron.job WHERE jobname = 'smoothsky-warehouse';
