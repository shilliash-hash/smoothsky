-- 0153 CR-63b: punctuality without the TOD hold + radar "paused" markers
-- Manual migration (Supabase SQL editor), repeatable. Requires 0139 (reputation_apply) and 0152 (telemetry.tod_hold_used_sec).
--   1) reputation_apply: identical to 0139 except `actual` (wall clock departure -> completion) no longer contains the
--      long-haul TOD hold (telemetry.tod_hold_used_sec, written by acars_position 0152). An ordinary pause still counts as a delay.
--      Applies only to flights completed after this migration; settled flights and frozen quotes are never recalculated.
--   2) get_live_radar_paused(): ids of ACARS flights that are paused right now (last report <= 150 s old, "paused": true).
--      Same visibility as get_live_radar_flights (already public); returns no telemetry, a handful of rows.
-- Rollback: re-run 0139 for (1); DROP FUNCTION public.get_live_radar_paused();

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
      -- CR-63: a TOD hold (long-haul) is not a delay; an ordinary pause is (wall clock, as before)
      actual := greatest(0, extract(epoch FROM f.completed_at - f.departed_at) / 60.0
                            - coalesce((f.telemetry->>'tod_hold_used_sec')::numeric, 0) / 60.0);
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

CREATE OR REPLACE FUNCTION public.get_live_radar_paused()
RETURNS TABLE(flight_id uuid, pause_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT f.id, CASE WHEN f.telemetry->'live'->>'pause_kind' = 'TOD' THEN 'TOD' ELSE 'PAUSE' END
  FROM public.flights f
  WHERE f.status = 'EN_ROUTE' AND f.execution_source = 'ACARS_AGENT'
    AND f.telemetry->'live'->>'paused' = 'true'
    AND (f.telemetry->'live'->>'received_at')::timestamptz > now() - interval '150 seconds'
$$;
REVOKE ALL ON FUNCTION public.get_live_radar_paused() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_live_radar_paused() TO anon, authenticated, service_role;
COMMENT ON FUNCTION public.get_live_radar_paused() IS 'CR-63b: active ACARS flights whose simulator is paused right now (ids only, same visibility as the live radar).';
