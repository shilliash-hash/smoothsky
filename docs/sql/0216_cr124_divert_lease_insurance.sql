-- 0216 · CR-124 · Continuation after a divert: the contract net includes the lessor hull insurance
-- Manual, replayable migration (Supabase SQL Editor, whole file). Requires 0064 (divert_leg_quote) and 0127 (CR-48).
--
-- Why: divert_leg_quote (0064) rebuilds 'net' from revenue and costs and is older than CR-48, so it leaves out 'lease_insurance'.
-- settle_flight still posts LEASE_INSURANCE from the frozen contract. Result on LEASED aircraft after a divert: company cash is right,
-- but settlement.net (Logbook, Debrief) and the ROSTER / FREELANCE pilot commission taken from it are too high.
-- Applies to continuation quotes made from now on. Settled flights, frozen quotes and the ledger are not touched.
BEGIN;

DO $patch$
DECLARE
  d text; n integer;
  anchor constant text := 'coalesce((contract->>''maintenance'')::numeric,0)-prior)';
  fixed  constant text := 'coalesce((contract->>''maintenance'')::numeric,0)-coalesce((contract->>''lease_insurance'')::numeric,0)/*CR124:insurance*/-prior)';
BEGIN
  IF to_regprocedure('public.divert_leg_quote(public.flights,text,numeric,boolean)') IS NULL
     OR to_regprocedure('public.cr48_ownership_terms(uuid,jsonb)') IS NULL THEN
    RAISE EXCEPTION '0216 needs 0064 and 0127 first';
  END IF;
  d := pg_get_functiondef('public.divert_leg_quote(public.flights,text,numeric,boolean)'::regprocedure);
  IF position('/*CR124:insurance*/' IN d) > 0 THEN RAISE NOTICE '0216: already applied'; RETURN; END IF;
  n := (length(d) - length(replace(d, anchor, ''))) / length(anchor);
  IF n <> 1 THEN RAISE EXCEPTION '0216: anchor found % times in divert_leg_quote (expected 1), nothing changed', n; END IF;
  EXECUTE replace(d, anchor, fixed);
END $patch$;

COMMIT;

-- Check (read-only), expect true:
SELECT position('/*CR124:insurance*/' IN pg_get_functiondef('public.divert_leg_quote(public.flights,text,numeric,boolean)'::regprocedure)) > 0 AS patched;
