export const RADAR_AIRPORT_COLUMNS = "icao,iata,name,city,country,airport_type,classification_source,development_level,elevation_ft,lat,lon,longest_runway_ft,runway_surface,size" as const;
export const RADAR_POOL_COLUMNS = "airport_icao,stock,updated_at,last_departure_at" as const;
export const OPERATION_FLIGHT_COLUMNS = "id,company_id,flight_number,aircraft_id,origin_icao,destination_icao,status,pilot_mode,passengers,created_at,completed_at,departed_at,distance_nm,estimated_minutes,execution_source,settlement,aircraft:fleet_aircraft(registration)" as const;
