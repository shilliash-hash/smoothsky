-- 0233 · CR-148: magazyn towarów — sprawdzenie i wysyłka na lotnisko wpisane kodem ICAO
-- Ręczna, powtarzalna migracja (Supabase SQL Editor → PROD). Jedna transakcja: błąd = nic się nie zmienia. Wymaga 0196, 0202, 0203.
--
-- Zasady:
--   * warehouse_check_destination(hub, cel): jeden wiersz dla jednego lotniska, tylko odczyt. Porównuje import celu z towarem NA STANIE
--     (nie z eksportem hubu). Bez limitu 1500 NM i bez limitu rozmiaru lotniska; zasięg, pas i MTOW sprawdza wycena i dispatch.
--   * Minimum warehouse_min_nm (50 NM, tyle co dotąd na liście) obowiązuje teraz także w wycenie i w dispatchu towaru z magazynu.
--   * Lista celów pokazuje popyt i stawkę tak, jak liczy je dispatch (wh_live_pct): pełna pula cargo celu = popyt 100 %, boom w hubie = limit 30 %.
--     Nadal najwyżej 20 pozycji od najwyższego popytu, z tych samych lotnisk; kolejność może się przez to zmienić.
-- Nie rusza: zwykłych lotów, flight_quote_*, settle_flight, company_ledger, partii, zamrożonych wycen i lotów w drodze.
-- UWAGA: ponowne uruchomienie 0196 lub 0203 cofa łatki → potem uruchom 0207 i 0233.
--
-- ROLLBACK (najpierw frontend): DROP FUNCTION public.warehouse_check_destination(text, text);
--   UPDATE public.economy_config SET value = '0' WHERE key = 'warehouse_min_nm';   -- wyłącza minimum
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.dispatch_warehouse_load(uuid,text,text,jsonb,integer,numeric,integer)') IS NULL THEN RAISE EXCEPTION '0233 needs 0203 first'; END IF;
  IF to_regprocedure('public.wh_live_pct(text,text)') IS NULL OR to_regprocedure('public.airport_boom_active(text)') IS NULL THEN RAISE EXCEPTION '0233 needs 0175 and 0196 first'; END IF;
END $$;

-- Łatka żywej funkcji: anchor dokładnie raz, marker = już załatane.
CREATE OR REPLACE FUNCTION pg_temp.cr148_patch(fn text, marker text, anchor text, repl text) RETURNS void LANGUAGE plpgsql AS $p$
DECLARE src text; n int;
BEGIN
  IF to_regprocedure('public.' || fn) IS NULL THEN RAISE EXCEPTION 'CR148: missing function %', fn; END IF;
  src := replace(pg_get_functiondef(('public.' || fn)::regprocedure), chr(13) || chr(10), chr(10));
  IF position('/*CR148:' || marker || '*/' IN src) > 0 THEN RETURN; END IF;
  n := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF n <> 1 THEN RAISE EXCEPTION 'CR148: % — anchor % found % times (expected 1)', fn, marker, n; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;

-- 1) Konfiguracja ----------------------------------------------------------------------------------------------------------------------
SELECT pg_temp.cr148_patch('warehouse_config_ok(text,jsonb)', 'config',
  $a$WHEN 'warehouse_boom_credit' $a$,
  $r$WHEN 'warehouse_min_nm' /*CR148:config*/ THEN (v #>> '{}')::numeric BETWEEN 0 AND 500
      WHEN 'warehouse_boom_credit' $r$);
INSERT INTO public.economy_config (key, value, description) VALUES
 ('warehouse_min_nm', '50', 'CR-148: shortest distance for warehouse goods, in the destination list, the ICAO check, the quote and the dispatch (0 = no minimum).')
ON CONFLICT (key) DO NOTHING;

-- 2) Minimum dystansu w wycenie i dispatchu ----------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.wh_check_distance(p_origin text, p_dest text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE min_nm numeric := economy_number_or('warehouse_min_nm', 50); nm numeric;
BEGIN
  SELECT round(airport_distance_nm(o.lat, o.lon, d.lat, d.lon)::numeric) INTO nm FROM airports o, airports d WHERE o.icao = p_origin AND d.icao = p_dest;
  IF nm < min_nm THEN RAISE EXCEPTION 'Warehouse goods need a flight of at least % NM: % is % NM away', round(min_nm), p_dest, nm; END IF;
END $$;
SELECT pg_temp.cr148_patch('warehouse_load_quote(uuid,text,jsonb,integer,numeric,integer)', 'min',
  $a$IF bad IS NOT NULL THEN RAISE EXCEPTION '% does not import %', dest, bad; END IF;$a$,
  $r$IF bad IS NOT NULL THEN RAISE EXCEPTION '% does not import %', dest, bad; END IF;
    PERFORM public.wh_check_distance(f.location_icao, dest); /*CR148:min*/$r$);
SELECT pg_temp.cr148_patch('dispatch_warehouse_load(uuid,text,text,jsonb,integer,numeric,integer)', 'min',
  $a$IF bad IS NOT NULL THEN RAISE EXCEPTION '% does not import %: only matched destinations take warehouse goods', dest, bad; END IF;$a$,
  $r$IF bad IS NOT NULL THEN RAISE EXCEPTION '% does not import %: only matched destinations take warehouse goods', dest, bad; END IF;
  PERFORM public.wh_check_distance(f.location_icao, dest); /*CR148:min*/$r$);

-- 3) Lista celów: to samo minimum oraz ten sam popyt i stawka co w dispatchu (boom w hubie, pełna pula celu) ------------------------------
-- Popyt tak jak w wh_live_pct: pełna pula cargo = nikt ostatnio nie dowoził = 100 %.
CREATE OR REPLACE FUNCTION public.wh_demand(p_destination text) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE cap numeric := coalesce(cargo_capacity(p_destination), 0);
BEGIN
  IF cap > 0 AND cargo_stock(p_destination) >= cap - 0.000001 THEN RETURN 1; END IF;
  RETURN (freight_cycle_signal(p_destination, 'demand', economy_number_or('freight_cycle_hours', 12), now())->>'ratio')::numeric;
END $$;
SELECT pg_temp.cr148_patch('warehouse_destinations(text,text)', 'demand',
  $a$(freight_cycle_signal(f.icao, 'demand', cyc, now())->>'ratio')::numeric AS demand$a$,
  $r$wh_demand(f.icao) AS demand /*CR148:demand*/$r$);
SELECT pg_temp.cr148_patch('warehouse_destinations(text,text)', 'min',
  $a$WHERE b.nm BETWEEN 50 AND rad$a$,
  $r$WHERE b.nm BETWEEN (SELECT economy_number_or('warehouse_min_nm', 50)) AND rad /*CR148:min*/$r$);
SELECT pg_temp.cr148_patch('warehouse_destinations(text,text)', 'live',
  $a$round(least(maxb, greatest(0, least(1, s.demand)) * match_cap), 4) AS mkt$a$,
  $r$round(wh_live_pct(v_icao, s.icao), 4) AS mkt /*CR148:live*/$r$);

-- 4) Sprawdzenie jednego lotniska ---------------------------------------------------------------------------------------------------------
-- status: OK | NO_MATCH (nic na stanie, czego cel potrzebuje) | TOO_CLOSE | NOT_FOUND | UNAVAILABLE (magazyn wyłączony albo nie Twoje FBO)
CREATE OR REPLACE FUNCTION public.warehouse_check_destination(p_icao text, p_destination text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; o airports%ROWTYPE; d airports%ROWTYPE; imps jsonb; needs text[]; nm numeric; live numeric; best numeric; est numeric;
  head jsonb; min_nm numeric := economy_number_or('warehouse_min_nm', 50);
BEGIN
  c := wh_my_airline();
  SELECT * INTO o FROM airports WHERE icao = upper(trim(p_icao));
  IF c.id IS NULL OR o.icao IS NULL OR NOT wh_on() OR NOT EXISTS (
       SELECT 1 FROM company_fobs f WHERE f.company_id = c.id AND f.airport_icao = o.icao AND f.closed_at IS NULL) THEN
    RETURN jsonb_build_object('status', 'UNAVAILABLE'); END IF;
  SELECT * INTO d FROM airports WHERE icao = upper(trim(p_destination));
  IF d.icao IS NULL THEN RETURN jsonb_build_object('status', 'NOT_FOUND'); END IF;
  nm := round(airport_distance_nm(o.lat, o.lon, d.lat, d.lon)::numeric);
  imps := coalesce(airport_industry_profile(d.icao)->'imports', '[]'::jsonb);
  head := jsonb_build_object('icao', d.icao, 'name', d.name, 'nm', nm, 'imports', imps, 'runway_ft', d.longest_runway_ft, 'surface', d.runway_surface);
  IF d.icao = o.icao OR nm < min_nm THEN RETURN head || jsonb_build_object('status', 'TOO_CLOSE', 'min_nm', min_nm); END IF;
  live := round(wh_live_pct(o.icao, d.icao), 4);
  SELECT array_agg(z.category ORDER BY z.category), max(z.b), max(wh_base_unit(nm) * wh_cat_multiplier(z.category) * (1 + z.b)) INTO needs, best, est
    FROM (SELECT l.category, greatest(live, sum(l.locked_pct * l.kg_left) / sum(l.kg_left)) AS b FROM warehouse_lots l
           WHERE l.company_id = c.id AND l.airport_icao = o.icao AND l.status = 'STORED' AND l.expires_at > now() AND l.kg_left > 0 AND imps ? l.category
           GROUP BY l.category) z;
  IF needs IS NULL THEN RETURN head || jsonb_build_object('status', 'NO_MATCH'); END IF;
  RETURN head || jsonb_build_object('status', 'OK', 'needs', to_jsonb(needs), 'market_pct', live, 'bonus_pct', round(best, 4),
    'demand_pct', round(wh_demand(d.icao), 3),
    'boom', airport_boom_active(d.icao), 'est_per_kg', round(est, 4));
END $$;

REVOKE ALL ON FUNCTION public.wh_check_distance(text, text), public.wh_demand(text), public.warehouse_check_destination(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_check_destination(text, text) TO authenticated, service_role;
COMMIT;

-- KONTROLA (tylko odczyt): sześć wierszy, wszystkie "true"
SELECT p AS what, position('/*CR148:' IN pg_get_functiondef(p::regprocedure)) > 0 AS ok
  FROM unnest(ARRAY['public.warehouse_config_ok(text,jsonb)', 'public.warehouse_destinations(text,text)',
    'public.warehouse_load_quote(uuid,text,jsonb,integer,numeric,integer)', 'public.dispatch_warehouse_load(uuid,text,text,jsonb,integer,numeric,integer)']) p
UNION ALL SELECT 'config', EXISTS (SELECT 1 FROM public.economy_config WHERE key = 'warehouse_min_nm')
UNION ALL SELECT 'grants', has_function_privilege('authenticated', 'public.warehouse_check_destination(text,text)', 'EXECUTE')
                       AND NOT has_function_privilege('anon', 'public.warehouse_check_destination(text,text)', 'EXECUTE');
