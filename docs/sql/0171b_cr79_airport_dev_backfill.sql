-- 0171b · CR-79 · Rebuild the development bar of every airport whose T was changed (0160b, 0165, T-tool)
-- Manual, replayable (Supabase SQL Editor, whole file). Requires 0171.
-- Decision (Maciek, 2026-12-17): "Recount traffic at new T" — the current level's counted flights are measured again
-- against the current (new-T) bar target, with the owner daily cap replayed. Levels already reached are never lowered.
--
-- BEFORE: run the dry run (read only, writes nothing):
--   BEGIN READ ONLY;
--   SELECT r->>'icao' icao, (r->>'level')::int lvl, (r->>'from_pct')::numeric from_pct, (r->>'to_pct')::numeric to_pct,
--          (r->>'facts')::int facts, (r->>'changed_facts')::int changed, r->'warnings' warnings, r->>'skipped' skipped
--     FROM (SELECT public.airport_dev_recalc(s.icao, 'recount', false, 'dry run', NULL) r
--             FROM public.airport_dev_state s WHERE s.icao IN (SELECT DISTINCT icao FROM public.airport_size_log)) q
--    ORDER BY (r->>'to_pct')::numeric DESC NULLS LAST, 1;
--   ROLLBACK;
--
-- Second run: every row reports changed_facts = 0 and no new log row (nothing left to change).

-- One single statement (the Supabase SQL Editor may run each statement in its own session, so no temp table / BEGIN / COMMIT here;
-- one statement is atomic by itself). The rebuilt airports are listed below it in the post-check.
SELECT count(*) AS airports,
       count(*) FILTER (WHERE (r->>'applied')::boolean) AS rebuilt,
       count(*) FILTER (WHERE r ? 'skipped') AS skipped,
       coalesce(sum((r->>'changed_facts')::int), 0) AS changed_facts,
       count(*) FILTER (WHERE (r->>'levels_up_at_tick')::boolean) AS level_up_at_next_tick
  FROM (SELECT public.airport_dev_recalc(s.icao, 'recount', true, 'CR-79 backfill after T change (0160b / 0165 / T-tool)', NULL) AS r
          FROM public.airport_dev_state s
         WHERE s.icao IN (SELECT DISTINCT icao FROM public.airport_size_log)) q;

-- Post-check (read only):
--   SELECT icao, level, round(from_progress*100,1) from_pct, round(to_progress*100,1) to_pct, facts, changed_facts, created_at
--     FROM public.airport_dev_recalc_log WHERE source LIKE 'CR-79 backfill%' ORDER BY to_progress DESC;
