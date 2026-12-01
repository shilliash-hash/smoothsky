// @vitest-environment node
// Isolated PostgreSQL only: no shared/player database connections.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { freightCycleSignal } from "./freight-market";
import type { FreightLoad, FreightMarket } from "./freight-market";

const db = new PGlite();
const owner = "00000000-0000-4000-8000-000000000001";
const company = "00000000-0000-4000-8000-000000000002";
const aircraft = "00000000-0000-4000-8000-000000000003";
const migration = readFileSync("docs/sql/0095_cr18_dynamic_freight_market.sql", "utf8");
const correction = readFileSync("docs/sql/0096_cr18_specialist_demand_fix.sql", "utf8");
const matchFix = readFileSync("docs/sql/0097_cr18_match_required_specialist.sql", "utf8");
const sql = (file: string) => readFileSync(`drizzle/migrations/${file}`, "utf8");
const definition = (file: string, name: string) => {
  const match = sql(file).match(new RegExp(`CREATE OR REPLACE FUNCTION public.${name}\\([\\s\\S]*?END \\$\\$;`));
  if (!match?.[0]) throw new Error(`Missing ${name}`);
  return match[0];
};
type Quote = {
  distance_nm: number;
  cargo_kg: number;
  cargo_revenue: number;
  revenue: number;
  freight_market: FreightMarket;
  freight_load: FreightLoad;
  freight_match: boolean;
  freight_bonus_pct: number;
  short_hop_charter: { rate: number };
  rules: { fare_per_nm: number };
};
const quote = async (cargo = 1400, destination = "EFOU") => {
  const result = await db.query<{ q: Quote }>("SELECT flight_quote_full($1,$2,$3,false) q", [aircraft, destination, cargo]);
  const q = result.rows[0]?.q;
  if (!q) throw new Error("No freight quote");
  return q;
};
const rulesJson = "(SELECT jsonb_object_agg(key,value) FROM economy_config)";

beforeAll(async () => {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.user',true),'')::uuid $$;
    CREATE TABLE companies(id uuid,user_id uuid);
    CREATE TABLE fleet_aircraft(id uuid,company_id uuid,location_icao text,aircraft_type_id text,status text,returned_at timestamptz);
    CREATE TABLE aircraft_types(id text,tier int,pax int,cargo_kg numeric,range_nm int,minimum_runway_ft int,cruise_kts numeric,fuel_burn_gph numeric,fuel_type text,fuel_capacity_gal numeric);
    CREATE TABLE airports(icao text PRIMARY KEY,iata text,name text,city text,country text,size int,lat double precision,lon double precision,elevation_ft int,longest_runway_ft int,fuel_100ll_available boolean,fuel_jeta_available boolean);
    CREATE TABLE company_fobs(id uuid,company_id uuid,airport_icao text,has_fuel_contract boolean,has_handling_desk boolean,has_maintenance_bay boolean,closed_at timestamptz);
    CREATE TABLE economy_config(key text PRIMARY KEY,value jsonb,description text);
    CREATE TABLE operating_rules(singleton boolean,cargo_airport_fee_discount numeric,cargo_pax_rate_ratio numeric,all_cargo_capacity_bonus numeric,butter_landing_max_fpm numeric,smooth_landing_min_fpm numeric,smooth_landing_max_fpm numeric,butter_tip_rate numeric,smooth_tip_rate numeric);
    CREATE TABLE special_missions(id uuid,accepted_by uuid,status text,origin_icao text,destination_icao text,cargo_kg numeric,category text,payout numeric,passengers int);
    CREATE TABLE company_industry_booms(company_id uuid,airport_icao text,expires_at timestamptz,source_flight_id uuid,updated_at timestamptz DEFAULT now(),PRIMARY KEY(company_id,airport_icao));
    CREATE TABLE flights(company_id uuid,origin_icao text,destination_icao text,estimate jsonb);
    CREATE FUNCTION economy_number(text) RETURNS numeric LANGUAGE sql AS $$ SELECT (value #>> '{}')::numeric FROM economy_config WHERE key=$1 $$;
    CREATE FUNCTION passenger_stock(text) RETURNS numeric LANGUAGE sql AS $$ SELECT CASE WHEN $1='ESNU' THEN 100 ELSE 0 END::numeric $$;
    CREATE FUNCTION passenger_capacity(text) RETURNS numeric LANGUAGE sql AS $$ SELECT 100::numeric $$;
    CREATE FUNCTION cargo_stock(text) RETURNS numeric LANGUAGE plpgsql AS $$ BEGIN RETURN CASE WHEN $1='ESNU' THEN coalesce(nullif(current_setting('test.origin_stock',true),'')::numeric,3000) ELSE coalesce(nullif(current_setting('test.destination_stock',true),'')::numeric,1000) END; END $$;
    CREATE FUNCTION cargo_capacity(text) RETURNS numeric LANGUAGE sql AS $$ SELECT 4000::numeric $$;
    CREATE FUNCTION finalize_flight_weight(jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT $1 $$;
    CREATE FUNCTION settle_flight(uuid,jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$ DECLARE item record; delta numeric; BEGIN FOR item IN SELECT 0 change LOOP delta:=item.change; END LOOP; RETURN '{}'::jsonb; END $$;
    INSERT INTO companies VALUES('${company}','${owner}');
    INSERT INTO fleet_aircraft VALUES('${aircraft}','${company}','ESNU','T1','AVAILABLE',NULL);
    INSERT INTO aircraft_types VALUES('T1',1,3,2000,640,1000,120,8,'100LL',100);
    INSERT INTO airports VALUES
      ('ESNU',NULL,'Umea','Umea','SE',5,63.79,20.28,24,5000,true,true),
      ('EFOU',NULL,'Oulu','Oulu','FI',3,64.93,25.35,47,5000,true,true),
      ('ENVA',NULL,'Trondheim','Trondheim','NO',4,63.45,10.92,17,5000,true,true);
    INSERT INTO operating_rules VALUES(true,0.4,0.6,0.5,100,101,180,0.1,0.05);
    INSERT INTO economy_config VALUES('fare_per_nm','0.18'),('charter_by_tier','[65,50,35,20,0,0,0]'),('transit_cap','1.5'),('fuel_reserve_minutes','30'),('fuel_price_100ll','8.2'),('landing_base_fee','20'),('airport_fee_multipliers','[1,1,1,1,1,1,1]'),('handling_rate','0.05'),('maintenance_per_hour','10'),('fob_handling_discount','0.2');`);
  const base = definition("0003_flight_economy_functions.sql", "flight_quote")
    .replace("public.flight_quote(", "public.flight_quote_without_fobs(")
    .replace("IF nm>t.range_nm", "nm:=coalesce(nullif(current_setting('test.distance',true),'')::numeric,nm); IF nm>t.range_nm")
    .replace("'rules',rules);", "'rules',rules,'weight_budget',jsonb_build_object('available_payload_kg',5000,'passenger_weight_kg',80));");
  await db.exec(base);
  await db.exec(definition("0027_cargo_and_special_missions.sql", "flight_quote_cargo"));
  await db.exec(definition("0027_cargo_and_special_missions.sql", "flight_quote_full"));
  await db.exec(sql("0040_company_fbo_free_handling.sql"));
  await db.exec(sql("0045_short_hop_charter_reduction.sql"));
  await db.exec(sql("0049_short_hop_linear_ramp.sql").replace(/^INSERT[\s\S]*?WHERE key='short_hop_charter_multiplier';/, ""));
  await db.exec(readFileSync("docs/sql/0094_short_hop_thresholds_by_tier.sql", "utf8"));
  const stage2 = readFileSync("supabase/migrations/0084_cr18_stage2_freight_bonus.sql", "utf8");
  for (const name of ["freight_seed", "airport_industry_profile"]) {
    const match = stage2.match(new RegExp(`CREATE OR REPLACE FUNCTION public.${name}\\([\\s\\S]*?END \\$\\$;`));
    if (!match?.[0]) throw new Error(`Missing ${name}`);
    await db.exec(match[0]);
  }
  await db.exec(migration);
  await db.exec(correction);
  await db.exec(matchFix);
  await db.exec("CREATE TRIGGER apply_freight_bonus BEFORE INSERT ON flights FOR EACH ROW EXECUTE FUNCTION apply_freight_bonus()");
}, 30000);

beforeEach(async () => {
  await db.exec(`SELECT set_config('test.user','${owner}',false); SELECT set_config('test.distance','90',false);
    SELECT set_config('test.origin_stock','3000',false); SELECT set_config('test.destination_stock','4000',false);
    SELECT set_config('smoothsky.cargo','',false); TRUNCATE flights,company_industry_booms;
    UPDATE economy_config SET value=CASE key WHEN 'freight_supply_min_pct' THEN '0.35' WHEN 'freight_supply_max_pct' THEN '0.35' WHEN 'freight_high_demand_bonus' THEN '0.20' WHEN 'freight_boom_rate_bonus' THEN '0.25' ELSE value END
    WHERE key IN ('freight_supply_min_pct','freight_supply_max_pct','freight_high_demand_bonus','freight_boom_rate_bonus');`);
});
afterAll(() => db.close());

describe("CR-18 dynamic freight SQL", () => {
  it("scales 90% demand by the 20% cap to exactly 18%, and by 25% to 22.5%", async () => {
    const result = await db.query<{ normal: string; boom: string }>("SELECT freight_demand_bonus(0.9,0.2,0.5) normal,freight_demand_bonus(0.9,0.25,0.5) boom");
    expect(Number(result.rows[0]?.normal)).toBe(0.18);
    expect(Number(result.rows[0]?.boom)).toBe(0.225);
  });
  it("loads 1050 kg specialist from 35% of 3000 kg, then 350 kg Air Mail at the best dynamic rate", async () => {
    const q = await quote();
    expect(q.freight_market.destination_full).toBe(true);
    expect(q.freight_market.demand_pct).toBeLessThan(1);
    expect(q.freight_market.specialist_available_kg).toBe(1050);
    expect(q.freight_load.specialist_kg).toBe(1050);
    expect(q.freight_load.air_mail_kg).toBe(350);
    const bonus = q.freight_market.selected_match ? Number((q.freight_market.demand_pct * 0.2).toFixed(6)) : 0;
    expect(q.freight_bonus_pct).toBeCloseTo(bonus, 6);
    expect(q.freight_market.selected_match).toBe(true);
    const specialistRate = q.freight_market.category_multiplier * (1 + q.freight_market.demand_pct * 0.2);
    const baseUnit = (q.distance_nm * q.rules.fare_per_nm + q.short_hop_charter.rate) * 0.6 / 100;
    expect(q.freight_load.specialist_unit_revenue).toBeCloseTo(baseUnit * specialistRate, 5);
    expect(q.freight_load.air_mail_unit_revenue).toBeCloseTo(baseUnit, 8);
    expect(q.cargo_revenue).toBe(Number((1050 * q.freight_load.specialist_unit_revenue + 350 * baseUnit).toFixed(2)));
  });
  it("loads only Air Mail at the base rate with 0% bonus on an unmatched route", async () => {
    const q = await quote(1400, "ENVA");
    expect(q.freight_market.match_categories).toEqual([]);
    expect(q.freight_market.specialist_category).toBeNull();
    expect(q.freight_bonus_pct).toBe(0);
    expect(q.freight_load.specialist_kg).toBe(0);
    expect(q.freight_load.air_mail_kg).toBe(1400);
    const baseUnit = (q.distance_nm * q.rules.fare_per_nm + q.short_hop_charter.rate) * 0.6 / 100;
    expect(q.cargo_revenue).toBe(Number((1400 * baseUnit).toFixed(2)));
  });
  it("gives no boom bonus on an unmatched route even when the origin boom is active", async () => {
    await db.query("INSERT INTO company_industry_booms(company_id,airport_icao,expires_at) VALUES($1,'ESNU',now()+interval '48 hours')", [company]);
    const q = await quote(1400, "ENVA");
    expect(q.freight_market.boom_active).toBe(true);
    expect(q.freight_bonus_pct).toBe(0);
    expect(q.freight_load.specialist_kg).toBe(0);
  });
  it("uses the 25% boom cap instead of stacking the normal 20% bonus", async () => {
    await db.query("INSERT INTO company_industry_booms(company_id,airport_icao,expires_at) VALUES($1,'ESNU',now()+interval '48 hours')", [company]);
    const q = await quote();
    expect(q.freight_market.boom_active).toBe(true);
    const bonus = q.freight_bonus_pct;
    expect(bonus).toBeCloseTo(q.freight_market.demand_pct * 0.25, 6);
    expect(q.freight_market.match_categories).toContain(q.freight_market.specialist_category);
    const baseUnit = (q.distance_nm * q.rules.fare_per_nm + q.short_hop_charter.rate) * 0.6 / 100;
    expect(q.cargo_revenue).toBeCloseTo(1050 * baseUnit * q.freight_market.category_multiplier * (1 + bonus) + 350 * baseUnit, 1);
  });
  it("keeps full and partially stocked destinations on the same specialist demand cycle", async () => {
    const at = "2026-12-01T12:00:00Z";
    const result = await db.query<{ full: FreightMarket; partial: FreightMarket }>(`SELECT
      freight_market_snapshot('ESNU','EFOU',3000,4000,4000,true,${rulesJson},$1::timestamptz) full,
      freight_market_snapshot('ESNU','EFOU',3000,1000,4000,true,${rulesJson},$1::timestamptz) partial`, [at]);
    const row = result.rows[0];
    if (!row) throw new Error("Missing snapshots");
    expect(row.full.destination_full).toBe(true);
    expect(row.partial.destination_full).toBe(false);
    expect(row.full.demand_pct).toBeCloseTo(freightCycleSignal("EFOU", "demand", 12, new Date(at)).ratio, 6);
    expect(row.full.demand_pct).toBeLessThan(1);
    expect(row.full.demand_pct).toBe(row.partial.demand_pct);
    expect(row.full.demand_bonus_pct).toBe(row.partial.demand_bonus_pct);
  });
  it("changes specialist demand at the next cycle even when the destination stays full", async () => {
    const firstAt = new Date("2026-12-01T12:00:00Z");
    const nextAt = freightCycleSignal("EFOU", "demand", 12, firstAt).cycleEnd;
    const result = await db.query<{ first: FreightMarket; next: FreightMarket }>(`SELECT
      freight_market_snapshot('ESNU','EFOU',3000,4000,4000,true,${rulesJson},$1::timestamptz) first,
      freight_market_snapshot('ESNU','EFOU',3000,4000,4000,true,${rulesJson},$2::timestamptz) next`, [firstAt.toISOString(), nextAt.toISOString()]);
    const row = result.rows[0];
    if (!row) throw new Error("Missing cycle snapshots");
    expect(row.next.demand_pct).not.toBe(row.first.demand_pct);
    expect(row.next.demand_bonus_pct).not.toBe(row.first.demand_bonus_pct);
  });
  it("freezes the quoted split and revenue without applying the legacy trigger twice", async () => {
    const q = await quote();
    const inserted = await db.query<{ estimate: Quote }>("INSERT INTO flights(company_id,origin_icao,destination_icao,estimate) VALUES($1,'ESNU','EFOU',$2) RETURNING estimate", [company, JSON.stringify(q)]);
    expect(inserted.rows[0]?.estimate.cargo_revenue).toBe(q.cargo_revenue);
    expect(inserted.rows[0]?.estimate.freight_load).toEqual(q.freight_load);
  });
  it("matches TypeScript and SQL cycle hashes and independent phase offsets", async () => {
    const at = new Date("2026-12-01T12:00:00Z");
    const ts = freightCycleSignal("ESNU", "supply", 12, at);
    const result = await db.query<{ signal: { ratio: number; phase_offset_seconds: number } }>("SELECT freight_cycle_signal('ESNU','supply',12,$1::timestamptz) signal", [at.toISOString()]);
    expect(result.rows[0]?.signal.phase_offset_seconds).toBe(ts.phaseOffsetSeconds);
    expect(Number(result.rows[0]?.signal.ratio)).toBeCloseTo(ts.ratio, 8);
  });
  it("replays without overwriting tuned supply settings", async () => {
    await db.exec("UPDATE economy_config SET value='0.42' WHERE key='freight_supply_min_pct'");
    await db.exec(migration);
    await db.exec(correction);
    const result = await db.query<{ value: number }>("SELECT value FROM economy_config WHERE key='freight_supply_min_pct'");
    expect(Number(result.rows[0]?.value)).toBe(0.42);
  });
  it("replays the correction without overwriting tuned bonuses or frozen contracts", async () => {
    const q = await quote();
    await db.query("INSERT INTO flights(company_id,origin_icao,destination_icao,estimate) VALUES($1,'ESNU','EFOU',$2)", [company, JSON.stringify(q)]);
    await db.exec("UPDATE economy_config SET value='0.08' WHERE key='freight_boom_rate_bonus'; UPDATE economy_config SET value='0.05' WHERE key='freight_high_demand_bonus'");
    await db.exec(correction);
    await db.exec(correction);
    const settings = await db.query<{ key: string; value: number }>("SELECT key,value FROM economy_config WHERE key IN ('freight_boom_rate_bonus','freight_high_demand_bonus') ORDER BY key");
    expect(settings.rows).toEqual([{ key: "freight_boom_rate_bonus", value: 0.08 }, { key: "freight_high_demand_bonus", value: 0.05 }]);
    const frozen = await db.query<{ estimate: Quote }>("SELECT estimate FROM flights");
    expect(frozen.rows[0]?.estimate).toEqual(q);
  });
});
