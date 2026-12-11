-- 0139 · CR-55 Reputacja linii (Service Rating)
-- Ręczna, powtarzalna migracja (PROD, Supabase SQL Editor). Jedna transakcja: brak którejkolwiek kotwicy = RAISE, nic się nie zmienia.
-- Wymaga: 0084 (saturation), 0118/0115 (freightery CR-43), 0128 (flight_career_facts), 0138 (CR-54 mx_overdue_state).
-- Po ponownym uruchomieniu którejś z tych migracji (nadpisuje funkcje wyceny / profilu) uruchom 0139 jeszcze raz.
--
-- Decyzje Maćka (11.12.2026, raport audits/cr55-reputation-2026-12-11):
--   * PAX i cargo; start 50 dla wszystkich od wdrożenia, bez backfillu; freelancerzy wpływają (przełącznik w Admin).
--   * D1 loty nie-ACARS nigdy nie podnoszą oceny (kary liczą się dla wszystkich). D2 PAX ±5% fare / ±8% popyt, cargo ±3% / ±5%.
--   * D3 misje liczą się do oceny, ale bez mnożnika. D5 nowa firma = min(50, najniższa ocena firm właściciela z 30 dni).
--   * D6 brak zaniku (urlop nie karze). D7 publicznie: ocena + pasmo + 4 obszary jako pasma, bez liczb składowych.
--
-- Co robi:
--   1) economy_config: klucze reputation_* (skalary, zakresy pilnowane CHECK).
--   2) company_reputation (1 wiersz na firmę) + company_reputation_events (1 wąski wiersz na zakończony lot, bez JSONB).
--   3) Wycena: mnożniki z aktualnej oceny trafiają do quote.reputation i są zamrażane z całym estimate przy dispatchu.
--      Settlement nie jest zmieniany: rozlicza zamrożone revenue. Przy ocenie 50 (m = 0) wycena jest identyczna jak przed 0139.
--   4) Odroczony trigger przy COMMIT (jak 0128) liczy ocenę lotu i aktualizuje firmę. Błąd = WARNING, rozliczenie lotu nigdy nie jest blokowane.
--   5) Profil publiczny (Dossier): reputation {score, band, provisional, areas (pasma)}.
-- Nie zmienia: rozliczonych lotów, zamrożonych wycen, settle_flight, ledgera, ACARS, lig, misji (poza neutralnym mnożnikiem = 1).
--
-- Wyłącznik bez cofania kodu: UPDATE economy_config SET value='false' WHERE key='reputation_enabled';
--   (efekty w wycenie = 1, nowe loty nie zmieniają oceny; zapisane oceny zostają).
-- Rollback (pełny):
--   DROP TRIGGER IF EXISTS flights_reputation ON public.flights; DROP TRIGGER IF EXISTS r55_stamp_flight ON public.flights;
--   DROP TRIGGER IF EXISTS companies_reputation_init ON public.companies;
--   + przywrócenie flight_quote_without_fobs / flight_quote_cargo / flight_quote_freighter / flight_quote_loaded /
--     get_public_company_profile z definicji sprzed 0139 (pg_get_functiondef przed wdrożeniem) albo ponowne uruchomienie 0084/0118/0128/0133.
--   DROP TABLE public.company_reputation_events, public.company_reputation; DELETE FROM economy_config WHERE key LIKE 'reputation\_%';

BEGIN;

-- 1) Ustawienia ----------------------------------------------------------------------------------------------------------------
INSERT INTO public.economy_config (key, value, description) VALUES
 ('reputation_enabled',                 'true',  'CR-55: master switch. Off = no reputation effect in quotes and no rating updates (stored ratings stay).'),
 ('reputation_freelancer_enabled',      'true',  'CR-55: flights flown by freelance/roster pilots of another account affect the airline rating.'),
 ('reputation_alpha',                   '0.06',  'CR-55: EWMA step per 1.0 flight weight.'),
 ('reputation_w_landing',               '0.45',  'CR-55: weight of the landing component (ACARS grade).'),
 ('reputation_w_punctuality',           '0.35',  'CR-55: weight of the punctuality component.'),
 ('reputation_w_completion',            '0.10',  'CR-55: weight of the completion component.'),
 ('reputation_w_mx',                    '0.10',  'CR-55: weight of the MRO state at dispatch.'),
 ('reputation_landing_butter',          '100',   'CR-55: landing score for BUTTER.'),
 ('reputation_landing_smooth',          '80',    'CR-55: landing score for SMOOTH.'),
 ('reputation_landing_normal',          '50',    'CR-55: landing score for NORMAL.'),
 ('reputation_landing_hard',            '10',    'CR-55: landing score for HARD.'),
 ('reputation_punct_block_factor',      '1.25',  'CR-55: scheduled block = frozen cruise estimate x this factor + taxi minutes (PROD 60 d: median block ~ +55% vs cruise estimate).'),
 ('reputation_punct_taxi_min',          '20',    'CR-55: taxi/climb/descent minutes added to the scheduled block.'),
 ('reputation_punct_grace_min',         '15',    'CR-55: on-time window after the scheduled block (airline 15-minute standard).'),
 ('reputation_punct_zero_factor',       '1.75',  'CR-55: block time (x scheduled block) at which punctuality reaches 0 and the late cap applies.'),
 ('reputation_early_cutoff_pct',        '0.75',  'CR-55: block time below this fraction of the estimate excludes punctuality (sim-rate guard).'),
 ('reputation_cap_hard',                '35',    'CR-55: maximum flight rating after a HARD landing.'),
 ('reputation_cap_overdue',             '40',    'CR-55: maximum flight rating when dispatched with an overdue check.'),
 ('reputation_cap_late',                '40',    'CR-55: maximum flight rating when later than the zero-punctuality threshold.'),
 ('reputation_divert_completion',       '85',    'CR-55: completion score for a flight finished after a divert.'),
 ('reputation_mx_overdue',              '30',    'CR-55: MRO component when dispatched OVERDUE/GROUNDED.'),
 ('reputation_min_block_minutes',       '20',    'CR-55: flights planned shorter than this never raise the rating (penalties still apply).'),
 ('reputation_daily_positive_cap',      '20',    'CR-55: rating-raising flights per company per rolling 24 h.'),
 ('reputation_weight_min',              '0.33',  'CR-55: minimum flight weight (planned minutes / 60 is clamped to this range).'),
 ('reputation_weight_max',              '1.5',   'CR-55: maximum flight weight.'),
 ('reputation_abandon_r',               '0',     'CR-55: rating of an abandoned divert.'),
 ('reputation_abandon_w',               '1.0',   'CR-55: weight of an abandoned divert.'),
 ('reputation_airborne_cancel_r',       '10',    'CR-55: rating of a cancellation after departure.'),
 ('reputation_airborne_cancel_w',       '1.0',   'CR-55: weight of a cancellation after departure.'),
 ('reputation_stale_r',                 '25',    'CR-55: rating of a CR-51 ACARS stale auto-cancel.'),
 ('reputation_stale_w',                 '0.7',   'CR-55: weight of a CR-51 ACARS stale auto-cancel.'),
 ('reputation_noshow_r',                '40',    'CR-55: rating of a dispatch timeout / preflight cap (no-show).'),
 ('reputation_noshow_w',                '0.5',   'CR-55: weight of a dispatch timeout / preflight cap (no-show).'),
 ('reputation_invalidated_r',           '0',     'CR-55: rating of a flight invalidated by ACARS checks (e.g. TIME_ACCELERATION_DETECTED).'),
 ('reputation_invalidated_w',           '1.0',   'CR-55: weight of a flight invalidated by ACARS checks.'),
 ('reputation_pax_fare_pct',            '0.05',  'CR-55: ticket price change at rating 0/100 (±).'),
 ('reputation_pax_load_pct',            '0.08',  'CR-55: passenger demand change at rating 0/100 (±); never above seats, stock or 100% demand.'),
 ('reputation_cargo_rate_pct',          '0.03',  'CR-55: cargo rate change at rating 0/100 (±).'),
 ('reputation_cargo_load_pct',          '0.05',  'CR-55: cargo demand change at rating 0/100 (±); never above 100% of supply.'),
 ('reputation_new_company_lookback_days','30',   'CR-55: a new company of the same owner starts at min(50, lowest rating of their companies within this window).')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.reputation_config_ok(p_key text, p_value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT CASE
    WHEN p_key NOT LIKE 'reputation\_%' THEN true
    WHEN p_key IN ('reputation_enabled','reputation_freelancer_enabled') THEN jsonb_typeof(p_value) = 'boolean'
    WHEN jsonb_typeof(p_value) <> 'number' THEN false
    ELSE (p_value #>> '{}')::numeric BETWEEN
      CASE WHEN p_key IN ('reputation_alpha') THEN 0.005
           WHEN p_key IN ('reputation_weight_min','reputation_weight_max') THEN 0.05
           WHEN p_key IN ('reputation_punct_block_factor') THEN 1
           WHEN p_key IN ('reputation_punct_zero_factor') THEN 1.05
           WHEN p_key IN ('reputation_daily_positive_cap') THEN 1
           ELSE 0 END
    AND
      CASE WHEN p_key IN ('reputation_alpha') THEN 0.5
           WHEN p_key LIKE 'reputation\_w\_%' THEN 1
           WHEN p_key LIKE 'reputation\_landing\_%' OR p_key LIKE 'reputation\_cap\_%' OR p_key LIKE 'reputation\_%\_r'
             OR p_key IN ('reputation_divert_completion','reputation_mx_overdue') THEN 100
           WHEN p_key LIKE 'reputation\_%\_w' THEN 3
           WHEN p_key IN ('reputation_punct_grace_min','reputation_punct_taxi_min') THEN 240
           WHEN p_key IN ('reputation_early_cutoff_pct') THEN 1
           WHEN p_key IN ('reputation_punct_block_factor') THEN 3
           WHEN p_key IN ('reputation_punct_zero_factor') THEN 5
           WHEN p_key IN ('reputation_min_block_minutes') THEN 240
           WHEN p_key IN ('reputation_daily_positive_cap') THEN 500
           WHEN p_key IN ('reputation_weight_min','reputation_weight_max') THEN 5
           WHEN p_key LIKE 'reputation\_%\_pct' THEN 0.5
           WHEN p_key IN ('reputation_new_company_lookback_days') THEN 365
           ELSE 0 END
  END $$;

DO $bounds$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.economy_config'::regclass AND conname = 'reputation_config_bounds') THEN
    ALTER TABLE public.economy_config ADD CONSTRAINT reputation_config_bounds CHECK (public.reputation_config_ok(key, value));
  END IF;
END $bounds$;

-- 2) Tabele ----------------------------------------------------------------------------------------------------------------------
-- Bez FK do companies: ocena właściciela przeżywa usunięcie firmy (D5: nowa firma nie zeruje złej reputacji).
CREATE TABLE IF NOT EXISTS public.company_reputation (
  company_id      uuid PRIMARY KEY,
  user_id         uuid NOT NULL,
  score           numeric(5,2) NOT NULL DEFAULT 50 CHECK (score BETWEEN 0 AND 100),
  c_landing       numeric(5,2) NOT NULL DEFAULT 50 CHECK (c_landing BETWEEN 0 AND 100),
  c_punctuality   numeric(5,2) NOT NULL DEFAULT 50 CHECK (c_punctuality BETWEEN 0 AND 100),
  c_reliability   numeric(5,2) NOT NULL DEFAULT 50 CHECK (c_reliability BETWEEN 0 AND 100),
  c_mx            numeric(5,2) NOT NULL DEFAULT 50 CHECK (c_mx BETWEEN 0 AND 100),
  counted_flights integer NOT NULL DEFAULT 0,
  last_event_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_reputation_user ON public.company_reputation (user_id);

CREATE TABLE IF NOT EXISTS public.company_reputation_events (
  flight_id     uuid PRIMARY KEY REFERENCES public.flights(id) ON DELETE CASCADE,
  company_id    uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('FLIGHT','WEB','ABANDON','CANCEL_AIRBORNE','INVALIDATED','STALE','NO_SHOW','CANCEL_GROUND','ADMIN')),
  note          text,                  -- SHORT / DAILY_CAP / FREELANCER_OFF / EARLY / DIVERT (dlaczego neutralne lub co wyłączono)
  r             smallint,              -- ocena lotu 0..100 (NULL = neutralne bez oceny)
  weight        numeric(4,2) NOT NULL DEFAULT 0,
  delta         numeric(6,2) NOT NULL DEFAULT 0,
  score_after   numeric(5,2) NOT NULL,
  c_landing     smallint,
  c_punctuality smallint,
  c_completion  smallint,
  c_mx          smallint,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS company_reputation_events_company ON public.company_reputation_events (company_id, created_at DESC);

-- Zdarzenia są niezmienne (kasowanie tylko kaskadą przy usunięciu lotu przez admin cleanup).
CREATE OR REPLACE FUNCTION public.reputation_events_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN RAISE EXCEPTION 'company_reputation_events is append-only'; END $$;
DROP TRIGGER IF EXISTS company_reputation_events_no_update ON public.company_reputation_events;
CREATE TRIGGER company_reputation_events_no_update BEFORE UPDATE ON public.company_reputation_events
  FOR EACH ROW EXECUTE FUNCTION public.reputation_events_immutable();

ALTER TABLE public.company_reputation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_reputation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_reputation, public.company_reputation_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_reputation, public.company_reputation_events TO authenticated;
DROP POLICY IF EXISTS company_reputation_owner_read ON public.company_reputation;
CREATE POLICY company_reputation_owner_read ON public.company_reputation FOR SELECT TO authenticated
  USING (company_id IN (SELECT id FROM public.companies WHERE user_id = auth.uid()));
DROP POLICY IF EXISTS company_reputation_events_owner_read ON public.company_reputation_events;
CREATE POLICY company_reputation_events_owner_read ON public.company_reputation_events FOR SELECT TO authenticated
  USING (company_id IN (SELECT id FROM public.companies WHERE user_id = auth.uid()));

-- Start: wszystkie istniejące firmy = 50 (decyzja 4, bez backfillu).
INSERT INTO public.company_reputation (company_id, user_id)
SELECT id, user_id FROM public.companies ON CONFLICT (company_id) DO NOTHING;

-- Nowa firma: min(50, najniższa ocena firm tego właściciela z okna lookback) — D5.
CREATE OR REPLACE FUNCTION public.reputation_init_company() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE start numeric := 50;
BEGIN
  SELECT least(50, coalesce(min(r.score), 50)) INTO start
    FROM public.company_reputation r
   WHERE r.user_id = NEW.user_id AND r.company_id <> NEW.id
     AND (EXISTS (SELECT 1 FROM public.companies c WHERE c.id = r.company_id)
          OR r.updated_at > now() - make_interval(days => economy_number_or('reputation_new_company_lookback_days', 30)::int));
  INSERT INTO public.company_reputation (company_id, user_id, score) VALUES (NEW.id, NEW.user_id, start)
  ON CONFLICT (company_id) DO NOTHING;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.reputation_init_company() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS companies_reputation_init ON public.companies;
CREATE TRIGGER companies_reputation_init AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.reputation_init_company();

-- 3) Mnożniki w wycenie ------------------------------------------------------------------------------------------------------------
-- p_rules = komplet economy_config, który wycena i tak już czyta (bez dodatkowych odczytów konfiguracji).
CREATE OR REPLACE FUNCTION public.reputation_terms(p_company uuid, p_rules jsonb, p_mission boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH s AS (
    SELECT coalesce((SELECT score FROM public.company_reputation WHERE company_id = p_company), 50)::numeric AS score,
           coalesce((p_rules->>'reputation_enabled')::boolean, true) AS enabled),
  m AS (SELECT s.*, CASE WHEN NOT s.enabled OR p_mission THEN 0 ELSE round((s.score - 50) / 50, 4) END AS m FROM s)
  SELECT jsonb_build_object(
    'score', m.score, 'm', m.m, 'applied', m.enabled AND NOT p_mission,
    'excluded', CASE WHEN NOT m.enabled THEN 'DISABLED' WHEN p_mission THEN 'MISSION' END,
    'fare_mult',        round(1 + coalesce((p_rules->>'reputation_pax_fare_pct')::numeric, 0.05) * m.m, 4),
    'load_mult',        round(1 + coalesce((p_rules->>'reputation_pax_load_pct')::numeric, 0.08) * m.m, 4),
    'cargo_rate_mult',  round(1 + coalesce((p_rules->>'reputation_cargo_rate_pct')::numeric, 0.03) * m.m, 4),
    'cargo_load_mult',  round(1 + coalesce((p_rules->>'reputation_cargo_load_pct')::numeric, 0.05) * m.m, 4))
  FROM m $$;
REVOKE ALL ON FUNCTION public.reputation_terms(uuid, jsonb, boolean) FROM PUBLIC, anon, authenticated;

-- Popyt: kara zawsze działa, bonus nigdy nie podnosi popytu ponad max(bazowy, 100%). Przy mnożniku 1 zwraca bazę bez zmian.
CREATE OR REPLACE FUNCTION public.reputation_demand(p_base numeric, p_mult numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN coalesce(p_mult, 1) = 1 THEN p_base
              WHEN p_mult > 1 THEN least(greatest(p_base, 1), p_base * p_mult)
              ELSE p_base * p_mult END $$;

DO $patch$
DECLARE src text; anchor text;
  mission_expr text := $m$(nullif(current_setting('smoothsky.cargo',true),'')::jsonb->>'mission' IS NOT NULL OR nullif(coalesce(nullif(current_setting('smoothsky.cargo',true),'')::jsonb->>'coop_leg',''),'') IS NOT NULL)$m$;
BEGIN
  -- 3a) Bazowa wycena PAX: mnożniki, popyt PAX, saturation cargo, fare, ticket_unit_revenue, klucz 'reputation'.
  src := pg_get_functiondef('public.flight_quote_without_fobs(uuid,text)'::regprocedure);
  IF position('/*CR55:quote*/' IN src) = 0 THEN
    anchor := 'raw_pax:=pax; dfac:=';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR55: passenger demand anchor missing'; END IF;
    src := replace(src, anchor,
      'rules:=rules || jsonb_build_object(''reputation'',public.reputation_terms(f.company_id,rules,' || mission_expr || ')); /*CR55:quote*/'
      || ' IF (rules->''reputation''->>''cargo_load_mult'')::numeric<>1 AND rules->''saturation''->''cargo'' ? ''factor'' THEN'
      || ' rules:=jsonb_set(rules,''{saturation,cargo}'',(rules->''saturation''->''cargo'') || jsonb_build_object('
      || '''factor'',public.reputation_demand((rules->''saturation''->''cargo''->>''factor'')::numeric,(rules->''reputation''->>''cargo_load_mult'')::numeric),'
      || '''factor_before_reputation'',rules->''saturation''->''cargo''->''factor'')); END IF; '
      || anchor);
    anchor := 'pax:=round(raw_pax*dfac*(rules->''saturation''->''pax''->>''factor'')::numeric)::int;';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR55: passenger multiplier anchor missing (0084)'; END IF;
    src := replace(src, anchor,
      'pax:=round(raw_pax*public.reputation_demand(dfac*(rules->''saturation''->''pax''->>''factor'')::numeric,(rules->''reputation''->>''load_mult'')::numeric))::int;');
    anchor := '*(1+hub),2);';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR55: gross fare anchor missing'; END IF;
    src := replace(src, anchor, '*(1+hub)*(rules->''reputation''->>''fare_mult'')::numeric,2);');
    anchor := '*(1+hub),''distance_nm''';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR55: ticket_unit_revenue anchor missing'; END IF;
    src := replace(src, anchor, '*(1+hub)*(rules->''reputation''->>''fare_mult'')::numeric,''distance_nm''');
    anchor := 'RETURN jsonb_build_object(''saturation'',rules->''saturation'',';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR55: baseline JSON anchor missing'; END IF;
    src := replace(src, anchor, 'RETURN jsonb_build_object(''reputation'',rules->''reputation'',''saturation'',rules->''saturation'',');
    EXECUTE src;
  END IF;

  -- 3b) Cargo pasażerskich samolotów: stawka bazowa (specialist i Air Mail pochodzą z niej).
  src := pg_get_functiondef('public.flight_quote_cargo(uuid,text)'::regprocedure);
  IF position('/*CR55:cargo*/' IN src) = 0 THEN
    anchor := 'base_unit := r.cargo_pax_rate_ratio*fare/100;';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR55: cargo base unit anchor missing'; END IF;
    src := replace(src, anchor, 'base_unit := r.cargo_pax_rate_ratio*fare/100*coalesce((q->''reputation''->>''cargo_rate_mult'')::numeric,1); /*CR55:cargo*/');
    EXECUTE src;
  END IF;

  -- 3c) Freightery CR-43.
  src := pg_get_functiondef('public.flight_quote_freighter(jsonb,uuid,text,jsonb)'::regprocedure);
  IF position('/*CR55:freighter*/' IN src) = 0 THEN
    anchor := 'base_unit := ratio * base_fare * hop_mult / 100;';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR55: freighter base unit anchor missing'; END IF;
    src := replace(src, anchor, 'base_unit := ratio * base_fare * hop_mult / 100 * coalesce((q->''reputation''->>''cargo_rate_mult'')::numeric,1); /*CR55:freighter*/');
    EXECUTE src;
  END IF;

  -- 3d) Podgląd suwaków w Dispatch (payload_limits) musi liczyć tą samą stawką cargo.
  src := pg_get_functiondef('public.flight_quote_loaded(uuid,text,integer,boolean,uuid,numeric,integer)'::regprocedure);
  IF position('/*CR55:unit*/' IN src) = 0 THEN
    anchor := 'ELSE fare*r.cargo_pax_rate_ratio/100 END /*CR43:unit*/';
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR55: cargo unit preview anchor missing'; END IF;
    src := replace(src, anchor, 'ELSE fare*r.cargo_pax_rate_ratio/100*coalesce((q->''reputation''->>''cargo_rate_mult'')::numeric,1) END /*CR43:unit*/ /*CR55:unit*/');
    EXECUTE src;
  END IF;
END $patch$;

-- 4) Stan MRO zamrożony przy dispatchu (do składnika MRO). Osobny trigger BEFORE INSERT, po enforce_maintenance_dispatch.
CREATE OR REPLACE FUNCTION public.reputation_stamp_flight() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a fleet_aircraft%ROWTYPE; o jsonb; zone text := 'EXEMPT'; payload boolean;
BEGIN
  IF NEW.estimate ? 'reputation_mx' THEN RETURN NEW; END IF;
  SELECT * INTO a FROM fleet_aircraft WHERE id = NEW.aircraft_id;
  payload := coalesce(NEW.passengers, 0) > 0 OR coalesce((NEW.estimate->>'cargo_kg')::numeric, 0) > 0;
  IF FOUND AND payload AND a.ownership <> 'RENTAL' THEN
    IF NOT mx_overdue_active() THEN zone := 'OK';
    ELSE
      o := mx_overdue_state(a);
      zone := CASE WHEN (o->>'grounded')::boolean THEN 'GROUNDED' WHEN (o->>'overdue')::boolean THEN 'OVERDUE' ELSE 'OK' END;
    END IF;
  END IF;
  NEW.estimate := coalesce(NEW.estimate, '{}'::jsonb) || jsonb_build_object('reputation_mx', zone);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.reputation_stamp_flight() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS r55_stamp_flight ON public.flights;
CREATE TRIGGER r55_stamp_flight BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.reputation_stamp_flight();

-- 5) Ocena lotu i aktualizacja firmy -----------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reputation_band(p numeric) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p IS NULL THEN NULL WHEN p < 35 THEN 'POOR' WHEN p < 55 THEN 'FAIR' WHEN p < 70 THEN 'GOOD'
              WHEN p < 85 THEN 'EXCELLENT' ELSE 'ELITE' END $$;

CREATE OR REPLACE FUNCTION public.reputation_apply(p_flight uuid, p_old_status text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
  f flights%ROWTYPE; co companies%ROWTYPE; rep company_reputation%ROWTYPE; cfg jsonb;
  kind text; note text; r numeric; w numeric := 0; delta numeric := 0; new_score numeric;
  grade text; vs numeric; cl numeric; cp numeric; cc numeric; cm numeric; num numeric := 0; den numeric := 0;
  est numeric; actual numeric; sched numeric; allowed numeric; zero_at numeric; divert boolean; zone text; reason text;
  late_cap boolean := false; a numeric; n integer;
BEGIN
  SELECT * INTO f FROM flights WHERE id = p_flight;
  IF NOT FOUND OR f.status NOT IN ('COMPLETED','CANCELLED','ABANDONED') THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM company_reputation_events WHERE flight_id = f.id) THEN RETURN NULL; END IF;
  SELECT jsonb_object_agg(key, value) INTO cfg FROM economy_config WHERE key LIKE 'reputation\_%';
  cfg := coalesce(cfg, '{}'::jsonb);
  IF NOT coalesce((cfg->>'reputation_enabled')::boolean, true) THEN RETURN NULL; END IF;
  SELECT * INTO co FROM companies WHERE id = f.company_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Jeden wiersz firmy pod blokadą: serializuje oceny tej samej firmy.
  INSERT INTO company_reputation (company_id, user_id) VALUES (co.id, co.user_id) ON CONFLICT (company_id) DO NOTHING;
  SELECT * INTO rep FROM company_reputation WHERE company_id = co.id FOR UPDATE;

  -- Klasyfikacja ---------------------------------------------------------------------------------------------------
  reason := coalesce(f.telemetry->>'auto_cancel_reason', f.telemetry->>'recall_reason');
  IF auth.uid() IS NOT NULL AND auth.uid() <> co.user_id AND auth.uid() IS DISTINCT FROM f.pilot_id AND public.is_admin() THEN
    kind := 'ADMIN';
  ELSIF f.status = 'ABANDONED' THEN
    kind := 'ABANDON'; r := (cfg->>'reputation_abandon_r')::numeric; w := (cfg->>'reputation_abandon_w')::numeric;
  ELSIF f.status = 'CANCELLED' THEN
    IF reason IN ('DISPATCH_TIMEOUT','DISPATCH_PREFLIGHT_CAP') THEN
      kind := 'NO_SHOW'; r := (cfg->>'reputation_noshow_r')::numeric; w := (cfg->>'reputation_noshow_w')::numeric;
    ELSIF f.telemetry ? 'cancellation_reason' THEN     -- acars_invalidate (dziś: TIME_ACCELERATION_DETECTED przy PIREP)
      kind := 'INVALIDATED'; r := (cfg->>'reputation_invalidated_r')::numeric; w := (cfg->>'reputation_invalidated_w')::numeric;
    ELSIF reason = 'ACARS_STALE_TIMEOUT' THEN
      kind := 'STALE'; r := (cfg->>'reputation_stale_r')::numeric; w := (cfg->>'reputation_stale_w')::numeric;
    ELSIF f.departed_at IS NOT NULL OR p_old_status = 'EN_ROUTE' THEN
      kind := 'CANCEL_AIRBORNE'; r := (cfg->>'reputation_airborne_cancel_r')::numeric; w := (cfg->>'reputation_airborne_cancel_w')::numeric;
    ELSE
      kind := 'CANCEL_GROUND';
    END IF;
    cc := r;
  ELSIF coalesce(f.execution_source, '') <> 'ACARS_AGENT' THEN
    kind := 'WEB';            -- D1: web/manual nigdy nie podnosi oceny
  ELSE
    kind := 'FLIGHT';
    divert := f.divert_state IS NOT NULL;
    -- Lądowanie: fakt 0128 (próg zamrożony przy ingeście), awaryjnie ta sama reguła z settlement.
    SELECT landing_grade INTO grade FROM flight_career_facts WHERE flight_id = f.id;
    IF grade IS NULL THEN
      vs := round(abs(coalesce(public.specialization_jnum(f.settlement->'landing_rate_fpm'), public.specialization_jnum(f.telemetry->'landing_rate_fpm'))));
      IF vs BETWEEN 5 AND 5000 THEN grade := public.flight_career_grade(vs); END IF;
    END IF;
    cl := CASE grade WHEN 'BUTTER' THEN (cfg->>'reputation_landing_butter')::numeric WHEN 'SMOOTH' THEN (cfg->>'reputation_landing_smooth')::numeric
                     WHEN 'NORMAL' THEN (cfg->>'reputation_landing_normal')::numeric WHEN 'HARD' THEN (cfg->>'reputation_landing_hard')::numeric END;
    -- Punktualność: zegar ścienny odlot→zakończenie vs planowy blok z zamrożonego estimated_minutes (czas przelotowy):
    --   blok = est × block_factor + taxi; na czas do blok + grace; 0 przy blok × zero_factor. Po divercie i przy podejrzanie szybkim locie wyłączona.
    est := coalesce(f.estimated_minutes, 0);
    IF NOT divert AND est > 0 AND f.departed_at IS NOT NULL AND f.completed_at IS NOT NULL THEN
      actual := extract(epoch FROM f.completed_at - f.departed_at) / 60.0;
      IF actual < est * (cfg->>'reputation_early_cutoff_pct')::numeric THEN
        note := 'EARLY';
      ELSE
        sched := est * (cfg->>'reputation_punct_block_factor')::numeric + (cfg->>'reputation_punct_taxi_min')::numeric;
        allowed := sched + (cfg->>'reputation_punct_grace_min')::numeric;
        zero_at := greatest(allowed + 1, sched * (cfg->>'reputation_punct_zero_factor')::numeric);
        cp := CASE WHEN actual <= allowed THEN 100 ELSE greatest(0, 100 * (1 - (actual - allowed) / (zero_at - allowed))) END;
        late_cap := actual > zero_at;
      END IF;
    ELSIF divert THEN note := 'DIVERT';
    END IF;
    cc := CASE WHEN divert THEN (cfg->>'reputation_divert_completion')::numeric ELSE 100 END;
    zone := CASE WHEN divert THEN NULL ELSE f.estimate->>'reputation_mx' END;
    cm := CASE zone WHEN 'OK' THEN 100 WHEN 'OVERDUE' THEN (cfg->>'reputation_mx_overdue')::numeric WHEN 'GROUNDED' THEN (cfg->>'reputation_mx_overdue')::numeric END;
    IF cl IS NOT NULL THEN num := num + cl * (cfg->>'reputation_w_landing')::numeric;     den := den + (cfg->>'reputation_w_landing')::numeric; END IF;
    IF cp IS NOT NULL THEN num := num + cp * (cfg->>'reputation_w_punctuality')::numeric; den := den + (cfg->>'reputation_w_punctuality')::numeric; END IF;
    num := num + cc * (cfg->>'reputation_w_completion')::numeric; den := den + (cfg->>'reputation_w_completion')::numeric;
    IF cm IS NOT NULL THEN num := num + cm * (cfg->>'reputation_w_mx')::numeric;          den := den + (cfg->>'reputation_w_mx')::numeric; END IF;
    r := CASE WHEN den > 0 THEN num / den ELSE 100 END;
    IF grade = 'HARD' THEN r := least(r, (cfg->>'reputation_cap_hard')::numeric); END IF;
    IF zone IN ('OVERDUE','GROUNDED') THEN r := least(r, (cfg->>'reputation_cap_overdue')::numeric); END IF;
    IF late_cap THEN r := least(r, (cfg->>'reputation_cap_late')::numeric); END IF;
    w := least((cfg->>'reputation_weight_max')::numeric, greatest((cfg->>'reputation_weight_min')::numeric, est / 60.0));
    -- Anty-farmienie: tylko zmiany w górę są ograniczane (kary zawsze działają).
    IF r > rep.score THEN
      IF est < (cfg->>'reputation_min_block_minutes')::numeric THEN
        w := 0; note := 'SHORT';
      ELSE
        SELECT count(*) INTO n FROM company_reputation_events
         WHERE company_id = co.id AND kind = 'FLIGHT' AND delta > 0 AND created_at > now() - interval '24 hours';
        IF n >= (cfg->>'reputation_daily_positive_cap')::numeric THEN w := 0; note := 'DAILY_CAP'; END IF;
      END IF;
    END IF;
  END IF;

  -- Freelancer w cudzej linii (przełącznik w Admin): OFF = neutralnie w obie strony.
  IF f.pilot_id IS NOT NULL AND f.pilot_id <> co.user_id AND NOT coalesce((cfg->>'reputation_freelancer_enabled')::boolean, true) THEN
    w := 0; note := 'FREELANCER_OFF';
  END IF;
  IF kind IN ('WEB','CANCEL_GROUND','ADMIN') THEN w := 0; END IF;

  a := (cfg->>'reputation_alpha')::numeric * coalesce(w, 0);
  IF r IS NOT NULL AND a > 0 THEN
    delta := round(a * (r - rep.score), 2);
  END IF;
  new_score := least(100, greatest(0, rep.score + delta));

  INSERT INTO company_reputation_events (flight_id, company_id, kind, note, r, weight, delta, score_after,
                                         c_landing, c_punctuality, c_completion, c_mx)
  VALUES (f.id, co.id, kind, note, round(r)::smallint, round(coalesce(w, 0), 2), new_score - rep.score, new_score,
          round(cl)::smallint, round(cp)::smallint, round(cc)::smallint, round(cm)::smallint)
  ON CONFLICT (flight_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RETURN NULL; END IF;

  IF a > 0 THEN
    UPDATE company_reputation SET
      score         = new_score,
      c_landing     = CASE WHEN cl IS NULL THEN c_landing     ELSE least(100, greatest(0, c_landing     + a * (cl - c_landing)))     END,
      c_punctuality = CASE WHEN cp IS NULL THEN c_punctuality ELSE least(100, greatest(0, c_punctuality + a * (cp - c_punctuality))) END,
      c_reliability = CASE WHEN cc IS NULL THEN c_reliability ELSE least(100, greatest(0, c_reliability + a * (cc - c_reliability))) END,
      c_mx          = CASE WHEN cm IS NULL THEN c_mx          ELSE least(100, greatest(0, c_mx          + a * (cm - c_mx)))          END,
      counted_flights = counted_flights + 1, last_event_at = now(), updated_at = now()
    WHERE company_id = co.id;
  ELSE
    UPDATE company_reputation SET last_event_at = now() WHERE company_id = co.id;
  END IF;
  RETURN jsonb_build_object('kind', kind, 'r', round(r), 'weight', w, 'delta', new_score - rep.score, 'score', new_score);
END $$;
REVOKE ALL ON FUNCTION public.reputation_apply(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.flights_reputation_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  BEGIN
    PERFORM public.reputation_apply(NEW.id, OLD.status);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'reputation_apply(%) failed: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.flights_reputation_trigger() FROM PUBLIC, anon, authenticated;

-- Nazwa sortuje się po flights_career_fact, więc fakt lądowania z 0128 jest już zapisany.
DROP TRIGGER IF EXISTS flights_reputation ON public.flights;
CREATE CONSTRAINT TRIGGER flights_reputation
  AFTER UPDATE OF status ON public.flights
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status IN ('COMPLETED','CANCELLED','ABANDONED') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.flights_reputation_trigger();

-- 6) Profil publiczny (D7): liczba + pasmo + 4 obszary wyłącznie jako pasma ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.reputation_public(p_company uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'score', round(coalesce(r.score, 50)), 'band', public.reputation_band(coalesce(r.score, 50)),
    'rated_flights', coalesce(r.counted_flights, 0), 'provisional', coalesce(r.counted_flights, 0) < 5,
    'areas', jsonb_build_object(
      'landing',     public.reputation_band(coalesce(r.c_landing, 50)),
      'punctuality', public.reputation_band(coalesce(r.c_punctuality, 50)),
      'reliability', public.reputation_band(coalesce(r.c_reliability, 50)),
      'maintenance', public.reputation_band(coalesce(r.c_mx, 50))))
  FROM (SELECT 1) one LEFT JOIN public.company_reputation r ON r.company_id = p_company $$;
REVOKE ALL ON FUNCTION public.reputation_public(uuid) FROM PUBLIC, anon, authenticated;

DO $profile$
DECLARE src text; anchor text := '''leagues_as_of'',';
BEGIN
  src := pg_get_functiondef('public.get_public_company_profile(text)'::regprocedure);
  IF position('/*CR55:profile*/' IN src) = 0 THEN
    IF position(anchor IN src) = 0 THEN RAISE EXCEPTION 'CR55: public profile anchor missing (0128)'; END IF;
    src := replace(src, anchor, '''reputation'', public.reputation_public(c.id) /*CR55:profile*/, ' || anchor);
    EXECUTE src;
  END IF;
END $profile$;

COMMIT;

-- Post-check (odkomentuj i uruchom po wdrożeniu; tylko odczyt):
-- SELECT count(*) AS companies_rated, min(score), max(score) FROM public.company_reputation;               -- wszystkie = 50
-- SELECT count(*) FROM public.economy_config WHERE key LIKE 'reputation\_%';                               -- 40
-- SELECT tgname FROM pg_trigger WHERE tgname IN ('flights_reputation','r55_stamp_flight','companies_reputation_init'); -- 3 wiersze
-- SELECT proname, position('/*CR55:' IN prosrc) > 0 AS patched FROM pg_proc
--  WHERE proname IN ('flight_quote_without_fobs','flight_quote_cargo','flight_quote_freighter','flight_quote_loaded','get_public_company_profile');
-- SELECT has_function_privilege('authenticated','public.reputation_apply(uuid,text)','EXECUTE');           -- false
