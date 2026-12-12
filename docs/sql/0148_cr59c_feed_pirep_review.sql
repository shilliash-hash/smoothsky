-- 0148 — CR-59c: Discord feed × PIREP review (CR-60, 0146/0147).
-- Ręczna, powtarzalna migracja (Supabase SQL Editor). WYMAGA 0144/0145 (CR-59) i 0146 (CR-60). Drugie uruchomienie niczego nie zmienia.
--
-- Problem: Override & Settle (0146) zmienia lot CANCELLED → COMPLETED, ale telemetry.cancellation_reason zostaje.
--   discord_feed_flight_ok traktował to jako unieważnienie, więc wpisy lotu (#flights-logbook), rekordu i debiutu
--   przepadały jako DROPPED / FLIGHT_INVALID mimo zatwierdzenia przez admina (np. NLR162).
-- Zmiany:
--   1. discord_feed_flight_ok: lot z review.state = 'OVERRIDDEN' jest ważny (ta sama definicja jest w 0144 w repo).
--   2. Trigger na pirep_reviews (AFTER UPDATE OF state): po DISMISSED albo OVERRIDDEN wpisy tego lotu odrzucone jako
--      FLIGHT_INVALID wracają do kolejki (PENDING, wysyłka w najbliższym przebiegu), jeśli lot zakończył się < 24 h temu:
--        * FLIGHT (#flights-logbook) i AIRLINE_DEBUT (gdy debiut był tym lotem) — zawsze,
--        * LANDING_RECORD — tylko gdy nadal jest najlepszy na typie (flaga „all-time” przeliczona na nowo).
--      Override: fakt lotu powstaje dopiero przy Override (completed_at = now()), więc wpisy idą normalną ścieżką
--      z 30-min opóźnieniem; trigger dotyczy wtedy tylko wcześniej odrzuconych wierszy (zwykle brak).
--      CLAWBACK / CONFIRM: nic nie wraca.
--   Hook na pirep_reviews (rzadkie UPDATE-y), nie na flights (telemetry zmienia się przy każdej pozycji ACARS).
-- Rollback: DROP TRIGGER IF EXISTS cr59_feed_pirep_review ON public.pirep_reviews; (definicja flight_ok może zostać)

BEGIN;

DO $$ BEGIN
  IF to_regclass('public.discord_feed_outbox') IS NULL THEN RAISE EXCEPTION '0148 needs 0144 (CR-59) first'; END IF;
  IF to_regclass('public.pirep_reviews') IS NULL THEN RAISE EXCEPTION '0148 needs 0146 (CR-60) first'; END IF;
END $$;

-- Lot nadal ważny w chwili wysyłki (R4): COMPLETED, bez flag review i bez unieważnienia ACARS.
-- CR-60 (0146): Override & Settle zostawia cancellation_reason w telemetrii — lot zatwierdzony przez admina (review.state
-- = OVERRIDDEN) jest ważny (0148 / CR-59c; ta sama definicja tutaj, żeby replay 0144 jej nie cofnął).
CREATE OR REPLACE FUNCTION public.discord_feed_flight_ok(p_flight uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce((
    SELECT f.status = 'COMPLETED'
       AND (NOT coalesce(f.telemetry ? 'cancellation_reason', false) OR coalesce(f.telemetry->'review'->>'state', '') = 'OVERRIDDEN')
       AND CASE WHEN jsonb_typeof(f.telemetry->'review_flags') = 'array' THEN jsonb_array_length(f.telemetry->'review_flags') = 0 ELSE true END
      FROM public.flights f WHERE f.id = p_flight), false)
$$;

CREATE OR REPLACE FUNCTION public.cr59_pirep_review_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE fx public.flight_career_facts; o public.discord_feed_outbox; min_nm integer; min_vs integer; prev_type integer; prev_all integer;
BEGIN
  SELECT * INTO fx FROM public.flight_career_facts WHERE flight_id = NEW.flight_id;
  IF NOT FOUND OR fx.completed_at < now() - interval '24 hours' OR NOT public.discord_feed_flight_ok(NEW.flight_id) THEN RETURN NULL; END IF;

  UPDATE public.discord_feed_outbox SET status = 'PENDING', reason = NULL, not_before = now(), attempts = 0, request_id = NULL
   WHERE status = 'DROPPED' AND reason = 'FLIGHT_INVALID'
     AND (dedup_key = 'flight:' || NEW.flight_id
          OR (kind = 'AIRLINE_DEBUT' AND dedup_key = 'debut:' || fx.company_id AND payload->>'flight_id' = NEW.flight_id::text));

  SELECT * INTO o FROM public.discord_feed_outbox WHERE dedup_key = 'record:' || NEW.flight_id AND status = 'DROPPED' AND reason = 'FLIGHT_INVALID';
  IF FOUND THEN
    min_nm := coalesce((public.discord_feed_cfg('record_min_nm'))::text::integer, 20);
    min_vs := coalesce((public.discord_feed_cfg('record_min_vs'))::text::integer, 5);
    SELECT min(x.landing_vs_abs) INTO prev_type FROM public.flight_career_facts x
     WHERE x.is_acars AND x.landing_vs_abs IS NOT NULL AND x.aircraft_type_id IS NOT DISTINCT FROM fx.aircraft_type_id
       AND x.landing_vs_abs >= min_vs AND x.distance_nm >= min_nm AND x.flight_id <> fx.flight_id;
    SELECT min(x.landing_vs_abs) INTO prev_all FROM public.flight_career_facts x
     WHERE x.is_acars AND x.landing_vs_abs IS NOT NULL AND x.landing_vs_abs >= min_vs AND x.distance_nm >= min_nm AND x.flight_id <> fx.flight_id;
    IF prev_type IS NULL OR fx.landing_vs_abs < prev_type THEN
      UPDATE public.discord_feed_outbox SET status = 'PENDING', reason = NULL, not_before = now(), attempts = 0, request_id = NULL,
             payload = payload || jsonb_build_object('prev_type', prev_type, 'prev_all', prev_all,
                                                     'global', (prev_all IS NULL OR fx.landing_vs_abs < prev_all))
       WHERE id = o.id;
    END IF;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'cr59_pirep_review_trigger(%) failed: %', NEW.flight_id, SQLERRM; RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS cr59_feed_pirep_review ON public.pirep_reviews;
CREATE TRIGGER cr59_feed_pirep_review AFTER UPDATE OF state ON public.pirep_reviews
  FOR EACH ROW WHEN (NEW.state IN ('DISMISSED','OVERRIDDEN') AND OLD.state IS DISTINCT FROM NEW.state)
  EXECUTE FUNCTION public.cr59_pirep_review_trigger();

REVOKE ALL ON FUNCTION public.discord_feed_flight_ok(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cr59_pirep_review_trigger() FROM PUBLIC, anon, authenticated;

COMMIT;
