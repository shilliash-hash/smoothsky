-- 0222 · CR-136 · Connections na tablicy odlotów: czekający pasażerowie wszystkich linii w jednym miejscu
-- Ręczna, powtarzalna migracja (Supabase SQL Editor, cały plik). PRZED frontendem. Wymaga 0219 (CR-128).
--
-- Zasady (Maciek, 2026-12-30):
--   * Pasażerom jest obojętne, kto ich zawiezie: hub dostaje pełne zaliczenie do satysfakcji także od obcej linii
--     (connections_foreign_credit 0,5 -> 1). Dotyczy lotów wysłanych po tej migracji; waga lotów w powietrzu jest już zapisana.
--   * Wszystkie połączenia widać od razu (bez okna 24 h dla właściciela). Obca linia nie dostaje SC ani reputacji, tylko licznik w dossier.
--   * „Local PAX” = ilu ludzi ze zwykłej puli może dopełnić lot: min(pula startu, wolne miejsce w puli celu), jak w wycenie.
--     To szacunek: nasycenie trasy, reputację i MTOW dolicza dopiero Dispatch. Wycena, pule, rozliczenie i company_ledger bez zmian.
--   * Pasażerów kont powiązanych (sc_linked_users) nie pokazujemy, bo dispatch i tak ich nie zabierze.
-- Koszt: jedna funkcja odczytu, 50 par na stronę (keyset), jeden mały indeks częściowy. Przeglądarka pyta dopiero po otwarciu zakładki.
--
-- ROLLBACK (najpierw frontend): UPDATE public.economy_config SET value='0.5' WHERE key='connections_foreign_credit';
--   DROP FUNCTION public.connections_world(timestamptz,text,text,text[]); DROP FUNCTION public.company_connections_flown(text);
--   Tabela connection_carrier_totals i nowa connections_tick() mogą zostać.
BEGIN;

DO $pre$ BEGIN
  IF to_regclass('public.connection_groups') IS NULL OR to_regprocedure('public.cx_linked(uuid,uuid)') IS NULL THEN RAISE EXCEPTION '0222 needs 0219 (CR-128) first'; END IF;
END $pre$;

-- 1) Pełne zaliczenie dla huba (tylko gdy nadal stoi wartość domyślna z 0219) ------------------------------------------------------------
UPDATE public.economy_config SET value = '1' WHERE key = 'connections_foreign_credit' AND value = '0.5'::jsonb;

-- 2) Indeksy: żywe grupy po terminie (stare zostają w tabeli 60 dni) i dowiezieni po przewoźniku -------------------------------------------
CREATE INDEX IF NOT EXISTS connection_groups_live ON public.connection_groups (expires_at) WHERE pax_left > 0;
CREATE INDEX IF NOT EXISTS connection_boardings_carrier ON public.connection_boardings (company_id) WHERE status = 'DELIVERED';

-- 3) Licznik „dla innych linii”: suma z grup już usuniętych przez sprzątanie ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.connection_carrier_totals (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  pax        bigint NOT NULL DEFAULT 0 CHECK (pax >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.connection_carrier_totals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.connection_carrier_totals FROM PUBLIC, anon, authenticated;

-- connections_tick() z 0219; zmienia się tylko sprzątanie na końcu.
CREATE OR REPLACE FUNCTION public.connections_tick() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE wk date := rp_week(now()) - 7; r record; a numeric; d numeric; used numeric; hubs int := 0; cleaned int := 0; old uuid[];
  cap numeric := economy_number_or('route_pledge_rep_week_cap', 3);
  rep_on boolean := coalesce((SELECT value = 'true'::jsonb FROM economy_config WHERE key = 'reputation_enabled'), true);
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('connections_tick')) THEN RETURN jsonb_build_object('busy', true); END IF;
  UPDATE connection_groups g SET ignored = true FROM companies c
   WHERE c.id = g.hub_company_id AND c.vacation_starts_at IS NOT NULL AND g.expires_at > c.vacation_starts_at AND g.pax_left > 0 AND NOT g.ignored;
  IF cx_flag('connections_enabled') AND now() >= rp_week_end(wk) + interval '24 hours' THEN
    FOR r IN SELECT q.company_id, q.icao FROM (
               SELECT g.hub_company_id AS company_id, g.hub_icao AS icao FROM connection_groups g WHERE g.expires_at > rp_week_end(wk) - interval '45 days'
               UNION
               SELECT b.credit_company_id, g.dest_icao FROM connection_boardings b JOIN connection_groups g ON g.id = b.group_id
                WHERE b.credit_company_id IS NOT NULL AND b.status = 'DELIVERED' AND b.resolved_at > rp_week_end(wk) - interval '45 days'
             ) q JOIN companies c ON c.id = q.company_id AND c.closed_at IS NULL AND c.vacation_starts_at IS NULL
              WHERE NOT EXISTS (SELECT 1 FROM connection_hub_weeks w WHERE w.company_id = q.company_id AND w.hub_icao = q.icao AND w.week_start = wk)
                AND EXISTS (SELECT 1 FROM cx_hubs(q.company_id) x WHERE x.icao = q.icao)
              ORDER BY 1, 2 LOOP
      SELECT avg(cx_satisfaction(r.company_id, r.icao, (wk + s)::timestamp AT TIME ZONE 'UTC')) INTO a FROM generate_series(1, 7) s;
      d := CASE WHEN a >= economy_number_or('connections_rep_high_avg', 85) THEN economy_number_or('connections_rep_high', 0.5)
                WHEN a >= economy_number_or('connections_rep_low_avg', 70) THEN economy_number_or('connections_rep_low', 0.25) ELSE 0 END;
      IF NOT rep_on THEN d := 0; END IF;
      PERFORM 1 FROM companies WHERE id = r.company_id FOR UPDATE;
      SELECT coalesce((SELECT sum(rep_delta) FROM route_pledge_weeks WHERE company_id = r.company_id AND week_start = wk), 0)
           + coalesce((SELECT sum(rep_delta) FROM connection_hub_weeks WHERE company_id = r.company_id AND week_start = wk), 0) INTO used;
      d := greatest(0, least(d, cap - used));
      INSERT INTO connection_hub_weeks (company_id, hub_icao, week_start, avg_sat, rep_delta) VALUES (r.company_id, r.icao, wk, a, d) ON CONFLICT DO NOTHING;
      IF FOUND THEN
        hubs := hubs + 1;
        IF d > 0 THEN UPDATE company_reputation SET score = least(100, score + d), updated_at = now() WHERE company_id = r.company_id; END IF;
      END IF;
    END LOOP;
  END IF;
  -- CR-136: usuwane grupy zabierają ze sobą swoje boardings, więc licznik z dossier zapisujemy przed usunięciem.
  SELECT array_agg(g.id) INTO old FROM connection_groups g WHERE g.expires_at < now() - interval '60 days'
     AND NOT EXISTS (SELECT 1 FROM connection_boardings b WHERE b.group_id = g.id AND b.status = 'ABOARD');
  INSERT INTO connection_carrier_totals AS t (company_id, pax)
    SELECT b.company_id, sum(b.pax) FROM connection_boardings b JOIN connection_groups g ON g.id = b.group_id
     WHERE g.id = ANY(old) AND b.status = 'DELIVERED' AND b.company_id <> g.hub_company_id GROUP BY b.company_id
    ON CONFLICT (company_id) DO UPDATE SET pax = t.pax + excluded.pax, updated_at = now();
  DELETE FROM connection_groups g WHERE g.id = ANY(old);
  GET DIAGNOSTICS cleaned = ROW_COUNT;
  DELETE FROM connection_links WHERE week_start < rp_week(now()) - 14;
  RETURN jsonb_build_object('hubs', hubs, 'cleaned', cleaned);
END $$;

CREATE OR REPLACE FUNCTION public.company_connections_flown(p_icao text) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN auth.uid() IS NULL THEN NULL ELSE (
    SELECT coalesce((SELECT t.pax FROM connection_carrier_totals t WHERE t.company_id = c.id), 0)
         + coalesce((SELECT sum(b.pax) FROM connection_boardings b JOIN connection_groups g ON g.id = b.group_id
                      WHERE b.company_id = c.id AND b.status = 'DELIVERED' AND g.hub_company_id <> c.id), 0)
      FROM companies c WHERE c.icao_code = upper(p_icao) AND NOT c.is_personal AND c.business_type = 'AIRLINE') END $$;

-- 4) Tablica: wszystkie pary hub -> cel, najkrótszy termin pierwszy ----------------------------------------------------------------------------
-- p_after_* = ostatni wiersz poprzedniej strony (keyset); p_from = tylko te lotniska startu (filtr „Your aircraft here”).
CREATE OR REPLACE FUNCTION public.connections_world(p_after_at timestamptz DEFAULT NULL, p_after_from text DEFAULT NULL,
  p_after_to text DEFAULT NULL, p_from text[] DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c companies%ROWTYPE; hidden uuid[]; res jsonb; more boolean; page int := 50;
  transit numeric := economy_number_or('transit_cap', 1.5); factors jsonb := (SELECT value FROM economy_config WHERE key = 'demand_factor_by_size');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000'; END IF;
  c := rp_my_airline();
  IF c.id IS NULL OR NOT cx_flag('connections_enabled') THEN RETURN jsonb_build_object('rows', '[]'::jsonb, 'more', false); END IF;
  IF cardinality(p_from) > 200 THEN RAISE EXCEPTION 'Too many airports' USING ERRCODE = '22023'; END IF;
  -- Raz na wywołanie zamiast cx_linked() dla każdego wiersza.
  SELECT coalesce(array_agg(x.id), '{}') INTO hidden FROM companies x WHERE x.id <> c.id AND (x.user_id = c.user_id OR x.user_id IN (
    SELECT CASE WHEN l.user_lo = c.user_id THEN l.user_hi ELSE l.user_lo END FROM sc_linked_users l WHERE c.user_id IN (l.user_lo, l.user_hi)));
  WITH pairs AS MATERIALIZED (
    SELECT g.hub_icao, g.dest_icao, sum(g.pax_left)::int AS pax, min(g.expires_at) AS at,
           bool_or(g.hub_company_id = c.id) AS mine, (array_agg(g.hub_company_id ORDER BY (g.hub_company_id = c.id) DESC, g.expires_at, g.id))[1] AS hub_company
      FROM connection_groups g
     WHERE g.pax_left > 0 AND g.expires_at > now() AND (p_from IS NULL OR g.hub_icao = ANY(p_from)) AND g.hub_company_id <> ALL(hidden)
     GROUP BY g.hub_icao, g.dest_icao
    HAVING p_after_at IS NULL OR (min(g.expires_at), g.hub_icao, g.dest_icao) > (p_after_at, coalesce(p_after_from, ''), coalesce(p_after_to, ''))
     ORDER BY 4, 1, 2 LIMIT page + 1
  ), shown AS MATERIALIZED (SELECT * FROM pairs ORDER BY at, hub_icao, dest_icao LIMIT page
  ), ports AS MATERIALIZED (                                                   -- pula liczona raz na lotnisko
    SELECT i.icao, a.lat, a.lon, a.longest_runway_ft AS rwy, passenger_stock(i.icao) AS stock, passenger_capacity(i.icao) AS cap,
           least(1, greatest(0, coalesce((factors->>(a.size - 1))::numeric, 1))) AS factor
      FROM (SELECT hub_icao AS icao FROM shown UNION SELECT dest_icao FROM shown) i JOIN airports a ON a.icao = i.icao
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('from', s.hub_icao, 'to', s.dest_icao, 'pax', s.pax, 'expires_at', s.at, 'mine', s.mine,
           'airline', CASE WHEN NOT s.mine THEN o.name END,
           'room', greatest(0, floor(least(f.stock, t.cap * transit - t.stock)))::int, 'factor', t.factor,
           'nm', round(airport_distance_nm(f.lat, f.lon, t.lat, t.lon))::int, 'rwy', least(f.rwy, t.rwy)) ORDER BY s.at, s.hub_icao, s.dest_icao), '[]'::jsonb),
         (SELECT count(*) > page FROM pairs)
    INTO res, more
    FROM shown s JOIN ports f ON f.icao = s.hub_icao JOIN ports t ON t.icao = s.dest_icao LEFT JOIN companies o ON o.id = s.hub_company;
  RETURN jsonb_build_object('rows', res, 'more', more);
END $$;

-- 5) Uprawnienia ---------------------------------------------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.connections_tick(), public.connections_world(timestamptz,text,text,text[]), public.company_connections_flown(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.connections_world(timestamptz,text,text,text[]), public.company_connections_flown(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.connections_tick() TO service_role;

COMMIT;
NOTIFY pgrst, 'reload schema';

-- Kontrola (tylko odczyt): 1 i liczba żywych par
SELECT value AS foreign_credit, (SELECT count(*) FROM (SELECT DISTINCT hub_icao, dest_icao FROM public.connection_groups WHERE pax_left > 0 AND expires_at > now()) q) AS live_pairs
  FROM public.economy_config WHERE key = 'connections_foreign_credit';
