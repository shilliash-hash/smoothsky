-- 0215 · CR-122 · Slower reliability wear per flight hour, editable in economy_config
-- Manual, replayable migration (Supabase SQL Editor, whole file). Requires 0090. Replaying 0090 brings the old wear back: run 0215 again.
--
-- Why: with 0.2 / 0.8 / 1.8 / 3 points per FH an aircraft without a single hard landing drops below 50 % (Minor defect) after ~87 FH,
-- although the C-check is due at 600 FH and an A-check gives back only +10 points per 100 FH.
-- Now: 0.06 / 0.10 / 0.15 / 0.25. A-checks every 100 FH keep a normally flown aircraft out of defects until the C-check at 600 FH.
-- Landings: 300-600 fpm is graded NORMAL everywhere (HARD = above 600, landing grade in 0128), so it no longer costs 1 point.
-- Above 600 fpm (-5, Minor defect) and above 900 fpm (-15, AOG), the double wear with an overdue A-check, check prices, intervals and grounding stay the same.
-- Applies to flights completed from now on. Counters, ledger, settled flights and frozen quotes are not touched.
BEGIN;

INSERT INTO public.economy_config(key, value, description) VALUES
 ('maintenance_wear_optimal',  '0.06', 'CR-122: reliability points lost per flight hour at 90-100 %'),
 ('maintenance_wear_good',     '0.10', 'CR-122: reliability points lost per flight hour at 70-90 %'),
 ('maintenance_wear_worn',     '0.15', 'CR-122: reliability points lost per flight hour at 50-70 %'),
 ('maintenance_wear_critical', '0.25', 'CR-122: reliability points lost per flight hour below 50 %')
ON CONFLICT (key) DO NOTHING;

-- Same signature, called only by apply_flight_maintenance (0090). STABLE instead of IMMUTABLE because it reads economy_config.
CREATE OR REPLACE FUNCTION public.mx_wear_rate(p_rel numeric) RETURNS numeric
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT greatest(0, CASE WHEN p_rel >= 90 THEN mx_cfg('maintenance_wear_optimal', 0.06)
                          WHEN p_rel >= 70 THEN mx_cfg('maintenance_wear_good', 0.10)
                          WHEN p_rel >= 50 THEN mx_cfg('maintenance_wear_worn', 0.15)
                          ELSE mx_cfg('maintenance_wear_critical', 0.25) END) $$;

-- apply_flight_maintenance: drop the -1 for NORMAL landings; the rest of the installed function (0090 + 0091 patch) stays as it is.
DO $patch$
DECLARE d text; anchor text := 'ELSIF fpm>300 THEN pts:=1; END IF;';
BEGIN
  d := pg_get_functiondef('public.apply_flight_maintenance()'::regprocedure);
  IF position('/*CR122:normal*/' IN d) > 0 THEN RETURN; END IF;
  IF (length(d) - length(replace(d, anchor, ''))) / length(anchor) <> 1 THEN RAISE EXCEPTION 'CR122: landing anchor missing or not unique'; END IF;
  EXECUTE replace(d, anchor, 'END IF;/*CR122:normal*/');
END $patch$;

COMMIT;

-- Expected: 0.06 | 0.10 | 0.15 | 0.25 | true
SELECT public.mx_wear_rate(95) AS optimal, public.mx_wear_rate(80) AS good, public.mx_wear_rate(60) AS worn, public.mx_wear_rate(40) AS critical,
       position('/*CR122:normal*/' IN pg_get_functiondef('public.apply_flight_maintenance()'::regprocedure)) > 0 AS normal_landing_free;
