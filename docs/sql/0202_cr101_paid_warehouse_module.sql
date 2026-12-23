-- 0202 · CR-101b: magazyn jako płatny moduł FBO
-- Ręczna, powtarzalna migracja (Supabase SQL Editor → PROD). Jedna transakcja: błąd = nic się nie zmienia. Wymaga 0196, 0173, 0131, 0130, 0129.
--
-- Co się zmienia:
--   * company_fobs.has_warehouse (domyślnie false). Zakup: install_warehouse_module(base) — 1 500 SC jednorazowo (FOB_MODULE, liczy się do
--     sunk cost / salvage jak inne moduły) i 50 SC tygodniowo w fob_weekly_cost (FOB_UPKEEP, zdrowie finansowe, pro rata CR-46).
--     Ceny płaskie jak Fuel / Maintenance: fob_warehouse_setup, fob_warehouse_upkeep (Admin → FBO & HQ).
--   * Bez wymogu L2: warehouse_min_level 2 → 1 (tylko przy pierwszym uruchomieniu; później decyduje admin). Pojemność = 2 000 kg × poziom.
--   * NOWE zamówienia w fabrykach wymagają modułu. Towar już zamówiony lub złożony przed migracją: transze dojeżdżają i można go wysłać.
--   * Odczyty publiczne dostają jedno pole bool (rejestr FBO, panel lotniska, dossier, podgląd zamknięcia). Bez nowych zapytań.
-- Nie rusza: flight_quote*, dispatch, zamrożonych wycen, rozliczonych lotów, istniejących wpisów ledgera, manage_fob.
-- UWAGA: ponowne uruchomienie 0196 nadpisuje warehouse_order i my_warehouses → potem uruchom jeszcze raz 0202.
--
-- ROLLBACK (najpierw frontend): uruchom ponownie 0196; UPDATE company_fobs SET has_warehouse = false (zdejmuje opłatę tygodniową);
--   UPDATE economy_config SET value = '2' WHERE key = 'warehouse_min_level';
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.warehouse_order(text,text,integer)') IS NULL THEN RAISE EXCEPTION '0202 needs 0196 (CR-101) first'; END IF;
  IF to_regprocedure('public.cr45_upkeep(integer,text)') IS NULL THEN RAISE EXCEPTION '0202 needs 0173 (CR-45) first'; END IF;
  IF to_regprocedure('public.public_fbo_airport(text)') IS NULL THEN RAISE EXCEPTION '0202 needs 0131 (CR-35) first'; END IF;
  IF to_regprocedure('public.airport_traffic_summary(text,integer)') IS NULL THEN RAISE EXCEPTION '0202 needs 0130 (CR-44) first'; END IF;
  IF to_regprocedure('public.fob_decommission_preview(uuid)') IS NULL THEN RAISE EXCEPTION '0202 needs 0129 (CR-46) first'; END IF;
END $$;

-- 1) Kolumna i ceny ---------------------------------------------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'company_fobs' AND column_name = 'has_warehouse') THEN
    ALTER TABLE public.company_fobs ADD COLUMN has_warehouse boolean NOT NULL DEFAULT false;
    UPDATE public.economy_config SET value = '1'::jsonb,
           description = 'CR-101: airport development level (CR-65) needed for the warehouse module. 1 = every airport.'
     WHERE key = 'warehouse_min_level' AND value = '2'::jsonb;
  END IF;
END $$;

INSERT INTO public.economy_config (key, value, description) VALUES
 ('fob_warehouse_setup',  '1500', 'CR-101b: one-time price of the Commodity warehouse module of one FBO (flat, no airport size multiplier).'),
 ('fob_warehouse_upkeep', '50',   'CR-101b: weekly upkeep of the Commodity warehouse module, part of the FBO upkeep.')
ON CONFLICT (key) DO NOTHING;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fob_warehouse_config_bounds' AND conrelid = 'public.economy_config'::regclass) THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT fob_warehouse_config_bounds CHECK (
      CASE WHEN key NOT IN ('fob_warehouse_setup', 'fob_warehouse_upkeep') THEN true
           WHEN value IS NULL OR jsonb_typeof(value) <> 'number' THEN false
           ELSE (value #>> '{}')::numeric BETWEEN 0 AND 1000000 END);
  END IF;
END $$;

-- 2) Zakup modułu (gracz) -----------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.install_warehouse_module(p_base uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; b company_fobs%ROWTYPE; cost numeric := round(economy_number_or('fob_warehouse_setup', 1500), 2); bal numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;
  IF NOT wh_on() THEN RAISE EXCEPTION 'The commodity warehouse is not available right now'; END IF;
  c := wh_my_airline();
  IF c.id IS NULL THEN RAISE EXCEPTION 'The commodity warehouse needs an airline'; END IF;
  PERFORM 1 FROM companies WHERE id = c.id FOR UPDATE;                                    -- jeden zakup naraz na firmę
  PERFORM process_due_obligations(); PERFORM assert_company_investment();
  SELECT * INTO b FROM company_fobs WHERE id = p_base AND company_id = c.id AND closed_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Base not found'; END IF;
  IF b.decommission_requested_at IS NOT NULL THEN RAISE EXCEPTION 'This base is being decommissioned'; END IF;
  IF b.has_warehouse THEN RAISE EXCEPTION 'The warehouse is already built'; END IF;
  IF wh_level(b.airport_icao) < economy_number_or('warehouse_min_level', 1) THEN
    RAISE EXCEPTION '% must reach airport level L% before it can hold a warehouse', b.airport_icao, economy_number_or('warehouse_min_level', 1)::int; END IF;
  IF company_cash(c.id) < cost THEN RAISE EXCEPTION 'Insufficient Smooth Coins'; END IF;
  IF cost > 0 THEN
    PERFORM company_post(c.id, 'FOB_MODULE', 'FOB_ASSET', 'COMPANY_CASH', -cost, 'warehouse module · ' || b.airport_icao, b.id::text,
                         'fob:' || b.id || ':module:warehouse');
  END IF;
  UPDATE company_fobs SET has_warehouse = true WHERE id = b.id;
  bal := company_cash(c.id);
  RETURN jsonb_build_object('fob_id', b.id, 'airport', b.airport_icao, 'cost', cost, 'weekly_upkeep', fob_weekly_cost(b.id),
                            'capacity_kg', wh_capacity(b.airport_icao), 'balance_after', bal);
END $$;
REVOKE ALL ON FUNCTION public.install_warehouse_module(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.install_warehouse_module(uuid) TO authenticated, service_role;

-- 3) Łatki żywych funkcji (anchor dokładnie raz; marker = już załatane) ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr101b_patch(fn text, marker text, anchor text, repl text) RETURNS void LANGUAGE plpgsql AS $p$
DECLARE d text := pg_get_functiondef(('public.' || fn)::regprocedure); pat text; n int; m text := '/*CR101b:' || marker || '*/';
BEGIN
  IF position(m IN d) > 0 THEN RETURN; END IF;
  pat := regexp_replace(regexp_replace(trim(anchor), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g'), '\s+', '\\s*', 'g');
  SELECT count(*) INTO n FROM regexp_matches(d, pat, 'g');
  IF n <> 1 THEN RAISE EXCEPTION 'CR101b: % — anchor "%" found % times (expected 1)', fn, marker, n; END IF;
  EXECUTE regexp_replace(d, pat, replace(replace(repl || ' ' || m, '\', '\\'), '&', '\&'));
END $p$;

-- opłata tygodniowa
SELECT pg_temp.cr101b_patch('fob_weekly_cost(uuid)', 'upkeep', $a$public.cr45_upkeep(b.commercial_tier, b.airport_icao)$a$,
  $r$public.cr45_upkeep(b.commercial_tier, b.airport_icao) + CASE WHEN b.has_warehouse THEN public.economy_number_or('fob_warehouse_upkeep', 50) ELSE 0 END$r$);
-- nowe zamówienie wymaga modułu
SELECT pg_temp.cr101b_patch('warehouse_order(text,text,integer)', 'module',
  $a$RAISE EXCEPTION 'You need your own open FBO at % for a warehouse', v_icao; END IF;$a$,
  $r$RAISE EXCEPTION 'You need your own open FBO at % for a warehouse', v_icao; END IF;
  IF NOT EXISTS (SELECT 1 FROM company_fobs f WHERE f.company_id = c.id AND f.airport_icao = v_icao AND f.closed_at IS NULL AND f.has_warehouse) THEN
    RAISE EXCEPTION 'Build the warehouse at your % FBO first', v_icao; END IF;$r$);
-- odczyt gracza
SELECT pg_temp.cr101b_patch('my_warehouses()', 'installed', $a$'eligible', wh_level(f.airport_icao) >= minl,$a$,
  $r$'fob_id', f.id, 'installed', f.has_warehouse, 'eligible', f.has_warehouse AND wh_level(f.airport_icao) >= minl,$r$);
SELECT pg_temp.cr101b_patch('my_warehouses()', 'rules', $a$'min_level', minl,$a$,
  $r$'min_level', minl, 'setup_sc', economy_number_or('fob_warehouse_setup', 1500), 'upkeep_sc', economy_number_or('fob_warehouse_upkeep', 50),$r$);
-- odczyty publiczne i podgląd zamknięcia bazy
SELECT pg_temp.cr101b_patch('public_fbo_registry()', 'out', $a$'mx', g.mx$a$, $r$'mx', g.mx, 'wh', g.wh$r$);
SELECT pg_temp.cr101b_patch('public_fbo_registry()', 'agg', $a$bool_or(b.has_maintenance_bay) AS mx$a$, $r$bool_or(b.has_maintenance_bay) AS mx, bool_or(b.has_warehouse) AS wh$r$);
SELECT pg_temp.cr101b_patch('public_fbo_airport(text)', 'out', $a$'mx', x.mx$a$, $r$'mx', x.mx, 'wh', x.wh$r$);
SELECT pg_temp.cr101b_patch('public_fbo_airport(text)', 'col', $a$b.has_maintenance_bay AS mx$a$, $r$b.has_maintenance_bay AS mx, b.has_warehouse AS wh$r$);
SELECT pg_temp.cr101b_patch('airport_traffic_summary(text,integer)', 'fbos', $a$b.has_maintenance_bay AS maintenance$a$,
  $r$b.has_maintenance_bay AS maintenance, b.has_warehouse AS warehouse$r$);
SELECT pg_temp.cr101b_patch('get_public_company_profile(text)', 'bases', $a$'maintenance', f.has_maintenance_bay$a$,
  $r$'maintenance', f.has_maintenance_bay, 'warehouse', f.has_warehouse$r$);
SELECT pg_temp.cr101b_patch('fob_decommission_preview(uuid)', 'modules', $a$'maintenance', b.has_maintenance_bay$a$,
  $r$'maintenance', b.has_maintenance_bay, 'warehouse', b.has_warehouse$r$);

COMMIT;

-- KONTROLA (tylko odczyt): dziewięć wierszy, wszystkie "true"
SELECT 'column' AS what, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'company_fobs' AND column_name = 'has_warehouse') AS ok
UNION ALL SELECT 'min level is 1', (SELECT value = '1'::jsonb FROM public.economy_config WHERE key = 'warehouse_min_level')
UNION ALL SELECT p, position('/*CR101b:' IN pg_get_functiondef(p::regprocedure)) > 0
  FROM unnest(ARRAY['public.fob_weekly_cost(uuid)', 'public.warehouse_order(text,text,integer)', 'public.my_warehouses()', 'public.public_fbo_registry()',
    'public.public_fbo_airport(text)', 'public.airport_traffic_summary(text,integer)', 'public.get_public_company_profile(text)']) p;
