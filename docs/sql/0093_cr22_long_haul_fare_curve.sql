-- CR-22: Long-Haul Dynamic Fare Curve (manual migration, replayable).
-- Ticket fare per NM grows progressively beyond a threshold for tiers >= min tier:
--   effective_fare_per_nm = fare_per_nm * least(max_mult, 1 + greatest(0,(nm - threshold)/scale))
-- The effective fare is frozen into quote rules (rules.fare_per_nm), so cargo/loaded
-- quotes (which read q->'rules'->>'fare_per_nm') and settlement inherit it automatically.

INSERT INTO public.economy_config(key,value,description) VALUES
 ('fare_ramp_threshold_nm','350','CR-22: distance (NM) after which the passenger fare per NM starts to grow.'),
 ('fare_ramp_scale_nm','1400','CR-22: NM beyond the threshold needed to add +100% to the fare per NM.'),
 ('fare_ramp_max_multiplier','2','CR-22: upper cap for the long-haul fare multiplier.'),
 ('fare_ramp_min_tier','3','CR-22: lowest aircraft tier that receives the long-haul fare curve.')
ON CONFLICT (key) DO UPDATE SET description=excluded.description;

DO $migration$
DECLARE d text; anchor text := 'rules := rules || jsonb_build_object(''short_hop_charter''';
BEGIN
  d := pg_get_functiondef('public.flight_quote_without_fobs(uuid,text)'::regprocedure);
  IF position('long_haul_fare' IN d) > 0 THEN RAISE NOTICE 'CR-22 already installed'; RETURN; END IF;
  IF position(anchor IN d) = 0 THEN RAISE EXCEPTION 'CR22: short_hop_charter anchor missing'; END IF;
  IF position('economy_number(''fare_per_nm'')' IN d) = 0 THEN RAISE EXCEPTION 'CR22: fare_per_nm usage missing'; END IF;
  d := replace(d, anchor, $ins$rules := rules || jsonb_build_object('long_haul_fare',jsonb_build_object(
    'base_fare_per_nm',economy_number('fare_per_nm'),
    'multiplier',CASE WHEN t.tier>=coalesce((rules->>'fare_ramp_min_tier')::numeric,3) THEN round(least(coalesce((rules->>'fare_ramp_max_multiplier')::numeric,2),1+greatest(0,(nm-coalesce((rules->>'fare_ramp_threshold_nm')::numeric,350))/greatest(1,coalesce((rules->>'fare_ramp_scale_nm')::numeric,1400)))),4) ELSE 1 END));
  rules := rules || jsonb_build_object('fare_per_nm',round(economy_number('fare_per_nm')*(rules->'long_haul_fare'->>'multiplier')::numeric,6));
  $ins$ || anchor);
  d := replace(d, 'economy_number(''fare_per_nm'')*(rules->''long_haul_fare''', '§KEEP§');
  d := replace(d, '''base_fare_per_nm'',economy_number(''fare_per_nm'')', '§BASE§');
  d := replace(d, 'economy_number(''fare_per_nm'')', '(rules->>''fare_per_nm'')::numeric');
  d := replace(d, '§KEEP§', 'economy_number(''fare_per_nm'')*(rules->''long_haul_fare''');
  d := replace(d, '§BASE§', '''base_fare_per_nm'',economy_number(''fare_per_nm'')');
  EXECUTE d;
END $migration$;
