-- Per-tier short-hop charter thresholds (manual migration, replayable).
-- The selected threshold is frozen into every new quote as short_hop_charter.threshold_nm.
-- Existing quotes and settlement snapshots are unchanged.

INSERT INTO public.economy_config(key,value,description) VALUES
 ('short_hop_threshold_by_tier','[90,150,240,320,350,450,600]','Short-hop charter ramp threshold by aircraft tier T1-T7 (NM). Below the tier threshold, the charter surcharge ramps linearly to 100%; distance fares are unchanged.')
ON CONFLICT (key) DO UPDATE SET description=excluded.description;

UPDATE public.economy_config
SET description='DEPRECATED fallback: used only when short_hop_threshold_by_tier has no value for the aircraft tier.'
WHERE key='short_hop_threshold_nm';

DO $migration$
DECLARE
  definition text;
  old text := $old$'short_hop_threshold_nm',coalesce((rules->>'short_hop_threshold_nm')::numeric,80)$old$;
  replacement text := $new$'short_hop_threshold_nm',greatest(1,coalesce((rules->'short_hop_threshold_by_tier'->>(t.tier-1))::numeric,(rules->>'short_hop_threshold_nm')::numeric,80))$new$;
BEGIN
  definition := pg_get_functiondef('public.flight_quote_without_fobs(uuid,text)'::regprocedure);

  IF position('short_hop_threshold_by_tier' IN definition) > 0 THEN
    RAISE NOTICE 'Per-tier short-hop thresholds already installed';
    RETURN;
  END IF;

  IF position(old IN definition) = 0 THEN
    RAISE EXCEPTION 'CR short-hop tiers: expected threshold definition was not found; no function was changed';
  END IF;

  definition := replace(definition,old,replacement);
  EXECUTE definition;
END $migration$;
