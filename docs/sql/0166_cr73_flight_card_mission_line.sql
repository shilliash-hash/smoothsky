-- 0166 — CR-73: informacja o misji specjalnej na istniejącej karcie lotu (#flights-logbook, CR-59b).
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). WYMAGA 0144 + 0145 (render karty FLIGHT) i 0132/0155 (Local Ops, Special Ops).
-- Decyzja (Maciek, 2026-12-15): zamiast osobnych wpisów w #airline-news — dopisać misję do karty lotu, która i tak jest wysyłana
-- (zero nowych wpisów, zero nowych triggerów, zero zmian w rozliczeniu; karta lotu dalej przechodzi opóźnienie 30 min,
-- ponowną weryfikację lotu, opt-out pilota i cap kanału).
--
-- Co dopisuje karta lotu (jedna dodatkowa linia, tylko gdy lot był misją):
--   * special_missions COMPLETED: MEDEVAC / AOG / Charter / Relief (kryzys CR-47) + tytuł Local Ops, na czas / spóźniona (z zapasem do terminu);
--   * relay CR-32 i Airport Special Ops CR-65: odcinek towarowy + docelowe lotnisko kontraktu.
-- Bez wypłaty SC (nie licytujemy zarobków). Wyłącznik: discord_feed_config 'flight_mission_line' = false.
--
-- Technicznie: nowa funkcja pomocnicza discord_feed_mission_line(flight) + podmiana JEDNEJ linii w definicji discord_feed_render
-- (kotwica `'Arrived at ' || ...`), z markerem /*CR73:mission*/. Bez kotwicy migracja się zatrzymuje (nic nie psuje).
-- UWAGA REPLAY: 0144 / 0145 zawierają pełną kopię discord_feed_render bez tej linii — po ich ponownym uruchomieniu uruchom 0166 jeszcze raz.
-- Rollback: UPDATE public.discord_feed_config SET value='false' WHERE key='flight_mission_line';  (linia znika od razu)

BEGIN;

DO $$ BEGIN
  IF to_regprocedure('public.discord_feed_render(public.discord_feed_outbox)') IS NULL THEN RAISE EXCEPTION '0166 needs 0144/0145 (CR-59/59b) first'; END IF;
  IF to_regclass('public.special_missions') IS NULL OR to_regclass('public.coop_cargo_contracts') IS NULL THEN RAISE EXCEPTION '0166 needs special_missions / coop_cargo_contracts'; END IF;
END $$;

INSERT INTO public.discord_feed_config(key, value, description) VALUES
  ('flight_mission_line', 'true', 'CR-73: karta lotu (#flights-logbook) dostaje linię o misji specjalnej / relay (false = bez linii)')
ON CONFLICT (key) DO NOTHING;

-- Linia o misji dla jednego lotu. Tylko odczyt, nigdy nie rzuca (błąd → brak linii). Indeks: special_missions_flight_idx (unikalny).
CREATE OR REPLACE FUNCTION public.discord_feed_mission_line(p_flight uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE m public.special_missions; k public.coop_cargo_contracts; cid uuid; lbl text; spare text; mins integer;
BEGIN
  IF coalesce((public.discord_feed_cfg('flight_mission_line'))::text, 'true') <> 'true' THEN RETURN NULL; END IF;

  SELECT * INTO m FROM public.special_missions WHERE flight_id = p_flight AND status = 'COMPLETED';
  IF FOUND THEN
    lbl := CASE WHEN m.world_event_id IS NOT NULL THEN 'Crisis relief'
                WHEN m.category = 'MEDEVAC' THEN 'Medevac'
                WHEN m.category = 'AOG'     THEN 'AOG parts run'
                WHEN m.category = 'RELIEF'  THEN 'Relief'
                WHEN m.category = 'CHARTER' THEN 'Charter'
                ELSE 'Special mission' END;
    IF m.delivered_late THEN
      spare := 'delivered late';
    ELSIF m.deadline_at IS NOT NULL AND m.completed_at IS NOT NULL AND m.completed_at <= m.deadline_at THEN
      mins := floor(extract(epoch FROM (m.deadline_at - m.completed_at)) / 60)::integer;
      spare := 'on time · ' || (mins / 60) || 'h ' || lpad((mins % 60)::text, 2, '0') || 'm before the deadline';
    ELSE
      spare := 'on time';
    END IF;
    RETURN '★ **Special mission** · ' || lbl
        || coalesce(' · ' || nullif(public.discord_escape(m.local_title, 60), ''), '')
        || ' · ' || spare;
  END IF;

  -- Relay CR-32 / Airport Special Ops CR-65: lot należy do kontraktu przez flights.estimate (jedna linia wg klucza głównego)
  SELECT nullif(f.estimate->'coop'->>'contract_id', '')::uuid INTO cid FROM public.flights f
   WHERE f.id = p_flight AND f.estimate ? 'coop_leg_id';
  IF cid IS NOT NULL THEN
    SELECT * INTO k FROM public.coop_cargo_contracts WHERE id = cid;
    IF FOUND THEN
      RETURN CASE WHEN k.special_ops_id IS NOT NULL THEN '★ **Airport Special Ops** shipment' ELSE '★ **Relay freight** leg' END
          || ' → ' || public.discord_feed_airport_label(k.final_dest_icao)
          || CASE WHEN k.status = 'DELIVERED' THEN ' · delivered' ELSE '' END;
    END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'discord_feed_mission_line(%) failed: %', p_flight, SQLERRM;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.discord_feed_mission_line(uuid) FROM PUBLIC, anon, authenticated;

-- Podmiana jednej linii w discord_feed_render (idempotentna; zatrzymuje się, gdy kotwicy brak)
DO $$
DECLARE def text; anchor text := E'''Arrived at '' || public.discord_feed_airport_label(fx.dest_icao),';
BEGIN
  def := pg_get_functiondef('public.discord_feed_render(public.discord_feed_outbox)'::regprocedure);
  IF position('/*CR73:mission*/' IN def) > 0 THEN RAISE NOTICE '0166: render already patched'; RETURN; END IF;
  IF position(anchor IN def) = 0 THEN RAISE EXCEPTION '0166: anchor not found in discord_feed_render (was it replaced?)'; END IF;
  def := replace(def, anchor, anchor || E'\n         /*CR73:mission*/ public.discord_feed_mission_line(fx.flight_id),');
  EXECUTE def;
END $$;

COMMIT;
