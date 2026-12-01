-- Dispatch list fuel signals (tankering advantage / no fuel at destination).
-- Read-only, owner-scoped wrapper over the revoked flight_fuel_market helper; run manually on DEV and PROD.
BEGIN;
CREATE OR REPLACE FUNCTION public.get_dispatch_fuel_signals(p_aircraft uuid, p_destinations text[])
RETURNS TABLE(icao text, tankering_savings_per_gal numeric, destination_fuel_available boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE a record; fuel text; m jsonb; d text;
BEGIN
 SELECT f.id, f.company_id, f.location_icao, f.aircraft_type_id INTO a
   FROM fleet_aircraft f JOIN companies c ON c.id=f.company_id
  WHERE f.id=p_aircraft AND c.user_id=auth.uid() AND f.returned_at IS NULL;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT t.fuel_type INTO fuel FROM aircraft_types t WHERE t.id=a.aircraft_type_id;
 FOREACH d IN ARRAY coalesce(p_destinations[1:200], '{}'::text[]) LOOP
  CONTINUE WHEN d IS NULL OR d=a.location_icao;
  m:=flight_fuel_market(a.company_id,a.location_icao,d,fuel);
  icao:=d; tankering_savings_per_gal:=(m->>'tankering_savings_per_gal')::numeric;
  destination_fuel_available:=(m->>'destination_fuel_available')::boolean;
  RETURN NEXT;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.get_dispatch_fuel_signals(uuid,text[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_dispatch_fuel_signals(uuid,text[]) TO authenticated;
COMMIT;
