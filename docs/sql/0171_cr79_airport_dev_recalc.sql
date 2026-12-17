-- 0171 · CR-79 · Airport development bar: recount instead of reset after a T change (Airport T-tool)
-- Manual, replayable migration (Supabase SQL Editor, whole file, one transaction). A second run changes nothing.
-- Requires 0155 (CR-65: airport_dev_state / airport_dev_facts / airport_dev_events) and 0160 (CR-69: admin_airport_size_set).
--
-- Why: admin_airport_size_set (T-tool), 0160b (starter rows) and 0165 (CR-69b traffic tuning) recomputed the bar target
-- from the new pools and set progress = 0 (CR-69 decision D3). The facts behind the bar were never deleted:
-- airport_dev_facts keeps every counted flight (pax, cargo_kg, weight, owner, UTC day, level), so the bar can be rebuilt.
--
-- What this file does (NO data change by itself — the backfill is the separate file 0171b):
--   1) airport_dev_recalc_log (one row per applied recount) + airport_dev_recalc_backup (old raw_pct / credit of every
--      fact that changed, for a manual rollback). Server-only: RLS on, no policies, no grants.
--   2) airport_dev_recalc_rows(icao, mode) — read-only replay of the CURRENT level's facts against the CURRENT frozen target:
--        recount : raw = weight × (pax / target_pax + cargo_kg / target_cargo_kg), the owner daily cap (airport_dev_owner_daily_pct,
--                  per owner, per UTC day, same predicate as airport_dev_ingest) replayed in completion order,
--                  0 while the airport was frozen (FREEZE / UNFREEZE events);
--        restore : every fact keeps the credit it got when it was counted (the % players saw before the reset).
--      "Current level" = facts with level = state.level, not voided, completed after the last event that LEFT this level
--      (LEVEL_UP / LEVEL_DOWN / ADMIN_SET with from_level = level). A T change writes no event, so it does not cut the stint.
--   3) airport_dev_recalc(icao, mode, apply, source, by) — server-only core. apply = false: dry run, no lock, no write.
--      apply = true: locks the bar row (same lock as airport_dev_ingest), rewrites raw_pct / credit of changed facts
--      (so CLAWBACK voids and the daily cap keep subtracting the right amount), sets progress, logs. Idempotent.
--   4) admin_airport_dev_recalc(icao, apply, mode) — admin RPC for the T-tool ("Preview" / "Recount bar").
--   5) admin_airport_size_set — same as 0160 except the bar: target from the new pools, then RECOUNT instead of progress = 0.
--
-- Never touched: flights, settlement, estimate, quotes, company_ledger, levels already reached (a level is never taken back;
-- a bar ≥ 100 % after a recount levels up at the next 03:15 UTC tick, exactly like a bar filled by traffic).
-- Not replayable from facts (reported as warnings in the dry run): decay drain (airport_dev_decay_enabled, default OFF)
-- and a past change of airport_dev_owner_daily_pct (the current value is used).
--
-- Rollback (manual): restore credits from airport_dev_recalc_backup for one recalc_id, set progress = from_progress of that
-- log row; re-run docs/sql/0160_cr69_airport_size_admin.sql to bring back the old T-tool behaviour (bar reset).

BEGIN;

DO $cr79$ BEGIN
  IF to_regclass('public.airport_dev_facts') IS NULL OR to_regclass('public.airport_dev_events') IS NULL
     OR to_regprocedure('public.airport_dev_cfg(text,numeric)') IS NULL THEN RAISE EXCEPTION '0171 needs 0155 (CR-65)'; END IF;
  IF to_regprocedure('public.admin_airport_size_set(text,integer,text)') IS NULL OR to_regclass('public.airport_size_log') IS NULL
     THEN RAISE EXCEPTION '0171 needs 0160 (CR-69 T-tool)'; END IF;
  -- admin_airport_size_set must still be the 0160 version (or this file's): anything else was changed outside the repo
  IF position('progress = 0' IN pg_get_functiondef('public.admin_airport_size_set(text,integer,text)'::regprocedure)) = 0
     AND position('/*CR79:recount*/' IN pg_get_functiondef('public.admin_airport_size_set(text,integer,text)'::regprocedure)) = 0
     THEN RAISE EXCEPTION '0171: admin_airport_size_set differs from 0160 — send its definition first'; END IF;
END $cr79$;

-- 1) Log + backup ------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.airport_dev_recalc_log (
  id              bigserial PRIMARY KEY,
  icao            text NOT NULL,
  mode            text NOT NULL CHECK (mode IN ('recount','restore')),
  level           smallint NOT NULL,
  from_progress   numeric NOT NULL,
  to_progress     numeric NOT NULL,
  target_pax      numeric NOT NULL,
  target_cargo_kg numeric NOT NULL,
  facts           integer NOT NULL,
  changed_facts   integer NOT NULL,
  source          text NOT NULL,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS airport_dev_recalc_log_icao ON public.airport_dev_recalc_log (icao, created_at DESC);

CREATE TABLE IF NOT EXISTS public.airport_dev_recalc_backup (
  recalc_id   bigint NOT NULL REFERENCES public.airport_dev_recalc_log(id) ON DELETE CASCADE,
  flight_id   uuid NOT NULL,
  icao        text NOT NULL,
  old_raw_pct numeric NOT NULL,
  old_credit  numeric NOT NULL,
  PRIMARY KEY (recalc_id, flight_id, icao)
);

ALTER TABLE public.airport_dev_recalc_log    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.airport_dev_recalc_backup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.airport_dev_recalc_log, public.airport_dev_recalc_backup FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.airport_dev_recalc_log, public.airport_dev_recalc_backup TO service_role;
REVOKE ALL ON SEQUENCE public.airport_dev_recalc_log_id_seq FROM PUBLIC, anon, authenticated;

-- 2) Read-only replay of the current level -----------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.airport_dev_recalc_rows(p_icao text, p_mode text DEFAULT 'recount')
RETURNS TABLE(flight_id uuid, owner_id uuid, completed_at timestamptz, frozen_then boolean,
              old_raw_pct numeric, old_credit numeric, new_raw_pct numeric, new_credit numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH st AS (
    SELECT s.icao, s.level, s.target_pax, s.target_cargo_kg,
           coalesce((SELECT max(e.created_at) FROM airport_dev_events e
                      WHERE e.icao = s.icao AND e.from_level = s.level AND e.kind IN ('LEVEL_UP','LEVEL_DOWN','ADMIN_SET')),
                    '-infinity'::timestamptz) AS stint_from
      FROM airport_dev_state s WHERE s.icao = upper(trim(p_icao))),
  f AS (
    SELECT x.flight_id, x.owner_id, x.completed_at, x.raw_pct, x.credit,
           date_trunc('day', x.completed_at AT TIME ZONE 'UTC') AS day_utc,
           coalesce((SELECT e.kind = 'FREEZE' FROM airport_dev_events e
                      WHERE e.icao = x.icao AND e.kind IN ('FREEZE','UNFREEZE') AND e.created_at <= x.completed_at
                      ORDER BY e.created_at DESC, e.id DESC LIMIT 1), false) AS frozen_then,
           CASE WHEN p_mode = 'restore' THEN x.raw_pct
                ELSE round(x.weight * (x.pax / st.target_pax + x.cargo_kg / st.target_cargo_kg), 6) END AS raw_new
      FROM airport_dev_facts x JOIN st ON st.icao = x.icao
     WHERE x.level = st.level AND NOT x.voided AND x.completed_at > st.stint_from),
  c AS (
    SELECT f.*, CASE WHEN f.frozen_then THEN 0 ELSE f.raw_new END AS countable,
           airport_dev_cfg('airport_dev_owner_daily_pct', 0.2) AS cap
      FROM f),
  w AS (   -- credit = min(raw, cap − used) in order  ⇔  running credit = min(cap, running raw)
    SELECT c.*, sum(c.countable) OVER (PARTITION BY c.owner_id, c.day_utc ORDER BY c.completed_at, c.flight_id) AS run_raw
      FROM c)
  SELECT w.flight_id, w.owner_id, w.completed_at, w.frozen_then, w.raw_pct, w.credit,
         CASE WHEN p_mode = 'restore' THEN w.raw_pct ELSE w.raw_new END,
         CASE WHEN p_mode = 'restore' THEN w.credit
              ELSE round(least(w.cap, w.run_raw) - least(w.cap, w.run_raw - w.countable), 6) END
    FROM w
$$;

-- 3) Core (server-only) ------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.airport_dev_recalc(p_icao text, p_mode text, p_apply boolean, p_source text, p_by uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE code text := upper(trim(p_icao)); st airport_dev_state%ROWTYPE; n int; ch int; newp numeric; log_id bigint;
  maxl int := airport_dev_cfg('airport_dev_max_level', 5)::int; warn text[] := '{}';
BEGIN
  IF p_mode NOT IN ('recount','restore') THEN RAISE EXCEPTION 'Mode must be recount or restore'; END IF;
  IF p_apply THEN SELECT * INTO st FROM airport_dev_state WHERE icao = code FOR UPDATE;
  ELSE SELECT * INTO st FROM airport_dev_state WHERE icao = code; END IF;
  IF NOT FOUND THEN RETURN jsonb_build_object('icao', code, 'skipped', 'no bar yet'); END IF;
  IF st.level >= maxl THEN RETURN jsonb_build_object('icao', code, 'level', st.level, 'skipped', 'max level'); END IF;

  SELECT count(*), count(*) FILTER (WHERE r.new_credit IS DISTINCT FROM r.old_credit OR r.new_raw_pct IS DISTINCT FROM r.old_raw_pct),
         coalesce(sum(r.new_credit), 0)
    INTO n, ch, newp FROM airport_dev_recalc_rows(code, p_mode) r;
  IF airport_dev_on('airport_dev_decay_enabled') THEN warn := warn || 'decay is ON: drained share is not replayed'; END IF;
  IF st.frozen THEN warn := warn || 'airport is frozen now'; END IF;

  IF p_apply AND (ch > 0 OR newp IS DISTINCT FROM st.progress) THEN
    INSERT INTO airport_dev_recalc_log (icao, mode, level, from_progress, to_progress, target_pax, target_cargo_kg, facts, changed_facts, source, created_by)
      VALUES (code, p_mode, st.level, st.progress, newp, st.target_pax, st.target_cargo_kg, n, ch, left(coalesce(p_source, 'manual'), 120), p_by)
      RETURNING id INTO log_id;
    IF ch > 0 THEN
      CREATE TEMP TABLE IF NOT EXISTS cr79_rows (flight_id uuid PRIMARY KEY, old_raw_pct numeric, old_credit numeric,
                                                 new_raw_pct numeric, new_credit numeric) ON COMMIT DROP;
      DELETE FROM cr79_rows WHERE true;
      INSERT INTO cr79_rows SELECT r.flight_id, r.old_raw_pct, r.old_credit, r.new_raw_pct, r.new_credit
        FROM airport_dev_recalc_rows(code, p_mode) r
       WHERE r.new_credit IS DISTINCT FROM r.old_credit OR r.new_raw_pct IS DISTINCT FROM r.old_raw_pct;
      INSERT INTO airport_dev_recalc_backup (recalc_id, flight_id, icao, old_raw_pct, old_credit)
        SELECT log_id, t.flight_id, code, t.old_raw_pct, t.old_credit FROM cr79_rows t;
      UPDATE airport_dev_facts x SET raw_pct = t.new_raw_pct, credit = t.new_credit
        FROM cr79_rows t WHERE x.flight_id = t.flight_id AND x.icao = code;
    END IF;
    UPDATE airport_dev_state SET progress = newp, updated_at = now() WHERE icao = code;
  END IF;

  RETURN jsonb_build_object('icao', code, 'mode', p_mode, 'level', st.level, 'applied', p_apply AND log_id IS NOT NULL,
    'from_pct', round(st.progress * 100, 1), 'to_pct', round(newp * 100, 1), 'facts', n, 'changed_facts', ch,
    'levels_up_at_tick', newp >= 1, 'recalc_id', log_id, 'warnings', to_jsonb(warn));
END $$;
REVOKE ALL ON FUNCTION public.airport_dev_recalc_rows(text,text), public.airport_dev_recalc(text,text,boolean,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.airport_dev_recalc_rows(text,text), public.airport_dev_recalc(text,text,boolean,text,uuid) TO service_role;

-- 4) Admin RPC (T-tool: Preview / Recount bar) --------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_airport_dev_recalc(p_icao text, p_apply boolean DEFAULT false, p_mode text DEFAULT 'recount')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM airports WHERE icao = upper(trim(p_icao))) THEN RAISE EXCEPTION 'Unknown airport %', upper(trim(p_icao)); END IF;
  RETURN airport_dev_recalc(p_icao, coalesce(p_mode, 'recount'), coalesce(p_apply, false), 'T-tool: recount bar', auth.uid());
END $$;
REVOKE ALL ON FUNCTION public.admin_airport_dev_recalc(text,boolean,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_airport_dev_recalc(text,boolean,text) TO authenticated;

-- 5) T-tool: recount instead of reset ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_airport_size_set(p_icao text, p_size int, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE code text := upper(trim(p_icao)); a airports%ROWTYPE; st airport_dev_state%ROWTYPE; t record; bar jsonb;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Admin only' USING ERRCODE = '42501'; END IF;
  IF length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'A reason is required'; END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 7 THEN RAISE EXCEPTION 'Size must be 1-7'; END IF;
  SELECT * INTO a FROM airports WHERE icao = code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown airport %', code; END IF;
  IF a.size = p_size AND a.size_locked THEN RETURN jsonb_build_object('icao', code, 'size', p_size, 'changed', false); END IF;

  UPDATE airports SET size = p_size, size_locked = true WHERE icao = code;
  INSERT INTO airport_size_log (icao, from_size, to_size, reason, created_by)
    VALUES (code, a.size, p_size, left(trim(p_reason), 300), auth.uid());

  -- CR-65 target of the current level comes from the new pools; the bar is RECOUNTED from its facts (CR-79), not reset
  SELECT * INTO st FROM airport_dev_state WHERE icao = code FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO t FROM airport_dev_targets(code, st.level);
    UPDATE airport_dev_state SET target_pax = t.pax, target_cargo_kg = t.cargo_kg, updated_at = now() WHERE icao = code;
    bar := airport_dev_recalc(code, 'recount', true, 'T-tool: T' || a.size || ' -> T' || p_size, auth.uid()); /*CR79:recount*/
  END IF;
  RETURN jsonb_build_object('icao', code, 'size', p_size, 'from', a.size, 'changed', true, 'bar', bar);
END $$;
REVOKE ALL ON FUNCTION public.admin_airport_size_set(text,int,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_airport_size_set(text,int,text) TO authenticated;

COMMIT;

-- Post-check (read only):
--   SELECT to_regprocedure('public.admin_airport_dev_recalc(text,boolean,text)') IS NOT NULL AS rpc,
--          position('/*CR79:recount*/' IN pg_get_functiondef('public.admin_airport_size_set(text,integer,text)'::regprocedure)) > 0 AS tool;
-- Next: docs/sql/0171b_cr79_airport_dev_backfill.sql (dry run first).
