-- CR-36 + CR-37: Route Board contract filters and shared hourly airport freight seed.
-- Manual, atomic, replayable. Run on DEV and PROD after 0106 (and 0105 when installed).
-- No schema or data changes: only function replacements.
BEGIN;

-- CR-36: water-only / seaplane bases never qualify for wheeled aircraft.
CREATE OR REPLACE FUNCTION public.route_board_runway_ok(p_icao text, p_paved integer, p_unpaved integer, p_longest integer, p_min_ft integer, p_unpaved_capable boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH r AS (
    SELECT coalesce(o.longest_paved_ft, p_paved) paved, coalesce(o.longest_unpaved_ft, p_unpaved) unpaved,
           coalesce(o.has_water, a.has_water, false) OR coalesce(a.airport_type = 'seaplane_base', false) water
    FROM (SELECT 1) x
    LEFT JOIN public.airport_runway_overrides o ON o.icao = p_icao
    LEFT JOIN public.airports a ON a.icao = p_icao
  )
  SELECT CASE
    WHEN r.paved IS NULL AND r.unpaved IS NULL THEN NOT r.water AND coalesce(p_longest >= p_min_ft * 1.1, false)
    ELSE coalesce(r.paved >= p_min_ft * 1.1, false)
      OR (p_unpaved_capable AND coalesce(r.unpaved >= p_min_ft * 1.1, false))
  END FROM r
$function$;

-- CR-37: origin export depends only on origin ICAO + UTC hour (same for every aircraft, destination and the Radar).
CREATE OR REPLACE FUNCTION public.freight_route_pick(p_origin text, p_destination text, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  oc smallint;
  octry text;
  dc smallint;
  b text;
  sup real;
  dem real;
begin
  select freight_code, country into oc, octry from public.airports where icao = upper(p_origin);
  select freight_code into dc from public.airports where icao = upper(p_destination);
  if coalesce(oc, 0) = 0 or coalesce(dc, 0) = 0 then
    return jsonb_build_object('matrix', false);
  end if;

  b := public.freight_pick_branch(
    oc,
    octry,
    upper(p_origin) || '|' || floor(extract(epoch from p_at) / 3600)::bigint::text
  );

  if b = 'AIR_MAIL' then
    sup := 0;
    dem := 0;
  else
    select coalesce(
      b_w.supply
      * coalesce(c_b.boost, 1)
      * case when b = 'PERISHABLE'      and ((oc >> 4) & 2) <> 0 then 1.5 else 1 end
      * case when b = 'MINING_OFFSHORE' and ((oc >> 4) & 1) <> 0 then 1.5 else 1 end,
      0
    )
    into sup
    from public.freight_branch_weights b_w
    left join public.freight_country_boost c_b on c_b.country = octry and c_b.branch = b_w.branch
    where b_w.archetype = (oc & 15)::smallint and b_w.branch = b;

    dem := public.freight_demand(dc, b);
  end if;

  return jsonb_build_object(
    'matrix', true,
    'branch', b,
    'supply', coalesce(sup, 0),
    'demand', dem,
    'industry_match', (b <> 'AIR_MAIL' and coalesce(sup, 0) >= 3 and dem >= 3)
  );
end $function$;

-- CR-36: hide loss-making and unpriceable contracts; keeps the CR-30 vacation gate when installed.
CREATE OR REPLACE FUNCTION public.get_route_board(p_aircraft_id uuid)
 RETURNS TABLE(airport jsonb, distance_nm double precision, is_fbo boolean, estimated_revenue numeric, estimated_margin numeric, estimate_error text, hour_bucket bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE r record; q jsonb; pick jsonb; origin_icao text; hr bigint := floor(extract(epoch FROM now()) / 3600)::bigint;
BEGIN
  IF to_regprocedure('public.assert_aircraft_company_open(uuid)') IS NOT NULL THEN
    EXECUTE 'SELECT public.assert_aircraft_company_open($1)' USING p_aircraft_id;
  END IF;
  PERFORM set_config('smoothsky.loaded_discovery', '', true);
  PERFORM set_config('smoothsky.passengers', '', true);
  PERFORM set_config('smoothsky.target_fuel', '', true);
  PERFORM set_config('smoothsky.ferry', '', true);
  SELECT location_icao INTO origin_icao FROM fleet_aircraft WHERE id = p_aircraft_id;
  FOR r IN SELECT c.*, to_jsonb(a) - 'data_source' - 'classification_source' AS a FROM public.route_board_candidates(p_aircraft_id, hr) c JOIN airports a ON a.icao = c.icao LOOP
    q := public.dispatch_destination_estimate(p_aircraft_id, r.icao, 0, false);
    CONTINUE WHEN q ->> 'estimate_error' IS NOT NULL
      OR (q ->> 'estimated_margin') IS NULL
      OR (q ->> 'estimated_margin')::numeric < 0;
    pick := public.freight_route_pick(origin_icao, r.icao, now());
    airport := r.a || coalesce(jsonb_strip_nulls(q -> 'fuel'), '{}'::jsonb)
      || CASE WHEN (pick->>'matrix')::boolean THEN jsonb_build_object('freight_branch', pick->>'branch', 'industry_match', (pick->>'industry_match')::boolean) ELSE '{}'::jsonb END;
    distance_nm := r.distance_nm; is_fbo := r.is_fbo;
    estimated_revenue := (q ->> 'estimated_revenue')::numeric; estimated_margin := (q ->> 'estimated_margin')::numeric;
    estimate_error := NULL; hour_bucket := hr;
    RETURN NEXT;
  END LOOP;
END $function$;

COMMIT;
