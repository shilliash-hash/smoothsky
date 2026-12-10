-- CR-42. Manual DEV/PROD after 0108. Existing runway data is never overwritten.
BEGIN;
INSERT INTO public.economy_config(key,value,description) VALUES
 ('route_board_small_aircraft_buckets','[12,12,6]','T1–T2 slots: paved T3+, paved T2, bush (sparse fallback)')
ON CONFLICT(key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.route_board_paved_ok(p_icao text,p_paved integer,p_min integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT coalesce(coalesce((SELECT longest_paved_ft FROM airport_runway_overrides WHERE icao=p_icao),p_paved)>=coalesce(p_min,0)*1.1,false)
$$;
REVOKE ALL ON FUNCTION public.route_board_paved_ok(text,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.route_board_paved_ok(text,integer,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.route_board_candidates(p_aircraft_id uuid,p_hour bigint DEFAULT NULL)
RETURNS TABLE(icao text,distance_nm double precision,is_fbo boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE f fleet_aircraft%ROWTYPE; t aircraft_types%ROWTYPE; o airports%ROWTYPE;
 hr bigint := coalesce(p_hour,floor(extract(epoch FROM now())/3600)::bigint);
 max_nm double precision; min_nm double precision; ideal integer; dlat double precision; dlon double precision;
 quotas jsonb;
BEGIN
 SELECT a.* INTO f FROM fleet_aircraft a JOIN companies c ON c.id=a.company_id
  WHERE a.id=p_aircraft_id AND c.user_id=(SELECT auth.uid()) AND a.returned_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Aircraft not found'; END IF;
 SELECT * INTO t FROM aircraft_types WHERE id=f.aircraft_type_id;
 SELECT * INTO o FROM airports WHERE airports.icao=f.location_icao;
 max_nm := least(t.range_nm::double precision,public.aircraft_physical_range_nm(t.id))*public.dispatch_usable_range_pct();
 min_nm := coalesce((SELECT (value->>(t.tier-1))::double precision FROM economy_config WHERE key='short_hop_threshold_by_tier'),90);
 ideal := public.route_board_ideal_size(t.pax);
 SELECT value INTO quotas FROM economy_config WHERE key='route_board_small_aircraft_buckets';
 quotas := coalesce(quotas,'[12,12,6]'::jsonb);
 dlat := max_nm/60.0; dlon := max_nm/greatest(60.0*cos(radians(o.lat)),1.0);
 RETURN QUERY
 WITH pool AS MATERIALIZED (
  SELECT a.icao,public.airport_distance_nm(o.lat,o.lon,a.lat,a.lon)::double precision nm,a.size,
   public.route_board_paved_ok(a.icao,a.longest_paved_ft,t.minimum_runway_ft) paved,
   EXISTS(SELECT 1 FROM company_fobs b WHERE b.company_id=f.company_id AND b.airport_icao=a.icao AND b.closed_at IS NULL) fbo
  FROM airports a WHERE a.icao<>o.icao AND a.lat BETWEEN o.lat-dlat AND o.lat+dlat
   AND (dlon>=180 OR a.lon BETWEEN o.lon-dlon AND o.lon+dlon OR a.lon NOT BETWEEN -180+dlon AND 180-dlon)
   AND public.route_board_runway_ok(a.icao,a.longest_paved_ft,a.longest_unpaved_ft,a.longest_runway_ft,t.minimum_runway_ft,t.unpaved_capable)
 ), eligible AS MATERIALIZED (
  SELECT p.*, (('x'||substr(md5(p.icao||f.id::text||o.icao||hr::text),1,8))::bit(32)::bigint+1)/4294967297.0 u,
   CASE WHEN p.paved AND p.size>=3 THEN 0 WHEN p.paved AND p.size=2 THEN 1 ELSE 2 END bucket
  FROM pool p WHERE p.nm BETWEEN min_nm AND max_nm
   AND (t.tier>2 OR (p.paved AND p.size>=2) OR t.unpaved_capable)
 ), picked_fbos AS MATERIALIZED (
  SELECT e.* FROM eligible e WHERE e.fbo ORDER BY e.u,e.icao LIMIT 3
 ), ranked AS (
  SELECT e.*,row_number() OVER(PARTITION BY e.bucket ORDER BY -ln(e.u)*(1+abs(e.size-ideal)),e.icao) rk
  FROM eligible e WHERE e.icao NOT IN(SELECT pf.icao FROM picked_fbos pf)
 ), stratified AS MATERIALIZED (
  SELECT e.* FROM ranked e WHERE t.tier<=2 AND e.rk<=greatest(0,
   coalesce((quotas->>e.bucket)::int,0)-(SELECT count(*) FROM picked_fbos pf WHERE pf.bucket=e.bucket))
 ), chosen AS MATERIALIZED (
  SELECT e.* FROM stratified e ORDER BY e.bucket,e.rk LIMIT greatest(0,30-(SELECT count(*) FROM picked_fbos))
 ), fallback AS (
  SELECT e.* FROM eligible e WHERE e.icao NOT IN(SELECT pf.icao FROM picked_fbos pf)
   AND e.icao NOT IN(SELECT s.icao FROM chosen s)
  ORDER BY -ln(e.u)*(1+abs(e.size-ideal)),e.icao
  LIMIT greatest(0,30-(SELECT count(*) FROM picked_fbos)-(SELECT count(*) FROM chosen))
 )
 SELECT pf.icao,pf.nm,true FROM picked_fbos pf
 UNION ALL SELECT s.icao,s.nm,false FROM chosen s
 UNION ALL SELECT e.icao,e.nm,false FROM fallback e;
END $$;
REVOKE ALL ON FUNCTION public.route_board_candidates(uuid,bigint) FROM PUBLIC,anon,authenticated;

DO $patch$ DECLARE src text; BEGIN
 src := pg_get_functiondef('public.get_route_board(uuid)'::regprocedure);
 IF position('runway_paved' IN src)=0 THEN
   IF position('distance_nm := r.distance_nm;' IN src)=0 THEN RAISE EXCEPTION 'Unexpected board definition'; END IF;
   EXECUTE replace(src,'distance_nm := r.distance_nm;',
    'airport := airport || jsonb_build_object(''runway_paved'',public.route_board_paved_ok(r.icao,(r.a->>''longest_paved_ft'')::int,(SELECT minimum_runway_ft FROM aircraft_types WHERE id=(SELECT aircraft_type_id FROM fleet_aircraft WHERE id=p_aircraft_id)))); distance_nm := r.distance_nm;');
 END IF;
END $patch$;
COMMIT;
