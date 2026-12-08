// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PGlite();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1), company = id(10), aircraft = id(20);
const candidates = async (hour = 500000) => {
  await db.query(`SELECT set_config('request.jwt.claims',$1,false)`, [JSON.stringify({ sub: owner })]);
  return (await db.query<{ icao: string; distance_nm: number; is_fbo: boolean }>(`SELECT * FROM route_board_candidates('${aircraft}', ${hour})`)).rows;
};

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT (current_setting('request.jwt.claims',true)::jsonb->>'sub')::uuid $$;
    CREATE TABLE airports(icao text PRIMARY KEY,lat double precision,lon double precision,size int,longest_runway_ft int,airport_type text,data_source text DEFAULT 'x',classification_source text DEFAULT 'x');
    CREATE TABLE companies(id uuid PRIMARY KEY,user_id uuid);
    CREATE TABLE aircraft_types(id text PRIMARY KEY,tier int,pax int,range_nm int,minimum_runway_ft int,unpaved_capable boolean);
    CREATE TABLE fleet_aircraft(id uuid PRIMARY KEY,company_id uuid,aircraft_type_id text,location_icao text,returned_at timestamptz);
    CREATE TABLE company_fobs(company_id uuid,airport_icao text,closed_at timestamptz);
    CREATE TABLE economy_config(key text PRIMARY KEY,value jsonb);
    INSERT INTO economy_config VALUES('short_hop_threshold_by_tier','[90,150,240,320,350,450,600]');
    CREATE FUNCTION aircraft_physical_range_nm(text) RETURNS double precision LANGUAGE sql AS $$ SELECT 1000::double precision $$;
    CREATE FUNCTION dispatch_usable_range_pct() RETURNS double precision LANGUAGE sql AS $$ SELECT 1::double precision $$;
    CREATE FUNCTION airport_distance_nm(a double precision,b double precision,c double precision,d double precision) RETURNS double precision LANGUAGE sql AS $$ SELECT 2*3440.065*asin(sqrt(least(1.0,power(sin(radians(c-a)/2),2)+cos(radians(a))*cos(radians(c))*power(sin(radians(d-b)/2),2)))) $$;
    CREATE FUNCTION dispatch_destination_estimate(uuid,text,int,boolean) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"estimated_revenue":100,"estimated_margin":50}'::jsonb $$;
    INSERT INTO companies VALUES('${company}','${owner}');
    INSERT INTO aircraft_types VALUES('T3X',3,6,900,2000,false);
    INSERT INTO airports(icao,lat,lon,size,longest_runway_ft) VALUES('ORIG',50,0,3,5000);
    INSERT INTO fleet_aircraft VALUES('${aircraft}','${company}','T3X','ORIG',NULL);
  `);
  // 40 good paved airports ~200–500 NM east along the parallel.
  for (let i = 0; i < 40; i++) await db.query(`INSERT INTO airports(icao,lat,lon,size,longest_runway_ft) VALUES($1,50,$2,$3,6000)`, [`G${String(i).padStart(3, "0")}`, 5 + i * 0.2, 1 + (i % 7)]);
  await db.exec(`
    INSERT INTO airports(icao,lat,lon,size,longest_runway_ft) VALUES('NEAR',50,1,3,6000),('SHORT',50,6,3,2100),('DIRT',50,6.5,3,6000),('FIXD',50,7,3,6000),('FBO1',50,8,3,6000);
    INSERT INTO company_fobs VALUES('${company}','FBO1',NULL);
  `);
  const migration = readFileSync("supabase/migrations/0102_dispatch_2_route_board.sql", "utf8").replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
  await db.exec(migration);
  await db.exec(`
    UPDATE airports SET longest_paved_ft=6000 WHERE icao LIKE 'G%' OR icao IN ('NEAR','FBO1');
    UPDATE airports SET longest_paved_ft=2100 WHERE icao='SHORT';
    UPDATE airports SET longest_paved_ft=NULL,longest_unpaved_ft=6000 WHERE icao IN ('DIRT','FIXD');
    INSERT INTO airport_runway_overrides(icao,longest_paved_ft) VALUES('FIXD',4000);
    INSERT INTO airports(icao,lat,lon,size,longest_runway_ft,has_water,airport_type) VALUES('WATR',50,5.5,3,8000,true,'seaplane_base');
  `);
  await db.exec(readFileSync("supabase/migrations/0108_cr36_cr37_route_board_filters_shared_seed.sql", "utf8").replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));
  await db.exec(`
    CREATE OR REPLACE FUNCTION freight_route_pick(p_origin text,p_destination text,p_at timestamptz DEFAULT now()) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"matrix":false}'::jsonb $$;
    CREATE OR REPLACE FUNCTION dispatch_destination_estimate(a uuid,d text,c int,f boolean) RETURNS jsonb LANGUAGE sql AS $$
      SELECT CASE WHEN d IN ('G000','G001','G002','G003','G004','G005','G006','G007','G008','G009') THEN '{"estimated_revenue":100,"estimated_margin":-1}'::jsonb
                  WHEN d IN ('G010','G011') THEN '{"estimated_revenue":null,"estimated_margin":null,"estimate_error":"Ferry only"}'::jsonb
                  ELSE '{"estimated_revenue":100,"estimated_margin":0}'::jsonb END $$;
  `);
}, 30_000);
afterAll(() => db.close());

describe("Dispatch 2.0 route board selection", () => {
  it("applies new T3 short-hop threshold of 180 NM", async () => {
    expect((await db.query<{ value: number[] }>(`SELECT value FROM economy_config`)).rows[0]?.value).toEqual([90, 90, 180, 320, 350, 450, 600]);
    expect((await candidates()).every(r => r.distance_nm >= 180)).toBe(true);
    expect((await candidates()).some(r => r.icao === "NEAR")).toBe(false);
  });
  it("returns at most 30 contracts", async () => expect((await candidates()).length).toBe(30));
  it("lists own FBO first", async () => expect((await candidates())[0]?.icao).toBe("FBO1"));
  it("blocks runways shorter than minimum × 1.1", async () => expect((await candidates()).some(r => r.icao === "SHORT")).toBe(false));
  it("blocks unpaved-only fields for non-bush aircraft", async () => {
    const all = await Promise.all([1, 2, 3, 4, 5].map(h => candidates(h)));
    expect(all.flat().some(r => r.icao === "DIRT")).toBe(false);
  });
  it("lets a manual paved override make a field eligible", async () => {
    const all = await Promise.all(Array.from({ length: 20 }, (_, h) => candidates(h)));
    expect(all.flat().some(r => r.icao === "FIXD")).toBe(true);
  });
  it("is frozen within an hour and rotates across hours", async () => {
    const a = (await candidates(7)).map(r => r.icao), b = (await candidates(7)).map(r => r.icao), c = (await candidates(8)).map(r => r.icao);
    expect(a).toEqual(b);
    expect(c).not.toEqual(a);
  });
});

describe("CR-36 route board contract filters", () => {
  it("never offers water-only seaplane bases to wheeled aircraft", async () => {
    const all = await Promise.all(Array.from({ length: 20 }, (_, h) => candidates(h)));
    expect(all.flat().some(r => r.icao === "WATR")).toBe(false);
  });
  it("drops loss-making and unpriced contracts, keeps break-even ones", async () => {
    const all = await Promise.all(Array.from({ length: 10 }, async (_, h) => {
      await db.query(`SELECT set_config('request.jwt.claims',$1,false)`, [JSON.stringify({ sub: owner })]);
      return (await db.query<{ estimated_margin: string; estimate_error: string | null; airport: { icao: string } }>(`SELECT * FROM get_route_board('${aircraft}')`)).rows;
    }));
    const rows = all.flat();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(r => Number(r.estimated_margin) >= 0 && r.estimate_error === null)).toBe(true);
    expect(rows.some(r => /^G00\d$|^G01[01]$/.test(r.airport.icao))).toBe(false);
  });
});
