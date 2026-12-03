-- CR-33 Realistic Air Freight Matrix. Atomic and replayable; run manually on DEV and PROD.
-- Never overwrites existing airports.freight_code values or tuned weight rows.
BEGIN;

-- SmoothSky: Air Freight Matrix weights for the 6 existing branches + AIR_MAIL fallback
-- Companion to smoothsky_freight_matrix_skeleton.md (lean version).
--
-- Runtime lives in PostgreSQL RPCs, so the constants live in two tiny tables
-- (48 + ~110 rows). They are read INSIDE the RPC, so they cost no egress:
-- only the RPC result leaves the database.
--
-- freight_code (smallint on public.airports), written by the offline script:
--   bits 0-3  archetype: 0 GENERAL, 1 HUB, 2 REGIONAL, 3 REMOTE, 4 MINING, 5 FISHING, 6 AGRI, 7 TOURISM
--   bit  4    NEAR_MINE   (also set by override for offshore bases)
--   bit  5    COASTAL
--   bit  6    ISLAND
--   bit  7    ISOLATED
--
-- All numbers below are STARTING VALUES from general knowledge, not measured data.
-- Tune them with the validation set (skeleton doc, section 7).

alter table public.airports add column if not exists freight_code smallint not null default 0;

-- ---------------------------------------------------------------------------
-- 1. Archetype x branch weights (0 = never, 5 = very likely)
--    supply = chance the airport EXPORTS the branch
--    demand = how much it WANTS the branch (drives Industry Match)
-- ---------------------------------------------------------------------------
create table if not exists public.freight_branch_weights (
  archetype smallint not null,
  branch    text     not null,
  supply    real     not null,
  demand    real     not null,
  primary key (archetype, branch)
);

insert into public.freight_branch_weights (archetype, branch, supply, demand) values
-- GENERAL (0): a bit of everything, low volume
(0,'PERISHABLE',1,2),(0,'MINING_OFFSHORE',1,1),(0,'ELECTRONICS',1,2),
(0,'AEROSPACE_AUTO',1,2),(0,'PHARMA_COLD',1,2),(0,'ECOMMERCE_LUXURY',1,2),
-- HUB (1): manufactured and high-value goods out, food and flowers in
(1,'PERISHABLE',2,4),(1,'MINING_OFFSHORE',2,2),(1,'ELECTRONICS',4,3),
(1,'AEROSPACE_AUTO',4,3),(1,'PHARMA_COLD',4,2),(1,'ECOMMERCE_LUXURY',4,3),
-- REGIONAL (2): redistribution centre
(2,'PERISHABLE',2,3),(2,'MINING_OFFSHORE',1,2),(2,'ELECTRONICS',1,3),
(2,'AEROSPACE_AUTO',2,3),(2,'PHARMA_COLD',1,3),(2,'ECOMMERCE_LUXURY',2,3),
-- REMOTE (3): net importer; exports almost nothing (falls back to AIR_MAIL)
(3,'PERISHABLE',1,5),(3,'MINING_OFFSHORE',0,2),(3,'ELECTRONICS',0,1),
(3,'AEROSPACE_AUTO',0,4),(3,'PHARMA_COLD',0,5),(3,'ECOMMERCE_LUXURY',0,3),
-- MINING (4): ore and core samples out, heavy-equipment parts in
(4,'PERISHABLE',0,3),(4,'MINING_OFFSHORE',3,5),(4,'ELECTRONICS',0,1),
(4,'AEROSPACE_AUTO',0,4),(4,'PHARMA_COLD',0,2),(4,'ECOMMERCE_LUXURY',0,1),
-- FISHING (5): seafood out
(5,'PERISHABLE',5,2),(5,'MINING_OFFSHORE',0,2),(5,'ELECTRONICS',0,1),
(5,'AEROSPACE_AUTO',0,4),(5,'PHARMA_COLD',0,2),(5,'ECOMMERCE_LUXURY',0,2),
-- AGRI (6): fruit and flowers out
(6,'PERISHABLE',5,1),(6,'MINING_OFFSHORE',0,2),(6,'ELECTRONICS',0,1),
(6,'AEROSPACE_AUTO',1,3),(6,'PHARMA_COLD',0,2),(6,'ECOMMERCE_LUXURY',0,2),
-- TOURISM (7): food and luxury in, little out
(7,'PERISHABLE',1,5),(7,'MINING_OFFSHORE',0,0),(7,'ELECTRONICS',0,1),
(7,'AEROSPACE_AUTO',0,2),(7,'PHARMA_COLD',0,2),(7,'ECOMMERCE_LUXURY',0,4),
-- AIR_MAIL competes in the pick, so a REMOTE strip mostly sends mail instead of
-- always sending its only other branch. Demand 0: mail never triggers Industry Match.
(0,'AIR_MAIL',2,0),(1,'AIR_MAIL',1,0),(2,'AIR_MAIL',2,0),(3,'AIR_MAIL',4,0),
(4,'AIR_MAIL',2,0),(5,'AIR_MAIL',1,0),(6,'AIR_MAIL',1,0),(7,'AIR_MAIL',3,0)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. Country supply boosts (multiplier on supply; countries not listed = x1)
--    Summarised from general knowledge of each country's air-freight exports.
-- ---------------------------------------------------------------------------
create table if not exists public.freight_country_boost (
  country text not null,   -- ISO 3166-1 alpha-2, same as airports.country
  branch  text not null,
  boost   real not null,
  primary key (country, branch)
);

insert into public.freight_country_boost (country, branch, boost) values
-- Flowers, fruit, seafood
('NL','PERISHABLE',2.0),('NL','ELECTRONICS',1.3),('NL','PHARMA_COLD',1.3),
('KE','PERISHABLE',2.5),('ET','PERISHABLE',2.0),('UG','PERISHABLE',1.5),('TZ','PERISHABLE',1.3),
('CO','PERISHABLE',2.5),('EC','PERISHABLE',2.5),('PE','PERISHABLE',2.0),('CL','PERISHABLE',2.0),
('NO','PERISHABLE',2.5),('IS','PERISHABLE',2.0),('GL','PERISHABLE',2.0),('FO','PERISHABLE',2.0),
('NZ','PERISHABLE',2.0),('AU','PERISHABLE',1.5),('ZA','PERISHABLE',1.5),('MA','PERISHABLE',1.3),
('ES','PERISHABLE',1.3),('MX','PERISHABLE',1.5),('BR','PERISHABLE',1.3),('AR','PERISHABLE',1.3),
('CA','PERISHABLE',1.3),('TH','PERISHABLE',1.3),('ID','PERISHABLE',1.3),('DK','PERISHABLE',1.3),
-- Electronics
('TW','ELECTRONICS',2.5),('KR','ELECTRONICS',2.0),('CN','ELECTRONICS',2.0),('MY','ELECTRONICS',2.0),
('VN','ELECTRONICS',2.0),('SG','ELECTRONICS',1.8),('JP','ELECTRONICS',1.5),('PH','ELECTRONICS',1.5),
('TH','ELECTRONICS',1.5),('HK','ELECTRONICS',1.5),('IL','ELECTRONICS',1.5),('US','ELECTRONICS',1.3),
('CZ','ELECTRONICS',1.3),
-- Pharma
('IE','PHARMA_COLD',2.5),('CH','PHARMA_COLD',2.5),('BE','PHARMA_COLD',2.0),('IN','PHARMA_COLD',2.0),
('DK','PHARMA_COLD',1.5),('SG','PHARMA_COLD',1.5),('GB','PHARMA_COLD',1.5),('US','PHARMA_COLD',1.5),
('DE','PHARMA_COLD',1.3),('IT','PHARMA_COLD',1.3),('IL','PHARMA_COLD',1.3),
-- Aerospace and auto parts
('DE','AEROSPACE_AUTO',2.0),('FR','AEROSPACE_AUTO',1.8),('US','AEROSPACE_AUTO',1.8),
('JP','AEROSPACE_AUTO',1.5),('GB','AEROSPACE_AUTO',1.5),('CA','AEROSPACE_AUTO',1.5),
('MX','AEROSPACE_AUTO',1.5),('BR','AEROSPACE_AUTO',1.3),('HU','AEROSPACE_AUTO',1.3),
('TH','AEROSPACE_AUTO',1.3),
-- E-commerce and luxury
('CN','ECOMMERCE_LUXURY',2.0),('HK','ECOMMERCE_LUXURY',2.0),('AE','ECOMMERCE_LUXURY',1.8),
('IT','ECOMMERCE_LUXURY',2.0),('FR','ECOMMERCE_LUXURY',1.8),('CH','ECOMMERCE_LUXURY',1.5),
('GB','ECOMMERCE_LUXURY',1.3),('PL','ECOMMERCE_LUXURY',1.3),
-- Mining and offshore
('AU','MINING_OFFSHORE',1.8),('CL','MINING_OFFSHORE',1.5),('ZA','MINING_OFFSHORE',1.5),
('CA','MINING_OFFSHORE',1.3),('PE','MINING_OFFSHORE',1.3),('RU','MINING_OFFSHORE',1.5),
('KZ','MINING_OFFSHORE',1.5),('MN','MINING_OFFSHORE',1.5),('CD','MINING_OFFSHORE',1.5),
('ZM','MINING_OFFSHORE',1.5),('PG','MINING_OFFSHORE',1.5),('GH','MINING_OFFSHORE',1.3),
('ID','MINING_OFFSHORE',1.3),('NO','MINING_OFFSHORE',1.5),('NG','MINING_OFFSHORE',1.5),
('AO','MINING_OFFSHORE',1.5)
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 3. Flag multipliers (applied on top of archetype x country)
--    COASTAL   -> supply PERISHABLE x1.5 (seafood)
--    NEAR_MINE -> supply and demand MINING_OFFSHORE x1.5
--    ISLAND    -> demand PERISHABLE x1.5, demand ECOMMERCE_LUXURY x1.3
--    ISOLATED  -> demand of every branch x1.3 (volume only: supply_scale x0.7,
--                 handled in the freight kg formula, not in the pick)
-- ---------------------------------------------------------------------------

-- Seeded uniform number in [0,1) from any text seed
create or replace function public.freight_u(p_seed text)
returns double precision language sql immutable set search_path = public as $$
  select (('x' || lpad(substr(md5(p_seed), 1, 8), 16, '0'))::bit(64)::bigint) / 4294967296.0
$$;

-- What the origin exports this hour (AIR_MAIL is one of the weighted options;
-- the coalesce is only a safety net for an airport with no weights at all).
create or replace function public.freight_pick_branch(p_code smallint, p_country text, p_seed text)
returns text language sql stable set search_path = public as $$
  with o as (select (p_code & 15)::smallint as arch, (p_code >> 4) as flags),
  w as (
    select b.branch,
           b.supply
           * coalesce(c.boost, 1)
           * case when b.branch = 'PERISHABLE'      and (o.flags & 2) <> 0 then 1.5 else 1 end
           * case when b.branch = 'MINING_OFFSHORE' and (o.flags & 1) <> 0 then 1.5 else 1 end
             as wt
    from o
    join public.freight_branch_weights b on b.archetype = o.arch
    left join public.freight_country_boost c on c.country = p_country and c.branch = b.branch
    where b.supply > 0
  ),
  cum as (
    select branch, sum(wt) over (order by branch) as acc, sum(wt) over () as total from w
  )
  select coalesce(
    (select branch from cum
      where acc >= public.freight_u(p_seed || '|freight') * total
      order by acc limit 1),
    'AIR_MAIL')
$$;

-- How much the destination wants a branch (0 = not at all). Industry Match when >= 3.
create or replace function public.freight_demand(p_code smallint, p_branch text)
returns real language sql stable set search_path = public as $$
  with d as (select (p_code & 15)::smallint as arch, (p_code >> 4) as flags)
  select coalesce((
    select b.demand
           * case when p_branch = 'MINING_OFFSHORE'  and (d.flags & 1) <> 0 then 1.5 else 1 end
           * case when p_branch = 'PERISHABLE'       and (d.flags & 4) <> 0 then 1.5 else 1 end
           * case when p_branch = 'ECOMMERCE_LUXURY' and (d.flags & 4) <> 0 then 1.3 else 1 end
           * case when (d.flags & 8) <> 0 then 1.3 else 1 end
    from d join public.freight_branch_weights b on b.archetype = d.arch and b.branch = p_branch
  ), 0)::real
$$;


grant select on public.freight_branch_weights to anon, authenticated;
grant select on public.freight_country_boost to anon, authenticated;
grant all on public.freight_branch_weights to service_role;
grant all on public.freight_country_boost to service_role;
alter table public.freight_branch_weights enable row level security;
alter table public.freight_country_boost enable row level security;
drop policy if exists "Public read freight weights" on public.freight_branch_weights;
create policy "Public read freight weights" on public.freight_branch_weights for select to anon, authenticated using (true);
drop policy if exists "Public read freight country boost" on public.freight_country_boost;
create policy "Public read freight country boost" on public.freight_country_boost for select to anon, authenticated using (true);

-- Shared route pick: same destination|origin|UTC-hour seed for Route Board and the frozen dispatch quote.
create or replace function public.freight_route_pick(p_origin text, p_destination text, p_at timestamptz default now())
returns jsonb language plpgsql stable set search_path = public as $$
declare oc smallint; octry text; dc smallint; b text; dem real;
begin
  select freight_code, country into oc, octry from public.airports where icao = upper(p_origin);
  select freight_code into dc from public.airports where icao = upper(p_destination);
  if coalesce(oc,0) = 0 or coalesce(dc,0) = 0 then
    return jsonb_build_object('matrix', false);
  end if;
  b := public.freight_pick_branch(oc, octry, upper(p_destination) || '|' || upper(p_origin) || '|' || floor(extract(epoch from p_at) / 3600)::bigint::text);
  dem := case when b = 'AIR_MAIL' then 0 else public.freight_demand(dc, b) end;
  return jsonb_build_object('matrix', true, 'branch', b, 'demand', dem, 'industry_match', dem >= 3);
end $$;

CREATE OR REPLACE FUNCTION public.freight_market_snapshot(p_origin text, p_destination text, p_origin_stock numeric, p_destination_stock numeric, p_destination_capacity numeric, p_boom_active boolean, p_rules jsonb, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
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
 destination_full boolean; pick jsonb;
BEGIN
 supply_signal := public.freight_cycle_signal(p_origin,'supply',cycle_hours,p_at);
 demand_signal := public.freight_cycle_signal(p_destination,'demand',cycle_hours,p_at);
 supply_pct := supply_min+(supply_max-supply_min)*(supply_signal->>'ratio')::numeric;
 destination_full := p_destination_capacity>0 AND p_destination_stock>=p_destination_capacity-0.000001;
 -- Fullness is stock metadata only; specialist demand always follows the market.
 demand_pct := (demand_signal->>'ratio')::numeric;
 o := public.airport_industry_profile(p_origin);
 d := public.airport_industry_profile(p_destination);
 -- CR-33: classified endpoints use the weighted freight matrix; freight_code = 0 keeps the ICAO-prefix profile.
 pick := public.freight_route_pick(p_origin, p_destination, p_at);
 IF (pick->>'matrix')::boolean THEN
  o := jsonb_build_object('exports', CASE WHEN pick->>'branch'='AIR_MAIL' THEN '[]'::jsonb ELSE jsonb_build_array(pick->>'branch') END);
  d := jsonb_build_object('imports', CASE WHEN (pick->>'industry_match')::boolean THEN jsonb_build_array(pick->>'branch') ELSE '[]'::jsonb END);
 END IF;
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
  'selected_match',selected_match,'boom_active',p_boom_active,'demand_bonus_pct',round(selected_bonus,6),
  'freight_branch',pick->>'branch','freight_matrix',coalesce((pick->>'matrix')::boolean,false)
 );
END $function$;

CREATE OR REPLACE FUNCTION public.get_route_board(p_aircraft_id uuid)
 RETURNS TABLE(airport jsonb, distance_nm double precision, is_fbo boolean, estimated_revenue numeric, estimated_margin numeric, estimate_error text, hour_bucket bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE r record; q jsonb; pick jsonb; origin_icao text; hr bigint := floor(extract(epoch FROM now()) / 3600)::bigint;
BEGIN
  PERFORM set_config('smoothsky.loaded_discovery', '', true);
  PERFORM set_config('smoothsky.passengers', '', true);
  PERFORM set_config('smoothsky.target_fuel', '', true);
  PERFORM set_config('smoothsky.ferry', '', true);
  SELECT location_icao INTO origin_icao FROM fleet_aircraft WHERE id = p_aircraft_id;
  FOR r IN SELECT c.*, to_jsonb(a) - 'data_source' - 'classification_source' AS a FROM public.route_board_candidates(p_aircraft_id, hr) c JOIN airports a ON a.icao = c.icao LOOP
    q := public.dispatch_destination_estimate(p_aircraft_id, r.icao, 0, false);
    pick := public.freight_route_pick(origin_icao, r.icao, now());
    airport := r.a || coalesce(jsonb_strip_nulls(q -> 'fuel'), '{}'::jsonb)
      || CASE WHEN (pick->>'matrix')::boolean THEN jsonb_build_object('freight_branch', pick->>'branch', 'industry_match', (pick->>'industry_match')::boolean) ELSE '{}'::jsonb END;
    distance_nm := r.distance_nm; is_fbo := r.is_fbo;
    estimated_revenue := (q ->> 'estimated_revenue')::numeric; estimated_margin := (q ->> 'estimated_margin')::numeric;
    estimate_error := q ->> 'estimate_error'; hour_bucket := hr;
    RETURN NEXT;
  END LOOP;
END $function$;

COMMIT;
