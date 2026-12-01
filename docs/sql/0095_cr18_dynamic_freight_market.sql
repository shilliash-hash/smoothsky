-- CR-18 dynamic freight supply & demand. MANUAL DEV/PROD MIGRATION; not applied by the app.
-- Requires 0084_cr18_stage2_freight_bonus.sql and the current shared quote/dispatch functions.
-- Replayable: CREATE OR REPLACE and ON CONFLICT DO NOTHING preserve administrator tuning.
-- No scheduled jobs, new tables, pool overfill, historical repricing or arrival-time rerating.
BEGIN;

INSERT INTO public.economy_config(key,value,description) VALUES
 ('freight_cycle_hours','12','CR-18: supply/demand cycle length in hours; each ICAO has an independent phase offset.'),
 ('freight_supply_min_pct','0.30','CR-18: minimum share of actual origin cargo stock available as specialist freight.'),
 ('freight_supply_max_pct','0.95','CR-18: maximum share of actual origin cargo stock available as specialist freight; never exceeds the pool.'),
 ('freight_high_demand_bonus','0.20','CR-18: maximum Industry Match cargo bonus, scaled by destination Demand %.'),
 ('freight_boom_rate_bonus','0.25','CR-18: maximum Production Boom cargo bonus, scaled by destination Demand %.'),
 ('freight_boom_duration_hours','48','CR-18: Production Boom duration after a matched specialist-freight delivery; refreshes, never stacks.'),
 ('freight_max_multiplier','1.50','CR-18: cap on the dynamic demand/boom multiplier, separate from the category base rate.'),
 ('freight_multiplier_air_mail','1.00','CR-18: Air Mail & Universal Parcels base cargo rate multiplier.'),
 ('freight_multiplier_perishable','1.25','CR-18: Fresh Seafood & Perishables base cargo rate multiplier.'),
 ('freight_multiplier_mining','1.35','CR-18: Offshore & Heavy Industry base cargo rate multiplier.'),
 ('freight_multiplier_electronics','1.40','CR-18: Precision Electronics base cargo rate multiplier.'),
 ('freight_multiplier_aerospace','1.30','CR-18: Aerospace & Auto Parts base cargo rate multiplier.'),
 ('freight_multiplier_pharma','1.50','CR-18: Pharma & Cold Chain base cargo rate multiplier.'),
 ('freight_multiplier_ecommerce','1.20','CR-18: E-Commerce & Express Luxury base cargo rate multiplier.')
ON CONFLICT (key) DO NOTHING;

DO $bounds$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.economy_config'::regclass AND conname='freight_dynamic_config_bounds') THEN
  ALTER TABLE public.economy_config ADD CONSTRAINT freight_dynamic_config_bounds CHECK (
   CASE WHEN key IN ('freight_cycle_hours','freight_supply_min_pct','freight_supply_max_pct',
     'freight_high_demand_bonus','freight_boom_rate_bonus','freight_boom_duration_hours','freight_max_multiplier',
     'freight_multiplier_air_mail','freight_multiplier_perishable','freight_multiplier_mining',
     'freight_multiplier_electronics','freight_multiplier_aerospace','freight_multiplier_pharma','freight_multiplier_ecommerce') THEN
    CASE WHEN jsonb_typeof(value)='number' THEN
     CASE
      WHEN key='freight_cycle_hours' THEN (value #>> '{}')::numeric BETWEEN 4 AND 48 AND mod((value #>> '{}')::numeric,1)=0
      WHEN key='freight_boom_duration_hours' THEN (value #>> '{}')::numeric BETWEEN 12 AND 168 AND mod((value #>> '{}')::numeric,1)=0
      WHEN key IN ('freight_supply_min_pct','freight_supply_max_pct') THEN (value #>> '{}')::numeric BETWEEN 0 AND 1
      WHEN key='freight_high_demand_bonus' THEN (value #>> '{}')::numeric BETWEEN 0 AND 0.40
      WHEN key='freight_boom_rate_bonus' THEN (value #>> '{}')::numeric BETWEEN 0 AND 0.50
      WHEN key='freight_max_multiplier' THEN (value #>> '{}')::numeric BETWEEN 1 AND 2
      WHEN key='freight_multiplier_air_mail' THEN (value #>> '{}')::numeric BETWEEN 0.8 AND 1.5
      WHEN key IN ('freight_multiplier_perishable','freight_multiplier_aerospace','freight_multiplier_ecommerce') THEN (value #>> '{}')::numeric BETWEEN 1 AND 2
      WHEN key IN ('freight_multiplier_mining','freight_multiplier_electronics') THEN (value #>> '{}')::numeric BETWEEN 1 AND 2.5
      WHEN key='freight_multiplier_pharma' THEN (value #>> '{}')::numeric BETWEEN 1 AND 3
      ELSE true END
    ELSE false END
   ELSE true END
  );
 END IF;
END $bounds$;

-- FNV-1a 32-bit over an arbitrary string; mirrored exactly in TypeScript.
CREATE OR REPLACE FUNCTION public.freight_market_hash(p_text text)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $function$
DECLARE h bigint := 2166136261; i integer;
BEGIN
 FOR i IN 1..length(p_text) LOOP
  h := h # ascii(substr(p_text,i,1));
  h := (h * 16777619) % 4294967296;
 END LOOP;
 RETURN h;
END $function$;
REVOKE ALL ON FUNCTION public.freight_market_hash(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.freight_market_hash(text) TO service_role;

-- One deterministic value in [0,1], plus its independent local cycle window.
CREATE OR REPLACE FUNCTION public.freight_cycle_signal(p_icao text,p_kind text,p_cycle_hours numeric,p_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public AS $function$
DECLARE cycle_seconds integer; epoch numeric; offset_seconds integer; phase numeric; window_index bigint; ratio numeric;
BEGIN
 cycle_seconds := greatest(4,least(48,round(coalesce(p_cycle_hours,12))))::integer*3600;
 epoch := extract(epoch FROM p_at);
 offset_seconds := public.freight_market_hash(upper(p_icao)||'|'||p_kind||'|phase') % cycle_seconds;
 phase := mod(epoch+offset_seconds,cycle_seconds);
 window_index := floor((epoch+offset_seconds)/cycle_seconds)::bigint;
 ratio := public.freight_market_hash(upper(p_icao)||'|'||p_kind||'|'||window_index::text)/4294967295.0;
 RETURN jsonb_build_object(
  'ratio',round(ratio,8),
  'cycle_start',p_at-make_interval(secs=>phase::double precision),
  'cycle_end',p_at-make_interval(secs=>phase::double precision)+make_interval(secs=>cycle_seconds),
  'seconds_remaining',cycle_seconds-phase,
  'phase_offset_seconds',offset_seconds
 );
END $function$;
REVOKE ALL ON FUNCTION public.freight_cycle_signal(text,text,numeric,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.freight_cycle_signal(text,text,numeric,timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.freight_demand_bonus(p_demand numeric,p_cap numeric,p_max numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path=public AS $function$
 SELECT round(least(greatest(0,coalesce(p_max,0)),greatest(0,least(1,coalesce(p_demand,0)))*greatest(0,coalesce(p_cap,0))),6)
$function$;
REVOKE ALL ON FUNCTION public.freight_demand_bonus(numeric,numeric,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.freight_demand_bonus(numeric,numeric,numeric) TO service_role;

-- Pure snapshot apart from the existing deterministic airport profile functions.
-- A full destination means surplus demand (100%); no cargo is added above its pool.
CREATE OR REPLACE FUNCTION public.freight_market_snapshot(
 p_origin text,p_destination text,p_origin_stock numeric,p_destination_stock numeric,p_destination_capacity numeric,
 p_boom_active boolean,p_rules jsonb,p_at timestamptz DEFAULT now()
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public AS $function$
DECLARE
 cycle_hours numeric := greatest(4,least(48,coalesce((p_rules->>'freight_cycle_hours')::numeric,12)));
 configured_min numeric := greatest(0,least(1,coalesce((p_rules->>'freight_supply_min_pct')::numeric,0.30)));
 configured_max numeric := greatest(0,least(1,coalesce((p_rules->>'freight_supply_max_pct')::numeric,0.95)));
 supply_min numeric := least(configured_min,configured_max);
 supply_max numeric := greatest(configured_min,configured_max);
 supply_signal jsonb; demand_signal jsonb; supply_pct numeric; demand_pct numeric;
 o jsonb; d jsonb; matched text[]; cat text; cat_key text; cat_multiplier numeric; air_mail_multiplier numeric;
 selected text; selected_multiplier numeric := 1; selected_match boolean := false; selected_bonus numeric := 0;
 match_cat boolean; cap numeric; bonus numeric; score numeric; best_score numeric := -1;
 max_bonus numeric := greatest(0,coalesce((p_rules->>'freight_max_multiplier')::numeric,1.50)-1);
 destination_full boolean;
BEGIN
 supply_signal := public.freight_cycle_signal(p_origin,'supply',cycle_hours,p_at);
 demand_signal := public.freight_cycle_signal(p_destination,'demand',cycle_hours,p_at);
 supply_pct := supply_min+(supply_max-supply_min)*(supply_signal->>'ratio')::numeric;
 destination_full := p_destination_capacity>0 AND p_destination_stock>=p_destination_capacity-0.000001;
 demand_pct := CASE WHEN destination_full THEN 1 ELSE (demand_signal->>'ratio')::numeric END;
 o := public.airport_industry_profile(p_origin);
 d := public.airport_industry_profile(p_destination);
 SELECT coalesce(array_agg(x),'{}'::text[]) INTO matched
 FROM jsonb_array_elements_text(o->'exports') x WHERE (d->'imports') ? x;

 -- Greedy category choice: the specialist load uses the highest paying origin export.
 FOR cat IN SELECT jsonb_array_elements_text(o->'exports') LOOP
  cat_key := CASE cat
   WHEN 'PERISHABLE' THEN 'freight_multiplier_perishable'
   WHEN 'MINING_OFFSHORE' THEN 'freight_multiplier_mining'
   WHEN 'ELECTRONICS' THEN 'freight_multiplier_electronics'
   WHEN 'AEROSPACE_AUTO' THEN 'freight_multiplier_aerospace'
   WHEN 'PHARMA_COLD' THEN 'freight_multiplier_pharma'
   ELSE 'freight_multiplier_ecommerce' END;
  cat_multiplier := coalesce((p_rules->>cat_key)::numeric,1);
  match_cat := (d->'imports') ? cat;
  cap := CASE WHEN p_boom_active THEN coalesce((p_rules->>'freight_boom_rate_bonus')::numeric,0.25)
              WHEN match_cat THEN coalesce((p_rules->>'freight_high_demand_bonus')::numeric,0.20)
              ELSE 0 END;
  bonus := public.freight_demand_bonus(demand_pct,cap,max_bonus);
  score := cat_multiplier*(1+bonus);
  IF score>best_score THEN
   best_score := score; selected := cat; selected_multiplier := cat_multiplier;
   selected_match := match_cat; selected_bonus := bonus;
  END IF;
 END LOOP;
 air_mail_multiplier := coalesce((p_rules->>'freight_multiplier_air_mail')::numeric,1);
 RETURN jsonb_build_object(
  'version',1,'pricing','FROZEN_AT_DISPATCH',
  'origin_icao',upper(p_origin),'destination_icao',upper(p_destination),
  'supply_pct',round(supply_pct,6),'demand_pct',round(demand_pct,6),
  'supply_min_pct',supply_min,'supply_max_pct',supply_max,'cycle_hours',cycle_hours,
  'supply_cycle_start',supply_signal->'cycle_start','supply_cycle_end',supply_signal->'cycle_end',
  'supply_seconds_remaining',supply_signal->'seconds_remaining',
  'demand_cycle_start',demand_signal->'cycle_start','demand_cycle_end',demand_signal->'cycle_end',
  'demand_seconds_remaining',demand_signal->'seconds_remaining',
  'origin_stock_kg',greatest(0,p_origin_stock),'destination_stock_kg',greatest(0,p_destination_stock),
  'destination_capacity_kg',greatest(0,p_destination_capacity),'destination_full',destination_full,
  'specialist_available_kg',CASE WHEN selected IS NULL THEN 0 ELSE floor(greatest(0,p_origin_stock)*supply_pct) END,
  'specialist_category',selected,'category_multiplier',selected_multiplier,
  'air_mail_multiplier',air_mail_multiplier,'match_categories',to_jsonb(matched),
  'selected_match',selected_match,'boom_active',p_boom_active,'demand_bonus_pct',round(selected_bonus,6)
 );
END $function$;
REVOKE ALL ON FUNCTION public.freight_market_snapshot(text,text,numeric,numeric,numeric,boolean,jsonb,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.freight_market_snapshot(text,text,numeric,numeric,numeric,boolean,jsonb,timestamptz) TO service_role;

-- Full replacement of the current shared quote: no text patching or production-format assumptions.
CREATE OR REPLACE FUNCTION public.flight_quote_cargo(p_aircraft uuid,p_destination text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $function$
DECLARE q jsonb; opt jsonb := nullif(current_setting('smoothsky.cargo',true),'')::jsonb; r operating_rules%ROWTYPE;
 f fleet_aircraft%ROWTYPE; t aircraft_types%ROWTYPE; m special_missions%ROWTYPE; all_cargo boolean; want numeric; cap numeric; kg numeric := 0;
 pax integer; fare numeric; cargo_rev numeric := 0; revenue numeric; landing numeric; handling numeric; hd numeric; mission uuid;
 origin_stock numeric; destination_stock numeric; destination_capacity numeric; boom_active boolean; market jsonb;
 specialist_kg numeric; air_mail_kg numeric; base_unit numeric; specialist_unit numeric; air_mail_unit numeric;
 category_multiplier numeric; bonus_pct numeric; freight_bonus numeric;
BEGIN
 q := flight_quote(p_aircraft,p_destination);
 q := q || jsonb_build_object('rules',coalesce(q->'rules','{}'::jsonb) || (SELECT jsonb_build_object('butter_landing_max_fpm',butter_landing_max_fpm,'smooth_landing_min_fpm',smooth_landing_min_fpm,'smooth_landing_max_fpm',smooth_landing_max_fpm,'butter_tip_rate',butter_tip_rate,'smooth_tip_rate',smooth_tip_rate) FROM public.operating_rules WHERE singleton));
 IF opt IS NULL THEN RETURN public.finalize_flight_weight(q || jsonb_build_object('cargo_kg',0,'cargo_revenue',0,'ticket_revenue',q->'revenue','all_cargo',false)); END IF;
 SELECT * INTO r FROM operating_rules WHERE singleton;
 SELECT * INTO f FROM fleet_aircraft WHERE id=p_aircraft;
 SELECT * INTO t FROM aircraft_types WHERE id=f.aircraft_type_id;
 mission := nullif(opt->>'mission','')::uuid;
 hd := ((coalesce((q->'fob_discounts'->>'handling_origin')::numeric,0)+coalesce((q->'fob_discounts'->>'handling_destination')::numeric,0))/2);
 IF mission IS NOT NULL THEN
  SELECT * INTO m FROM special_missions WHERE id=mission AND accepted_by=auth.uid();
  IF NOT FOUND OR m.status<>'ACCEPTED' THEN RAISE EXCEPTION 'Mission not accepted by you'; END IF;
  IF m.origin_icao<>f.location_icao OR m.destination_icao<>p_destination THEN RAISE EXCEPTION 'Aircraft must fly % → % for this mission',m.origin_icao,m.destination_icao; END IF;
  IF m.category='CHARTER' THEN
   IF t.pax<m.passengers THEN RAISE EXCEPTION 'Aircraft seats too few passengers for this charter (% needed)',m.passengers; END IF;
   IF t.cargo_kg<m.cargo_kg THEN RAISE EXCEPTION 'Aircraft hold is too small for charter baggage (% kg needed)',m.cargo_kg; END IF;
   IF m.passengers*(q->'weight_budget'->>'passenger_weight_kg')::numeric+m.cargo_kg>(q->'weight_budget'->>'available_payload_kg')::numeric THEN RAISE EXCEPTION 'Charter payload exceeds MTOW with trip fuel and reserve'; END IF;
   landing := (q->>'landing_fee')::numeric;
   handling := round(m.payout*economy_number('handling_rate')*2*(1-hd),2);
   RETURN public.finalize_flight_weight(q || jsonb_build_object('passengers',m.passengers,'cargo_kg',m.cargo_kg,'cargo_revenue',0,'ticket_revenue',m.payout,'revenue',m.payout,'all_cargo',false,
    'mission_id',m.id,'mission_category',m.category,'charter_exclusive',true,'landing_fee',landing,'handling_fee',handling,
    'net',m.payout-(q->>'fuel_cost')::numeric-landing-handling-(q->>'maintenance')::numeric));
  END IF;
  IF m.cargo_kg>(q->'weight_budget'->>'available_payload_kg')::numeric THEN RAISE EXCEPTION 'Mission payload exceeds MTOW with trip fuel and reserve'; END IF;
  IF t.cargo_kg*(1+r.all_cargo_capacity_bonus)<m.cargo_kg THEN RAISE EXCEPTION 'Aircraft cargo capacity is too small for this mission (% kg needed)',m.cargo_kg; END IF;
  landing := CASE WHEN m.category='MEDEVAC' THEN 0 ELSE round((q->>'landing_fee')::numeric*(1-r.cargo_airport_fee_discount),2) END;
  handling := CASE WHEN m.category='MEDEVAC' THEN 0 ELSE round(m.payout*economy_number('handling_rate')*2*(1-hd)*(1-r.cargo_airport_fee_discount),2) END;
  RETURN public.finalize_flight_weight(q || jsonb_build_object('passengers',0,'cargo_kg',m.cargo_kg,'cargo_revenue',m.payout,'ticket_revenue',0,'revenue',m.payout,'all_cargo',true,
   'mission_id',m.id,'mission_category',m.category,'landing_fee',landing,'handling_fee',handling,
   'net',m.payout-(q->>'fuel_cost')::numeric-landing-handling-(q->>'maintenance')::numeric));
 END IF;
 all_cargo := coalesce((opt->>'all_cargo')::boolean,false);
 want := greatest(0,coalesce((opt->>'cargo_kg')::numeric,0));
 cap := t.cargo_kg*CASE WHEN all_cargo THEN 1+r.all_cargo_capacity_bonus ELSE 1 END;
 origin_stock := public.cargo_stock(f.location_icao);
 kg := floor(least(want,least(cap,origin_stock)*coalesce((q->'saturation'->'cargo'->>'factor')::numeric,1),greatest(0,(q->'weight_budget'->>'available_payload_kg')::numeric-CASE WHEN all_cargo THEN 0 ELSE (q->>'passengers')::integer*(q->'weight_budget'->>'passenger_weight_kg')::numeric END)));
 destination_stock := public.cargo_stock(p_destination);
 destination_capacity := public.cargo_capacity(p_destination);
 boom_active := EXISTS (SELECT 1 FROM public.company_industry_booms WHERE company_id=f.company_id AND airport_icao=f.location_icao AND expires_at>now());
 market := public.freight_market_snapshot(f.location_icao,p_destination,origin_stock,destination_stock,destination_capacity,boom_active,q->'rules',now());
 fare := (q->>'distance_nm')::numeric*(q->'rules'->>'fare_per_nm')::numeric+(q->'short_hop_charter'->>'rate')::numeric;
 base_unit := r.cargo_pax_rate_ratio*fare/100;
 category_multiplier := coalesce((market->>'category_multiplier')::numeric,1);
 bonus_pct := coalesce((market->>'demand_bonus_pct')::numeric,0);
 specialist_unit := base_unit*category_multiplier*(1+bonus_pct);
 air_mail_unit := base_unit*coalesce((market->>'air_mail_multiplier')::numeric,1);
 specialist_kg := least(kg,coalesce((market->>'specialist_available_kg')::numeric,0));
 air_mail_kg := kg-specialist_kg;
 cargo_rev := round(specialist_kg*specialist_unit+air_mail_kg*air_mail_unit,2);
 freight_bonus := round(specialist_kg*base_unit*category_multiplier*bonus_pct,2);
 pax := CASE WHEN all_cargo THEN 0 ELSE (q->>'passengers')::integer END;
 revenue := CASE WHEN all_cargo THEN cargo_rev ELSE (q->>'revenue')::numeric+cargo_rev END;
 IF all_cargo THEN
  landing := round((q->>'landing_fee')::numeric*(1-r.cargo_airport_fee_discount),2);
  handling := round(revenue*economy_number('handling_rate')*2*(1-hd)*(1-r.cargo_airport_fee_discount),2);
 ELSE
  landing := (q->>'landing_fee')::numeric;
  handling := round(revenue*economy_number('handling_rate')*2*(1-hd),2);
 END IF;
 RETURN public.finalize_flight_weight(q || jsonb_build_object(
  'passengers',pax,'cargo_kg',kg,'cargo_capacity_kg',cap,'cargo_revenue',cargo_rev,
  'ticket_revenue',CASE WHEN all_cargo THEN 0 ELSE (q->>'revenue')::numeric END,'revenue',revenue,'all_cargo',all_cargo,
  'landing_fee',landing,'handling_fee',handling,'net',revenue-(q->>'fuel_cost')::numeric-landing-handling-(q->>'maintenance')::numeric,
  'freight_market',market,
  'freight_load',jsonb_build_object(
   'specialist_kg',specialist_kg,'air_mail_kg',air_mail_kg,'category',market->'specialist_category',
   'category_multiplier',category_multiplier,'demand_bonus_pct',bonus_pct,
   'specialist_unit_revenue',specialist_unit,'air_mail_unit_revenue',air_mail_unit,
   'specialist_revenue',round(specialist_kg*specialist_unit,2),'air_mail_revenue',round(air_mail_kg*air_mail_unit,2)
  ),
  'freight_match',specialist_kg>0 AND coalesce((market->>'selected_match')::boolean,false),
  'freight_match_categories',market->'match_categories','freight_boom_active',boom_active,
  'freight_bonus_pct',bonus_pct,'freight_bonus',freight_bonus
 ));
END $function$;

-- New quotes already contain their complete frozen price and load split. Never add a second bonus.
-- The legacy branch remains only for older/custom dispatch paths without freight_load.
CREATE OR REPLACE FUNCTION public.apply_freight_bonus() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $function$
DECLARE e jsonb := NEW.estimate; cargo numeric; o jsonb; d jsonb; match jsonb; boom boolean; pct numeric; bonus numeric;
BEGIN
 IF e ? 'freight_load' THEN RETURN NEW; END IF;
 cargo := coalesce((e->>'cargo_revenue')::numeric,0);
 IF cargo<=0 OR e ? 'mission_id' OR coalesce((e->>'ferry')::boolean,false) THEN RETURN NEW; END IF;
 o := airport_industry_profile(NEW.origin_icao); d := airport_industry_profile(NEW.destination_icao);
 SELECT coalesce(jsonb_agg(x),'[]'::jsonb) INTO match FROM jsonb_array_elements_text(o->'exports') x WHERE (d->'imports') ? x;
 boom := EXISTS (SELECT 1 FROM company_industry_booms WHERE company_id=NEW.company_id AND airport_icao=NEW.origin_icao AND expires_at>now());
 pct := CASE WHEN jsonb_array_length(match)>0 THEN economy_number('freight_high_demand_bonus') ELSE 0 END
      + CASE WHEN boom THEN economy_number('freight_boom_rate_bonus') ELSE 0 END;
 pct := least(pct,greatest(0,economy_number('freight_max_multiplier')-1));
 bonus := round(cargo*pct,2);
 NEW.estimate := e || jsonb_build_object('freight_match',jsonb_array_length(match)>0,'freight_match_categories',match,
  'freight_boom_active',boom,'freight_bonus_pct',pct,'freight_bonus',bonus,'cargo_revenue',cargo+bonus,
  'revenue',coalesce((e->>'revenue')::numeric,0)+bonus,'net',coalesce((e->>'net')::numeric,0)+bonus);
 RETURN NEW;
END $function$;

REVOKE ALL ON FUNCTION public.flight_quote_cargo(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.flight_quote_cargo(uuid,text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.apply_freight_bonus() FROM PUBLIC,anon,authenticated;
COMMIT;
