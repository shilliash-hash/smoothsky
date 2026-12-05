CREATE OR REPLACE FUNCTION public.acars_flight_json(f flights)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
    'flight_id', f.id,
    'flight_number', f.flight_number,
    'registration', a.registration,
    'aircraft_type', a.aircraft_type_id,
    'origin_icao', f.origin_icao,
    'destination_icao', f.destination_icao,
    'status', f.status,
    'execution_source', f.execution_source,
    'passengers', f.passengers,
    'cargo_kg', coalesce(
      (f.estimate->>'cargo_kg')::numeric,
      (f.estimate->'weight_budget'->>'cargo_kg')::numeric,
      0
    ),
    'departed_at', f.departed_at,
    'cumulative_fuel_used_gal', coalesce(f.cumulative_fuel_used_gal, 0),
    'distance_nm', f.distance_nm,
    'planned_fuel_gal', f.estimate->'fuel_gal',
    'target_fuel_gal', coalesce(
      (f.estimate->>'target_fuel_gal')::numeric,
      (f.estimate->'weight_budget'->>'planned_fuel_gal')::numeric,
      (f.estimate->>'fuel_gal')::numeric
    )
  ) FROM public.fleet_aircraft a WHERE a.id = f.aircraft_id;
$function$;
