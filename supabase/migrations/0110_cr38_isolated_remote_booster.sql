-- CR-38. Manual DEV/PROD deployment after 0108; never rewrites frozen flights.
-- Patch installed return expressions, preserving all mission, weight, saturation and vacation guards.
BEGIN;
INSERT INTO public.economy_config(key,value,description) VALUES
 ('remote_airport_revenue_bonus','0.10','Revenue incentive for ISOLATED destinations (bit 7)')
ON CONFLICT(key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.remote_airport_quote(q jsonb,p_destination text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $function$
DECLARE isolated boolean; pct numeric; ticket numeric; cargo numeric; revenue numeric;
 limits jsonb := q->'payload_limits'; load jsonb := q->'freight_load'; handling numeric; old_handling numeric;
BEGIN
 IF q ? 'remote_boost' OR q ? 'mission_id' OR coalesce((q->>'ferry')::boolean,false) THEN RETURN q; END IF;
 SELECT (coalesce(a.freight_code,0)::int & 128)=128 INTO isolated FROM airports a WHERE a.icao=upper(p_destination);
 pct := greatest(0,public.economy_number_or('remote_airport_revenue_bonus',0.10));
 IF NOT coalesce(isolated,false) OR pct=0 THEN RETURN q||jsonb_build_object('remote_boost',false); END IF;
 ticket := round(coalesce((q->>'ticket_revenue')::numeric,(q->>'revenue')::numeric,0)*(1+pct),2);
 cargo := round(coalesce((q->>'cargo_revenue')::numeric,0)*(1+pct),2);
 revenue := ticket+cargo;
 old_handling := coalesce((q->>'handling_fee')::numeric,0);
 handling := CASE WHEN limits ? 'handling_rate_effective'
   THEN round(revenue*(limits->>'handling_rate_effective')::numeric,2)
   WHEN coalesce((q->>'revenue')::numeric,0)>0 THEN round(old_handling*revenue/(q->>'revenue')::numeric,2)
   ELSE old_handling END;
 IF limits IS NOT NULL THEN
   limits := limits||jsonb_build_object('ticket_unit_revenue',(limits->>'ticket_unit_revenue')::numeric*(1+pct),
     'cargo_unit_revenue',(limits->>'cargo_unit_revenue')::numeric*(1+pct));
 END IF;
 IF load IS NOT NULL THEN
   load := load||jsonb_build_object('specialist_unit_revenue',(load->>'specialist_unit_revenue')::numeric*(1+pct),
    'air_mail_unit_revenue',(load->>'air_mail_unit_revenue')::numeric*(1+pct),
    'specialist_revenue',round((load->>'specialist_revenue')::numeric*(1+pct),2),
    'air_mail_revenue',round((load->>'air_mail_revenue')::numeric*(1+pct),2));
 END IF;
 RETURN q||jsonb_build_object('remote_boost',true,'remote_boost_pct',pct,
  'remote_bonus',revenue-coalesce((q->>'revenue')::numeric,0),
  'ticket_revenue',ticket,'cargo_revenue',cargo,'revenue',revenue,'handling_fee',handling,
  'net',coalesce((q->>'net')::numeric,0)+revenue-coalesce((q->>'revenue')::numeric,0)-handling+old_handling)
  ||CASE WHEN limits IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('payload_limits',limits) END
  ||CASE WHEN load IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('freight_load',load) END;
END $function$;
REVOKE ALL ON FUNCTION public.remote_airport_quote(jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.remote_airport_quote(jsonb,text) TO service_role;

DO $patch$ DECLARE src text; patched text; BEGIN
 src := pg_get_functiondef('public.flight_quote_cargo(uuid,text)'::regprocedure);
 IF position('remote_airport_quote' IN src)=0 THEN
   IF position('p_destination' IN src)=0 OR position('RETURNS jsonb' IN src)=0 THEN
     RAISE EXCEPTION 'Unexpected cargo quote signature'; END IF;
   patched := regexp_replace(src,'\mRETURN\s+([^;]+);','RETURN public.remote_airport_quote((\1),p_destination);','gi');
   IF patched=src THEN RAISE EXCEPTION 'No cargo quote return expressions found'; END IF;
   EXECUTE patched;
 END IF;
 -- Board payload already contains the airport freight flag; add frozen incentive metadata.
 src := pg_get_functiondef('public.get_route_board(uuid)'::regprocedure);
 IF position('remote_boost_pct' IN src)=0 THEN
   IF position('distance_nm := r.distance_nm;' IN src)=0 THEN RAISE EXCEPTION 'Unexpected board definition'; END IF;
   EXECUTE replace(src,'distance_nm := r.distance_nm;',
    'airport := airport || jsonb_build_object(''remote_boost'', (coalesce((r.a->>''freight_code'')::int,0)&128)=128 AND public.economy_number_or(''remote_airport_revenue_bonus'',0.10)>0, ''remote_boost_pct'', public.economy_number_or(''remote_airport_revenue_bonus'',0.10)); distance_nm := r.distance_nm;');
 END IF;
END $patch$;
COMMIT;
