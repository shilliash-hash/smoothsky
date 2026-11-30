-- CR-18 stage 2: Industry Match bonus + 48h Production Boom (manual execution on production).
-- Bonus is applied at dispatch (BEFORE INSERT on flights) and frozen in flights.estimate (Dispatch Quote Lock);
-- settle_flight consumes the estimate unchanged. Open Freight Rule: nothing is ever blocked.

INSERT INTO public.economy_config(key,value,description) VALUES
 ('freight_high_demand_bonus','0.20','CR-18: cargo rate bonus when an origin export matches a destination import (0.20 = +20%).'),
 ('freight_boom_rate_bonus','0.25','CR-18: cargo rate bonus on outbound freight from an airport with your active Production Boom.'),
 ('freight_boom_duration_hours','48','CR-18: Production Boom duration in hours after an Industry Match delivery (refreshes, never stacks).'),
 ('freight_max_multiplier','1.50','CR-18: hard cap on the combined cargo rate multiplier (1.50 = max +50%).')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.company_industry_booms (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  airport_icao text NOT NULL REFERENCES public.airports(icao),
  expires_at timestamptz NOT NULL,
  source_flight_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, airport_icao)
);
GRANT SELECT ON public.company_industry_booms TO authenticated;
GRANT ALL ON public.company_industry_booms TO service_role;
ALTER TABLE public.company_industry_booms ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Owner reads booms" ON public.company_industry_booms;
CREATE POLICY "Owner reads booms" ON public.company_industry_booms FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.companies c WHERE c.id = company_id AND c.user_id = (SELECT auth.uid())));

-- FNV-1a 32-bit, identical to src/lib/freight-matrix.ts freightSeed().
CREATE OR REPLACE FUNCTION public.freight_seed(p_icao text) RETURNS bigint LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE h bigint := 2166136261; s text := upper(p_icao) || '_freight_matrix'; i int;
BEGIN
  FOR i IN 1..length(s) LOOP
    h := h # ascii(substr(s, i, 1));
    h := (h * 16777619) % 4294967296;
  END LOOP;
  RETURN h;
END $$;

-- Port of industryProfile(); returns {"exports":[...],"imports":[...]}.
CREATE OR REPLACE FUNCTION public.airport_industry_profile(p_icao text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE a airports%ROWTYPE; seed bigint; alat numeric; cats text[] := ARRAY['PERISHABLE','MINING_OFFSHORE','ELECTRONICS','AEROSPACE_AUTO','PHARMA_COLD','ECOMMERCE_LUXURY'];
  w numeric[] := ARRAY[1,1,1,1,1,1]; ranked text[]; pool text[]; ec int; ic int; st int; imps text[];
BEGIN
  SELECT * INTO a FROM airports WHERE icao = upper(p_icao);
  IF NOT FOUND THEN RETURN jsonb_build_object('exports','[]'::jsonb,'imports','[]'::jsonb); END IF;
  seed := freight_seed(a.icao); alat := abs(a.lat);
  IF upper(coalesce(a.country,'')) = ANY (ARRAY['NO','IS','JP','NZ','PH','ID','FO','GL','FJ','CL','BS','CU','JM','MV','PG']) OR alat > 55 THEN w[1] := w[1]+3; w[2] := w[2]+2; END IF;
  IF coalesce(a.elevation_ft,0) > 3000 OR alat > 60 OR (alat > 18 AND alat < 32) THEN w[2] := w[2]+3; END IF;
  IF a.size >= 5 THEN w[3] := w[3]+3; w[5] := w[5]+2; w[6] := w[6]+3; ELSE w[3] := w[3]-0.5; w[6] := w[6]-0.3; END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['ED','EP','LK','LZ','LH','RJ','RK','ZS','ZG','K','C']) p WHERE a.icao LIKE p || '%') THEN w[4] := w[4]+2.5; END IF;
  SELECT array_agg(c ORDER BY sc DESC, c COLLATE "C") INTO ranked FROM (
    SELECT cats[i] c, w[i] + ((seed >> ((i-1)*3)) % 97) / 40.0 sc FROM generate_series(1,6) i) x;
  ec := CASE WHEN a.size >= 4 OR seed % 2 = 0 THEN 2 ELSE 1 END;
  SELECT array_agg(ranked[i] ORDER BY i DESC) INTO pool FROM generate_series(ec+1, 6) i;
  ic := CASE WHEN a.size >= 3 OR (seed >> 8) % 2 = 0 THEN 2 ELSE 1 END;
  st := ((seed >> 16) % 2)::int;
  imps := (pool[st+1:array_length(pool,1)] || pool[1:st])[1:ic];
  RETURN jsonb_build_object('exports', to_jsonb(ranked[1:ec]), 'imports', to_jsonb(imps));
END $$;

CREATE OR REPLACE FUNCTION public.apply_freight_bonus() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE e jsonb := NEW.estimate; cargo numeric; o jsonb; d jsonb; match jsonb; boom boolean; pct numeric; bonus numeric;
BEGIN
  cargo := coalesce((e->>'cargo_revenue')::numeric, 0);
  IF cargo <= 0 OR e ? 'mission_id' OR coalesce((e->>'ferry')::boolean,false) THEN RETURN NEW; END IF;
  o := airport_industry_profile(NEW.origin_icao); d := airport_industry_profile(NEW.destination_icao);
  SELECT coalesce(jsonb_agg(x), '[]'::jsonb) INTO match FROM jsonb_array_elements_text(o->'exports') x WHERE (d->'imports') ? x;
  boom := EXISTS (SELECT 1 FROM company_industry_booms WHERE company_id = NEW.company_id AND airport_icao = NEW.origin_icao AND expires_at > now());
  pct := CASE WHEN jsonb_array_length(match) > 0 THEN economy_number('freight_high_demand_bonus') ELSE 0 END
       + CASE WHEN boom THEN economy_number('freight_boom_rate_bonus') ELSE 0 END;
  pct := least(pct, greatest(0, economy_number('freight_max_multiplier') - 1));
  bonus := round(cargo * pct, 2);
  NEW.estimate := e || jsonb_build_object('freight_match', jsonb_array_length(match) > 0, 'freight_match_categories', match,
    'freight_boom_active', boom, 'freight_bonus_pct', pct, 'freight_bonus', bonus, 'cargo_revenue', cargo + bonus,
    'revenue', coalesce((e->>'revenue')::numeric,0) + bonus, 'net', coalesce((e->>'net')::numeric,0) + bonus);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS apply_freight_bonus ON public.flights;
CREATE TRIGGER apply_freight_bonus BEFORE INSERT ON public.flights FOR EACH ROW EXECUTE FUNCTION public.apply_freight_bonus();

-- Completed Industry Match delivery starts (or refreshes, never stacks) a Production Boom at the destination.
CREATE OR REPLACE FUNCTION public.start_production_boom() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NEW.status = 'COMPLETED' AND OLD.status IS DISTINCT FROM 'COMPLETED' AND coalesce((NEW.estimate->>'freight_match')::boolean,false) THEN
    INSERT INTO company_industry_booms(company_id, airport_icao, expires_at, source_flight_id)
    VALUES (NEW.company_id, NEW.destination_icao, now() + make_interval(hours => economy_number('freight_boom_duration_hours')::int), NEW.id)
    ON CONFLICT (company_id, airport_icao) DO UPDATE SET expires_at = EXCLUDED.expires_at, source_flight_id = EXCLUDED.source_flight_id, updated_at = now();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS start_production_boom ON public.flights;
CREATE TRIGGER start_production_boom AFTER UPDATE OF status ON public.flights FOR EACH ROW EXECUTE FUNCTION public.start_production_boom();

REVOKE EXECUTE ON FUNCTION public.apply_freight_bonus(), public.start_production_boom() FROM public, anon, authenticated;
