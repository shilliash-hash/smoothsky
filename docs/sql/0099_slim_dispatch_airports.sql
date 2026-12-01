-- Egress-only projection: keep Dispatch limits, ownership, range, quotes and settlement unchanged.
-- Replayable: each patch is applied only when its original to_jsonb projection is still present.
DO $patch$
DECLARE src text;
    projection constant text := 'jsonb_build_object(''icao'',a.icao,''iata'',a.iata,''name'',a.name,''city'',a.city,''country'',a.country,''size'',a.size,''lat'',a.lat,''lon'',a.lon,''longest_runway_ft'',a.longest_runway_ft,''elevation_ft'',a.elevation_ft)';
BEGIN
    src := pg_get_functiondef('public.get_dispatch_nearby_airports(uuid,integer[])'::regprocedure);
    IF position('to_jsonb(a)' IN src) > 0 THEN
        EXECUTE replace(src, 'to_jsonb(a)', projection);
    ELSIF position('jsonb_build_object(''icao'',a.icao' IN src) = 0 THEN
        RAISE EXCEPTION 'Unexpected nearby airport projection';
    END IF;

    src := pg_get_functiondef('public.search_airports(text,text,integer[],integer,integer)'::regprocedure);
    IF position('to_jsonb(a)' IN src) > 0 THEN
        EXECUTE replace(src, 'to_jsonb(a)', projection);
    ELSIF position('jsonb_build_object(''icao'',a.icao' IN src) = 0 THEN
        RAISE EXCEPTION 'Unexpected search airport projection';
    END IF;

    -- Alternatives previously leaked the complete airport record plus its full quote JSON.
    IF to_regprocedure('public.get_destination_alternatives(uuid,text,numeric,integer[],integer,boolean)') IS NOT NULL THEN
        src := pg_get_functiondef('public.get_destination_alternatives(uuid,text,numeric,integer[],integer,boolean)'::regprocedure);
        IF position('to_jsonb(a)-''origin_nm''-''target_nm''-''q''' IN src) > 0 THEN
            EXECUTE replace(src, 'to_jsonb(a)-''origin_nm''-''target_nm''-''q''', projection);
        ELSIF position('jsonb_build_object(''icao'',a.icao' IN src) = 0 THEN
            RAISE EXCEPTION 'Unexpected alternative airport projection';
        END IF;
    END IF;
END $patch$;

COMMENT ON FUNCTION public.get_dispatch_nearby_airports(uuid,integer[]) IS 'Owner-scoped, range-bounded Dispatch candidates with a slim airport JSON projection; maximum 60 rows.';
COMMENT ON FUNCTION public.search_airports(text,text,integer[],integer,integer) IS 'Bounded airport search with a slim JSON projection; maximum 40 rows (callers may request fewer).';
