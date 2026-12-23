-- 0203 · CR-101c: ładunek mieszany — kilka towarów z magazynu + dopełnienie ładowni z puli lotniska
-- Ręczna, powtarzalna migracja (Supabase SQL Editor → PROD). Jedna transakcja: błąd = nic się nie zmienia. Wymaga 0196, 0202, 0169.
--
-- Zasady:
--   * Jeden lot bierze dowolną liczbę kategorii z magazynu; każda musi być importowana przez cel. Partie FIFO w obrębie kategorii.
--   * Reszta ładowni (opcjonalnie) idzie ze zwykłej puli: belly albo terminal freighterów. Wycenia ją NIEZMIENIONA funkcja
--     flight_quote_cargo / flight_quote_freighter (te same limity: stan puli, saturacja, MTOW, stawka degresywna freighterów).
--   * Kolejność: pasażerowie → towar z magazynu → pula lotniska.
--   * Każda część ma swoją stawkę: magazyn = max(zamrożony bonus partii, bieżący rynek), pula = zwykły rynek.
--   * POPRAWKA 0196: towar z magazynu na freighterze był liczony stawką belly (cargo_pax_rate_ratio 0,5), czyli ok. połową stawki, którą
--     ten sam samolot dostaje za zwykły fracht. Teraz używa freighter_rate_ratio_by_tier jak flight_quote_freighter. Tylko nowe wyceny.
--   * Anulowanie / ACARS invalidate: towar wraca do tych samych partii, część z puli wraca do puli — raz. ABANDONED: jedno i drugie przepada.
--   * Boom w celu: 50 % kg z magazynu + zwykłe specialist kg z puli (gdy trafione). Tranzyt CR-77: lot freighterem zasila terminal freighterów.
-- Nie rusza: flight_quote_cargo, flight_quote_freighter, settle_flight, dispatch_flight*, zamrożonych wycen, lotów w drodze (estimate bez
--   market_kg = 0 kg z puli). Stare RPC (dispatch_warehouse_shipment, warehouse_shipment_quote) działają dalej jako cienkie nakładki.
-- UWAGA: ponowne uruchomienie 0196 cofa tę migrację → potem uruchom 0202 i 0203.
--
-- ROLLBACK (najpierw frontend, bez lotów mieszanych w drodze): uruchom ponownie 0196 i 0202; w dispatch_flight_full i
--   release_cancelled_mission zamień "PERFORM public.wh_market_move(...)" na NULL. Kolumny mogą zostać.
BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.install_warehouse_module(uuid)') IS NULL THEN RAISE EXCEPTION '0203 needs 0202 first'; END IF;
  IF to_regprocedure('public.cargo_transit_credit(uuid)') IS NULL THEN RAISE EXCEPTION '0203 needs 0169 (CR-77) first'; END IF;
  IF to_regprocedure('public.freighter_stock(text)') IS NULL THEN RAISE EXCEPTION '0203 needs freighter_stock (CR-43)'; END IF;
END $$;

-- 1) Wysyłka: lista towarów i zamówione kg z puli -------------------------------------------------------------------------------------
ALTER TABLE public.warehouse_shipments ADD COLUMN IF NOT EXISTS lines jsonb;                     -- [{category, kg, locked_pct}]; NULL = stara wysyłka
ALTER TABLE public.warehouse_shipments ADD COLUMN IF NOT EXISTS market_kg integer NOT NULL DEFAULT 0 CHECK (market_kg >= 0);

-- Lista od gracza → scalona po kategorii, w stałej kolejności (stała kolejność blokad partii).
CREATE OR REPLACE FUNCTION public.wh_lines(p_lines jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE res jsonb;
BEGIN
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 12 THEN
    RAISE EXCEPTION 'Choose at least one kind of goods'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x WHERE jsonb_typeof(x) <> 'object'
      OR coalesce(upper(trim(x->>'category')), '') NOT IN ('PERISHABLE','PHARMA_COLD','MINING_OFFSHORE','AEROSPACE_AUTO','ELECTRONICS','ECOMMERCE_LUXURY')) THEN
    RAISE EXCEPTION 'Unknown kind of goods'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x WHERE coalesce(x->>'kg', '') !~ '^[0-9]{1,7}$' OR (x->>'kg')::int < 1) THEN
    RAISE EXCEPTION 'Load at least 1 kg of each kind of goods'; END IF;
  SELECT jsonb_agg(jsonb_build_object('category', c, 'kg', k) ORDER BY c) INTO res
    FROM (SELECT upper(trim(x->>'category')) AS c, sum((x->>'kg')::int)::int AS k FROM jsonb_array_elements(p_lines) x GROUP BY 1) z;
  RETURN res;
END $$;

-- Kategorie z listy, których cel nie importuje (NULL = wszystkie pasują).
CREATE OR REPLACE FUNCTION public.wh_unwanted(p_lines jsonb, p_dest text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT string_agg(x->>'category', ', ' ORDER BY x->>'category') FROM jsonb_array_elements(p_lines) x
   WHERE NOT coalesce((airport_industry_profile(p_dest)->'imports') ? (x->>'category'), false) $$;

-- 2) Wycena --------------------------------------------------------------------------------------------------------------------------
-- smoothsky.warehouse = {"shipment": uuid} (dispatch) albo {"preview": {"lines": [...], "market_kg": n|null}}. market_kg null = ile wejdzie.
CREATE OR REPLACE FUNCTION public.flight_quote_warehouse(q jsonb, p_aircraft uuid, p_destination text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE guc text := current_setting('smoothsky.warehouse', true); cargo_guc text := current_setting('smoothsky.cargo', true);
  w jsonb := nullif(guc, '')::jsonb; s warehouse_shipments%ROWTYPE; r operating_rules%ROWTYPE; f fleet_aircraft%ROWTYPE; t aircraft_types%ROWTYPE;
  fr boolean; pax int; lines jsonb; want numeric; kg numeric; cap numeric; room numeric; live numeric; fare numeric; base_unit numeric;
  x jsonb; b numeric; m numeric; rev numeric; wh_rev numeric := 0; wh_bonus numeric := 0; locked_w numeric := 0; bonus_w numeric := 0;
  boost numeric := 0; out_lines jsonb := '[]'::jsonb; fill numeric := 0; mq jsonb; mkg numeric := 0; mrev numeric := 0; ticket numeric;
  cargo_rev numeric; revenue numeric; landing numeric; handling numeric; hd numeric; credit numeric; mspec numeric := 0; ml jsonb;
  cats jsonb; preview boolean := false; sid uuid; res jsonb;
  ratio numeric; nm numeric; thr numeric; hop_min numeric; deg numeric;
BEGIN
  IF w ? 'shipment' THEN
    SELECT * INTO s FROM warehouse_shipments WHERE id = (w->>'shipment')::uuid AND status = 'PENDING';
    IF NOT FOUND THEN RAISE EXCEPTION 'Warehouse shipment is not prepared'; END IF;
    sid := s.id; want := s.market_kg;
    lines := coalesce(s.lines, jsonb_build_array(jsonb_build_object('category', s.category, 'kg', s.kg, 'locked_pct', s.locked_pct)));
  ELSIF w ? 'preview' THEN
    preview := true; lines := w->'preview'->'lines'; want := (w->'preview'->>'market_kg')::numeric;
  END IF;
  IF lines IS NULL OR jsonb_typeof(lines) <> 'array' OR jsonb_array_length(lines) = 0 THEN RAISE EXCEPTION 'Warehouse shipment is not prepared'; END IF;
  SELECT * INTO r FROM operating_rules WHERE singleton;
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft;
  SELECT * INTO t FROM aircraft_types WHERE id = f.aircraft_type_id;
  IF NOT preview AND (f.company_id <> s.company_id OR f.location_icao <> s.origin_icao OR p_destination <> s.destination_icao) THEN
    RAISE EXCEPTION 'Warehouse shipment does not match this aircraft or route'; END IF;
  SELECT sum((e->>'kg')::numeric), jsonb_agg(e->>'category') INTO kg, cats FROM jsonb_array_elements(lines) e;
  fr := coalesce(t.is_freighter, false);
  pax := CASE WHEN fr THEN 0 ELSE coalesce((q->>'passengers')::int, 0) END;
  cap := coalesce(t.cargo_kg, 0);
  IF kg > cap THEN RAISE EXCEPTION 'The hold takes at most % kg', floor(cap); END IF;
  room := (q->'weight_budget'->>'available_payload_kg')::numeric - pax * (q->'weight_budget'->>'passenger_weight_kg')::numeric;
  IF kg > room THEN RAISE EXCEPTION 'Payload exceeds MTOW: at most % kg of goods with % passengers and this fuel', greatest(0, floor(room)), pax; END IF;

  -- a) dopełnienie z puli lotniska: zwykła wycena tylko dla wolnego miejsca (rekurencja z wyłączonym trybem magazynu)
  fill := greatest(0, floor(least(cap - kg, room - kg)));
  IF want IS NOT NULL THEN fill := least(fill, want); END IF;
  IF fill > 0 THEN
    PERFORM set_config('smoothsky.warehouse', '', true);
    PERFORM set_config('smoothsky.cargo', jsonb_build_object('cargo_kg', fill, 'all_cargo', fr, 'mission', NULL)::text, true);
    mq := flight_quote_cargo(p_aircraft, p_destination);
    PERFORM set_config('smoothsky.cargo', coalesce(cargo_guc, ''), true);
    PERFORM set_config('smoothsky.warehouse', guc, true);
    mkg := coalesce((mq->>'cargo_kg')::numeric, 0);
    IF mkg > fill OR (mkg > 0 AND coalesce((mq->>'passengers')::int, 0) <> pax) THEN RAISE EXCEPTION 'Market cargo does not fit this load'; END IF;
    IF mkg <= 0 THEN mq := NULL; mkg := 0; END IF;
  END IF;
  IF mq IS NOT NULL AND coalesce((mq->>'remote_boost')::boolean, false) THEN boost := coalesce((mq->>'remote_boost_pct')::numeric, 0); END IF;

  -- b) towary z magazynu, każdy ze swoim bonusem
  live := wh_live_pct(f.location_icao, p_destination);
  fare := (q->>'distance_nm')::numeric * (q->'rules'->>'fare_per_nm')::numeric + coalesce((q->'short_hop_charter'->>'rate')::numeric, 0);
  base_unit := r.cargo_pax_rate_ratio * fare / 100 * coalesce((q->'reputation'->>'cargo_rate_mult')::numeric, 1);
  IF fr THEN
    -- freighter: ta sama stawka bazowa co flight_quote_freighter (ratio tieru, krótkie trasy, próg degresywny liczony od kg z magazynu)
    ratio := (SELECT (value->>(t.tier - 1))::numeric FROM economy_config WHERE key = 'freighter_rate_ratio_by_tier');
    IF ratio IS NULL OR ratio < 0 THEN RAISE EXCEPTION 'Missing or invalid economy rule: freighter_rate_ratio_by_tier'; END IF;
    nm := (q->>'distance_nm')::numeric;
    thr := coalesce((q->'short_hop_charter'->>'threshold_nm')::numeric, 0);
    hop_min := least(1, greatest(0, economy_number_or('freighter_short_hop_min_multiplier', 0.5)));
    deg := greatest(0, economy_number_or('freighter_degressive_threshold_kg', 25000));
    base_unit := ratio * (nm * (q->'rules'->>'fare_per_nm')::numeric + coalesce((q->'short_hop_charter'->>'base_rate')::numeric, 0))
      * CASE WHEN thr > 0 AND nm < thr THEN round(hop_min + (1 - hop_min) * nm / thr, 4) ELSE 1 END / 100
      * coalesce((q->'reputation'->>'cargo_rate_mult')::numeric, 1)
      * (least(kg, deg) + least(1, greatest(0, economy_number_or('freighter_degressive_factor', 0.475))) * greatest(0, kg - deg)) / kg;
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(lines) LOOP
    b := greatest(coalesce((x->>'locked_pct')::numeric, 0), live);
    m := wh_cat_multiplier(x->>'category');
    rev := round((x->>'kg')::numeric * base_unit * m * (1 + b) * (1 + boost), 2);
    wh_rev := wh_rev + rev;
    wh_bonus := wh_bonus + (x->>'kg')::numeric * base_unit * m * b;
    locked_w := locked_w + (x->>'kg')::numeric * coalesce((x->>'locked_pct')::numeric, 0);
    bonus_w := bonus_w + (x->>'kg')::numeric * b;
    out_lines := out_lines || jsonb_build_object('category', x->>'category', 'kg', (x->>'kg')::numeric, 'locked_pct', coalesce((x->>'locked_pct')::numeric, 0),
                                                 'live_pct', live, 'bonus_pct', b, 'revenue', rev);
  END LOOP;

  -- c) razem
  mrev := coalesce((mq->>'cargo_revenue')::numeric, 0);
  cargo_rev := wh_rev + mrev;
  ticket := CASE WHEN fr THEN 0 WHEN mq IS NOT NULL THEN coalesce((mq->>'ticket_revenue')::numeric, 0) ELSE coalesce((q->>'revenue')::numeric, 0) END;
  revenue := ticket + cargo_rev;
  hd := ((coalesce((q->'fob_discounts'->>'handling_origin')::numeric, 0) + coalesce((q->'fob_discounts'->>'handling_destination')::numeric, 0)) / 2);
  IF fr THEN
    landing := round((q->>'landing_fee')::numeric * (1 - r.cargo_airport_fee_discount), 2);
    handling := round(revenue * economy_number('handling_rate') * 2 * (1 - hd) * (1 - r.cargo_airport_fee_discount), 2);
  ELSE
    landing := (q->>'landing_fee')::numeric;
    handling := round(revenue * economy_number('handling_rate') * 2 * (1 - hd), 2);
  END IF;
  credit := floor(kg * economy_number_or('warehouse_boom_credit', 0.5));
  ml := coalesce(mq->'freight_load', '{}'::jsonb);
  IF coalesce((mq->>'freight_match')::boolean, false) THEN mspec := coalesce((ml->>'specialist_kg')::numeric, 0); END IF;
  res := coalesce(mq, q) || jsonb_build_object(
    'passengers', pax, 'cargo_kg', kg + mkg, 'cargo_capacity_kg', cap, 'cargo_revenue', cargo_rev, 'ticket_revenue', ticket, 'revenue', revenue,
    'all_cargo', fr, 'landing_fee', landing, 'handling_fee', handling,
    'net', revenue - (q->>'fuel_cost')::numeric - landing - handling - (q->>'maintenance')::numeric,
    'cargo_pool', 'WAREHOUSE',
    'warehouse', jsonb_build_object('shipment_id', sid, 'preview', preview, 'category', lines->0->>'category', 'kg', kg, 'lines', out_lines,
      'locked_pct', round(locked_w / kg, 4), 'live_pct', live, 'bonus_pct', round(bonus_w / kg, 4), 'unit_revenue', round(wh_rev / kg, 6),
      'revenue', wh_rev, 'boom_credit_kg', credit, 'market_kg', mkg, 'market_revenue', mrev,
      'market_pool', CASE WHEN mkg > 0 THEN CASE WHEN fr THEN 'FREIGHTER' ELSE 'BELLY' END END),
    'freight_load', ml || jsonb_build_object('specialist_kg', credit + mspec, 'air_mail_kg', coalesce((ml->>'air_mail_kg')::numeric, 0),
      'warehouse_kg', kg, 'category', lines->0->>'category', 'category_multiplier', wh_cat_multiplier(lines->0->>'category'),
      'demand_bonus_pct', round(bonus_w / kg, 4), 'specialist_unit_revenue', round(wh_rev / kg, 6),
      'air_mail_unit_revenue', coalesce((ml->>'air_mail_unit_revenue')::numeric, 0),
      'specialist_revenue', wh_rev + coalesce((ml->>'specialist_revenue')::numeric, 0), 'air_mail_revenue', coalesce((ml->>'air_mail_revenue')::numeric, 0)),
    'freight_match', credit + mspec > 0, 'freight_match_categories', cats,
    'freight_boom_active', coalesce((mq->>'freight_boom_active')::boolean, false),
    'freight_bonus_pct', round(bonus_w / kg, 4), 'freight_bonus', round(wh_bonus, 2) + coalesce((mq->>'freight_bonus')::numeric, 0));
  IF boost > 0 THEN
    -- premia CR-38 jest już w obu częściach; remote_airport_quote niżej pominie wycenę z polem remote_boost
    res := res || jsonb_build_object('remote_bonus', round(coalesce((mq->>'remote_bonus')::numeric, 0) + wh_rev - wh_rev / (1 + boost), 2));
  END IF;
  RETURN public.remote_airport_quote(public.finalize_flight_weight(res), p_destination);
END $$;

-- Strażnik: kg z magazynu w wycenie = przygotowana wysyłka; część z puli nie większa niż zamówiona.
CREATE OR REPLACE FUNCTION public.warehouse_flight_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF coalesce(NEW.estimate->>'cargo_pool', '') = 'WAREHOUSE' AND NOT EXISTS (
       SELECT 1 FROM warehouse_shipments s WHERE s.id = nullif(NEW.estimate->'warehouse'->>'shipment_id', '')::uuid
          AND s.status = 'PENDING' AND s.company_id = NEW.company_id AND s.origin_icao = NEW.origin_icao AND s.destination_icao = NEW.destination_icao
          AND s.kg = (NEW.estimate->'warehouse'->>'kg')::numeric
          AND coalesce((NEW.estimate->'warehouse'->>'market_kg')::numeric, 0) <= s.market_kg
          AND (NEW.estimate->>'cargo_kg')::numeric = s.kg + coalesce((NEW.estimate->'warehouse'->>'market_kg')::numeric, 0)) THEN
    RAISE EXCEPTION 'Warehouse cargo needs a prepared shipment';
  END IF;
  RETURN NEW;
END $$;

-- Część z puli: −1 przy dispatchu, +1 przy anulowaniu (te same wzory co zwykłe loty CR-43).
CREATE OR REPLACE FUNCTION public.wh_market_move(p_origin text, p_est jsonb, p_sign integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE kg numeric := coalesce((p_est->'warehouse'->>'market_kg')::numeric, 0);
BEGIN
  IF kg <= 0 THEN RETURN; END IF;
  IF p_est->'warehouse'->>'market_pool' = 'FREIGHTER' THEN
    INSERT INTO airport_freighter_pools (airport_icao, pool_kg) VALUES (p_origin, freighter_stock(p_origin)) ON CONFLICT DO NOTHING;
    UPDATE airport_freighter_pools SET pool_kg = greatest(0, least(freighter_capacity(p_origin), freighter_stock(p_origin) + p_sign * kg)), updated_at = now()
     WHERE airport_icao = p_origin;
  ELSE
    INSERT INTO airport_cargo_pools (airport_icao, cargo_pool_kg) VALUES (p_origin, cargo_stock(p_origin)) ON CONFLICT DO NOTHING;
    UPDATE airport_cargo_pools SET cargo_pool_kg = greatest(0, least(cargo_capacity(p_origin), cargo_stock(p_origin) + p_sign * kg)), updated_at = now()
     WHERE airport_icao = p_origin;
  END IF;
END $$;

-- 3) Dispatch i podgląd ----------------------------------------------------------------------------------------------------------------
-- p_lines = [{"category": "ELECTRONICS", "kg": 500}, ...]; p_market_kg = kg z puli lotniska (0 = bez dopełnienia; dostępne mniej = leci mniej).
CREATE OR REPLACE FUNCTION public.dispatch_warehouse_load(p_aircraft uuid, p_destination text, p_flight_number text, p_lines jsonb,
  p_market_kg integer DEFAULT 0, p_target_fuel_gal numeric DEFAULT NULL, p_passengers integer DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; f fleet_aircraft%ROWTYPE; dest text := upper(trim(p_destination)); ls jsonb; x jsonb; done_ jsonb := '[]'::jsonb;
  sid uuid; total int; lk numeric; lw numeric := 0; fid uuid; est jsonb; bad text;
BEGIN
  IF NOT wh_on() THEN RAISE EXCEPTION 'The commodity warehouse is not available right now'; END IF;
  c := wh_my_airline();
  IF c.id IS NULL THEN RAISE EXCEPTION 'The commodity warehouse needs an airline'; END IF;
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft AND company_id = c.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM company_fobs b WHERE b.company_id = c.id AND b.airport_icao = f.location_icao AND b.closed_at IS NULL) THEN
    RAISE EXCEPTION 'The aircraft must be at one of your FBOs with a warehouse'; END IF;
  ls := wh_lines(p_lines);
  bad := wh_unwanted(ls, dest);
  IF bad IS NOT NULL THEN RAISE EXCEPTION '% does not import %: only matched destinations take warehouse goods', dest, bad; END IF;
  IF p_market_kg IS NULL OR p_market_kg < 0 THEN RAISE EXCEPTION 'Invalid amount of market cargo'; END IF;
  SELECT sum((e->>'kg')::int)::int INTO total FROM jsonb_array_elements(ls) e;
  INSERT INTO warehouse_shipments (company_id, user_id, origin_icao, destination_icao, category, kg, locked_pct, market_kg)
  VALUES (c.id, auth.uid(), f.location_icao, dest, ls->0->>'category', total, 0, p_market_kg) RETURNING id INTO sid;
  FOR x IN SELECT * FROM jsonb_array_elements(ls) LOOP
    lk := wh_reserve(sid, c.id, f.location_icao, x->>'category', (x->>'kg')::int);
    lw := lw + lk * (x->>'kg')::int;
    done_ := done_ || (x || jsonb_build_object('locked_pct', lk));
  END LOOP;
  UPDATE warehouse_shipments SET locked_pct = round(lw / total, 4), lines = done_ WHERE id = sid;
  PERFORM set_config('smoothsky.warehouse', jsonb_build_object('shipment', sid)::text, true);
  fid := dispatch_flight_loaded(p_aircraft, dest, coalesce(p_flight_number, ''), 0, false, NULL, p_target_fuel_gal, p_passengers);
  PERFORM set_config('smoothsky.warehouse', '', true);
  SELECT estimate INTO est FROM flights WHERE id = fid;
  IF coalesce(est->>'cargo_pool', '') <> 'WAREHOUSE' OR (est->'warehouse'->>'kg')::numeric <> total THEN
    RAISE EXCEPTION 'Warehouse load could not be dispatched'; END IF;
  UPDATE warehouse_shipments SET status = 'IN_FLIGHT', flight_id = fid, market_kg = coalesce((est->'warehouse'->>'market_kg')::numeric, 0)::int WHERE id = sid;
  RETURN fid;
END $$;

-- Podgląd bez zapisu. p_market_kg NULL = ile wejdzie.
CREATE OR REPLACE FUNCTION public.warehouse_load_quote(p_aircraft uuid, p_destination text, p_lines jsonb, p_market_kg integer DEFAULT NULL,
  p_target_fuel_gal numeric DEFAULT NULL, p_passengers integer DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; f fleet_aircraft%ROWTYPE; dest text := upper(trim(p_destination)); ls jsonb; x jsonb; done_ jsonb := '[]'::jsonb;
  bad text; locked numeric; have int; need int; q jsonb;
BEGIN
  IF NOT wh_on() THEN RETURN jsonb_build_object('error', 'The commodity warehouse is not available right now'); END IF;
  c := wh_my_airline();
  SELECT * INTO f FROM fleet_aircraft WHERE id = p_aircraft AND company_id = c.id;
  IF c.id IS NULL OR NOT FOUND THEN RETURN jsonb_build_object('error', 'Aircraft not found'); END IF;
  IF p_market_kg < 0 THEN RETURN jsonb_build_object('error', 'Invalid amount of market cargo'); END IF;
  BEGIN
    ls := wh_lines(p_lines);
    bad := wh_unwanted(ls, dest);
    IF bad IS NOT NULL THEN RAISE EXCEPTION '% does not import %', dest, bad; END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(ls) LOOP
      need := (x->>'kg')::int;
      -- FIFO jak wh_reserve, tylko liczone
      SELECT coalesce(sum(least(kg_left, need - before)), 0), sum(least(kg_left, need - before) * z.locked_pct) / nullif(sum(least(kg_left, need - before)), 0)
        INTO have, locked
        FROM (SELECT l.kg_left, l.locked_pct, coalesce(sum(l.kg_left) OVER (ORDER BY l.expires_at, l.produced_at, l.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
                FROM warehouse_lots l WHERE l.company_id = c.id AND l.airport_icao = f.location_icao AND l.category = x->>'category'
                 AND l.status = 'STORED' AND l.expires_at > now() AND l.kg_left > 0) z
       WHERE z.before < need;
      IF have < need THEN RAISE EXCEPTION 'Only % kg of % is in the warehouse', have, x->>'category'; END IF;
      done_ := done_ || (x || jsonb_build_object('locked_pct', round(locked, 4)));
    END LOOP;
    PERFORM set_target_fuel(p_aircraft, p_target_fuel_gal);
    PERFORM set_selected_passengers(p_passengers);
    PERFORM set_config('smoothsky.cargo', jsonb_build_object('cargo_kg', 0, 'all_cargo', false, 'mission', NULL)::text, true);
    PERFORM set_config('smoothsky.warehouse', jsonb_build_object('preview', jsonb_build_object('lines', done_, 'market_kg', p_market_kg))::text, true);
    q := public.cr48_ownership_terms(p_aircraft, flight_quote_cargo(p_aircraft, dest));
  EXCEPTION WHEN raise_exception THEN
    PERFORM set_config('smoothsky.warehouse', '', true); PERFORM set_config('smoothsky.cargo', '', true);
    PERFORM set_config('smoothsky.passengers', '', true); PERFORM set_config('smoothsky.target_fuel', '', true);
    RETURN jsonb_build_object('error', SQLERRM);
  END;
  PERFORM set_config('smoothsky.warehouse', '', true); PERFORM set_config('smoothsky.cargo', '', true);
  PERFORM set_config('smoothsky.passengers', '', true); PERFORM set_config('smoothsky.target_fuel', '', true);
  RETURN jsonb_build_object('error', NULL, 'passengers', q->'passengers', 'cargo_kg', q->'cargo_kg', 'cargo_capacity_kg', q->'cargo_capacity_kg',
    'revenue', q->'revenue', 'cargo_revenue', q->'cargo_revenue', 'net', q->'net', 'distance_nm', q->'distance_nm', 'minutes', q->'minutes',
    'warehouse', q->'warehouse', 'available_payload_kg', q->'weight_budget'->'available_payload_kg');
END $$;

-- Stare RPC (front sprzed 0203): jeden towar, bez dopełnienia.
CREATE OR REPLACE FUNCTION public.dispatch_warehouse_shipment(p_aircraft uuid, p_destination text, p_flight_number text, p_category text,
  p_kg integer, p_target_fuel_gal numeric DEFAULT NULL, p_passengers integer DEFAULT NULL) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT public.dispatch_warehouse_load(p_aircraft, p_destination, p_flight_number, jsonb_build_array(jsonb_build_object('category', p_category, 'kg', p_kg)),
                                        0, p_target_fuel_gal, p_passengers) $$;
CREATE OR REPLACE FUNCTION public.warehouse_shipment_quote(p_aircraft uuid, p_destination text, p_category text, p_kg integer,
  p_target_fuel_gal numeric DEFAULT NULL, p_passengers integer DEFAULT NULL) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT public.warehouse_load_quote(p_aircraft, p_destination, jsonb_build_array(jsonb_build_object('category', p_category, 'kg', p_kg)),
                                     0, p_target_fuel_gal, p_passengers) $$;

-- 4) Łatki żywych funkcji (anchor dokładnie raz; marker = już załatane) ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cr101c_patch(fn text, marker text, anchor text, repl text) RETURNS void LANGUAGE plpgsql AS $p$
DECLARE src text := pg_get_functiondef(('public.' || fn)::regprocedure); n int;
BEGIN
  IF position(marker IN src) > 0 THEN RETURN; END IF;
  n := (length(src) - length(replace(src, anchor, ''))) / length(anchor);
  IF n <> 1 THEN RAISE EXCEPTION 'CR101c: % — anchor found % times (expected 1)', fn, n; END IF;
  EXECUTE replace(src, anchor, repl);
END $p$;
SELECT pg_temp.cr101c_patch('dispatch_flight_full(uuid,text,text,integer,boolean,uuid)', '/*CR101c:debit*/',
  $a$ELSIF est->>'cargo_pool'='WAREHOUSE' THEN NULL; /*CR101:debit*/$a$,
  $r$ELSIF est->>'cargo_pool'='WAREHOUSE' THEN PERFORM public.wh_market_move(origin, est, -1); /*CR101:debit*/ /*CR101c:debit*/$r$);
SELECT pg_temp.cr101c_patch('release_cancelled_mission()', '/*CR101c:credit*/',
  $a$IF OLD.estimate->>'cargo_pool'='WAREHOUSE' THEN NULL; /*CR101:credit*/$a$,
  $r$IF OLD.estimate->>'cargo_pool'='WAREHOUSE' THEN PERFORM public.wh_market_move(OLD.origin_icao, OLD.estimate, 1); /*CR101:credit*/ /*CR101c:credit*/$r$);
SELECT pg_temp.cr101c_patch('cargo_transit_credit(uuid)', '/*CR101c:transit*/',
  $a$frt := coalesce(e->>'cargo_pool','')='FREIGHTER';$a$,
  $r$frt := coalesce(e->>'cargo_pool','')='FREIGHTER' OR coalesce(e->'warehouse'->>'market_pool','')='FREIGHTER'; /*CR101c:transit*/$r$);
SELECT pg_temp.cr101c_patch('my_warehouses()', '/*CR101c:shipments*/',
  $a$jsonb_build_object('id', s.id, 'category', s.category, 'kg', s.kg,$a$,
  $r$jsonb_build_object('id', s.id, 'category', s.category, 'kg', s.kg, 'lines', s.lines, 'market_kg', s.market_kg, /*CR101c:shipments*/$r$);
SELECT pg_temp.cr101c_patch('my_warehouses()', '/*CR101c:mixed*/', $a$'shipping', true,$a$, $r$'shipping', true, 'mixed', true, /*CR101c:mixed*/$r$);

-- 5) Uprawnienia -----------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.wh_lines(jsonb), public.wh_unwanted(jsonb, text), public.wh_market_move(text, jsonb, integer),
  public.flight_quote_warehouse(jsonb, uuid, text), public.warehouse_flight_guard(),
  public.dispatch_warehouse_load(uuid, text, text, jsonb, integer, numeric, integer),
  public.warehouse_load_quote(uuid, text, jsonb, integer, numeric, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_warehouse_load(uuid, text, text, jsonb, integer, numeric, integer),
  public.warehouse_load_quote(uuid, text, jsonb, integer, numeric, integer) TO authenticated, service_role;
COMMIT;

-- KONTROLA (tylko odczyt): pięć wierszy, wszystkie "true"
SELECT 'columns' AS what, count(*) = 2 AS ok FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'warehouse_shipments' AND column_name IN ('lines', 'market_kg')
UNION ALL SELECT p, position('/*CR101c:' IN pg_get_functiondef(p::regprocedure)) > 0
  FROM unnest(ARRAY['public.dispatch_flight_full(uuid,text,text,integer,boolean,uuid)', 'public.release_cancelled_mission()',
    'public.cargo_transit_credit(uuid)', 'public.my_warehouses()']) p;
