-- CR-18 industry-match correction. MANUAL DEV/PROD execution AFTER 0096.
-- Specialist freight (and any match/boom bonus) exists only for categories the destination imports.
-- No match => 0 kg specialist, the whole hold is Air Mail at the base rate, 0% bonus.
-- Only replaces the revoked snapshot helper; no economy settings or frozen flights change.
BEGIN;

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
 -- Fullness is stock metadata only; specialist demand always follows the market.
 demand_pct := (demand_signal->>'ratio')::numeric;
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
  CONTINUE WHEN NOT match_cat;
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

COMMIT;
