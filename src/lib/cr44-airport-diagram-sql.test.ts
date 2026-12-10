// @vitest-environment node
// CR-44 — docs/sql/0130_cr44_airport_diagram.sql on a minimal PGlite schema (anchor eligibility, traffic aggregate, grants, replay).
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const U = id(1), CA = id(11), CB = id(12), CC = id(13), CP = id(14), CD = id(15), CE = id(16), CF = id(17);
const migration = readFileSync("docs/sql/0130_cr44_airport_diagram.sql", "utf8");
let db: PGlite;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const one = async (q: string): Promise<any> => (await db.query(q)).rows[0];
const as = (u: string | null) => db.query("SELECT set_config('test.user',$1,false)", [u ?? ""]);
let n = 0;
const flight = (company: string, ac: string, from: string, to: string, status = "COMPLETED", daysAgo = 1) =>
  `INSERT INTO flights(id,company_id,aircraft_id,status,origin_icao,destination_icao,completed_at) VALUES ('${id(1000 + n++)}','${company}','${ac}','${status}','${from}','${to}', now() - interval '${daysAgo} days');`;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.user',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated;
    CREATE TABLE airports(icao text PRIMARY KEY, name text, lat double precision, lon double precision, size int, elevation_ft int, longest_runway_ft int, longest_paved_ft int, longest_unpaved_ft int, runway_surface text, has_water boolean DEFAULT false);
    CREATE TABLE companies(id uuid PRIMARY KEY, user_id uuid, name text, icao_code text, is_personal boolean DEFAULT false);
    CREATE TABLE company_fobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, airport_icao text, base_type text, closed_at timestamptz, created_at timestamptz DEFAULT now(), has_fuel_contract boolean DEFAULT false, has_maintenance_bay boolean DEFAULT false);
    CREATE TABLE aircraft_types(id text PRIMARY KEY, manufacturer text, model text);
    CREATE TABLE fleet_aircraft(id uuid PRIMARY KEY, company_id uuid, aircraft_type_id text);
    CREATE TABLE flights(id uuid PRIMARY KEY, company_id uuid, aircraft_id uuid, status text, origin_icao text, destination_icao text, completed_at timestamptz);
    INSERT INTO airports(icao,name,lat,lon,size,elevation_ft,longest_runway_ft,runway_surface) VALUES ('ENVA','Trondheim',63.457,10.924,5,56,9022,'asphalt'),('ENGM','Oslo',60.19,11.1,6,681,11811,'asphalt'),('ENBR','Bergen',60.29,5.22,5,170,9800,'asphalt'),('EPXX','Strip',50,20,1,300,2000,'grass');
    INSERT INTO companies(id,user_id,name,icao_code,is_personal) VALUES
      ('${CA}','${U}','Alpha Air','ALP',false),('${CB}','${U}','Beta Wings','BET',false),('${CC}','${U}','Gamma','GAM',false),('${CD}','${U}','Delta','DEL',false),('${CE}','${U}','Echo','ECH',false),('${CF}','${U}','Foxtrot','FOX',false),('${CP}','${U}','Private Co','PRV',true);
    INSERT INTO aircraft_types VALUES ('T-B38M','Boeing','737 MAX 8'),('T-A21N','Airbus','A321neo'),('T-C172','Cessna','172');
    INSERT INTO fleet_aircraft VALUES ('${id(21)}','${CA}','T-B38M'),('${id(22)}','${CB}','T-A21N'),('${id(23)}','${CP}','T-C172');
    INSERT INTO company_fobs(company_id,airport_icao,base_type,has_fuel_contract) VALUES ('${CA}','ENVA','MAIN',true),('${CB}','ENVA','SATELLITE',false),('${CP}','ENVA','SATELLITE',false);
    INSERT INTO company_fobs(company_id,airport_icao,base_type,closed_at) VALUES ('${CC}','ENBR','SATELLITE',now());
  `);
  await db.exec(migration); await db.exec(migration); // replayable
  await db.exec([
    flight(CA, id(21), "ENVA", "ENGM"), flight(CA, id(21), "ENGM", "ENVA"), flight(CA, id(21), "ENVA", "ENVA"), // A→A counts once
    flight(CB, id(22), "ENBR", "ENVA"), flight(CB, id(22), "ENBR", "ENVA", "COMPLETED", 40), // outside 30 days
    flight(CB, id(22), "ENBR", "ENVA", "EN_ROUTE"), flight(CB, id(22), "ENBR", "ENVA", "CANCELLED"),
    flight(CP, id(23), "ENVA", "ENGM"),
    flight(CA, id(21), "ENGM", "ENBR"), // unrelated airport
  ].join("\n"));
}, 60_000);
afterAll(() => db.close());

describe("airport_diagram_anchor", () => {
  it("returns catalogue data and flags airports hosting an active FBO", async () => {
    const a = (await one("SELECT airport_diagram_anchor('enva') a")).a;
    expect(a).toMatchObject({ icao: "ENVA", lat: 63.457, lon: 10.924, size: 5, elevation_ft: 56, longest_runway_ft: 9022, runway_surface: "asphalt", eligible: true });
    expect(Object.keys(a).sort()).toEqual(["elevation_ft", "eligible", "has_water", "icao", "lat", "lon", "longest_paved_ft", "longest_runway_ft", "longest_unpaved_ft", "name", "runway_surface", "size"]);
    expect((await one("SELECT airport_diagram_anchor('ENGM') a")).a.eligible).toBe(false);
    expect((await one("SELECT airport_diagram_anchor('ENBR') a")).a.eligible).toBe(false); // only a closed FBO
  });
  it("is null for unknown or malformed codes and callable by anon", async () => {
    expect((await one("SELECT airport_diagram_anchor('ZZZZ') a")).a).toBeNull();
    expect((await one("SELECT airport_diagram_anchor('EN VA;--') a")).a).toBeNull();
    await db.exec("SET ROLE anon");
    try { expect((await one("SELECT airport_diagram_anchor('EPXX') a")).a.icao).toBe("EPXX"); } finally { await db.exec("RESET ROLE"); }
  });
});

describe("airport_traffic_summary", () => {
  it("requires a signed-in user and a sane code, and is closed to anon", async () => {
    await as(null);
    await expect(db.query("SELECT airport_traffic_summary('ENVA')")).rejects.toThrow(/Authentication required/);
    await as(U);
    await expect(db.query("SELECT airport_traffic_summary('E N')")).rejects.toThrow(/Invalid airport code/);
    await db.exec("SET ROLE anon");
    try { await expect(db.query("SELECT airport_traffic_summary('ENVA')")).rejects.toThrow(/permission denied/); } finally { await db.exec("RESET ROLE"); }
  });
  it("counts each settled flight once inside the window; other statuses and old flights do not count", async () => {
    await as(U);
    const t = (await one("SELECT airport_traffic_summary('ENVA') t")).t;
    // CA: ENVA→ENGM, ENGM→ENVA, ENVA→ENVA (3) + CB: ENBR→ENVA (1) + CP: ENVA→ENGM (1) = 5
    expect(t).toMatchObject({ icao: "ENVA", days: 30, total: 5, operators_distinct: 2 });
    expect(t.operators).toEqual([{ name: "Alpha Air", code: "ALP", flights: 3 }, { name: "Beta Wings", code: "BET", flights: 1 }]);
    expect(t.operators_other).toBe(1); // the personal company's flight
  });
  it("aggregates aircraft types, including personal-company aircraft, and lists active non-personal FBOs only", async () => {
    await as(U);
    const t = (await one("SELECT airport_traffic_summary('ENVA') t")).t;
    expect(t.types).toEqual([{ manufacturer: "Boeing", model: "737 MAX 8", flights: 3 }, { manufacturer: "Cessna", model: "172", flights: 1 }, { manufacturer: "Airbus", model: "A321neo", flights: 1 }]);
    expect(t.types_distinct).toBe(3); expect(t.types_other).toBe(0);
    expect(t.fbos).toEqual([{ name: "Alpha Air", code: "ALP", base_type: "MAIN", fuel: true, maintenance: false }, { name: "Beta Wings", code: "BET", base_type: "SATELLITE", fuel: false, maintenance: false }]);
    expect(JSON.stringify(t)).not.toMatch(new RegExp(`${CA}|${CB}|${U}`)); // no company/user ids leak
  });
  it("caps lists at five and moves the rest to Other; empty airports give zeros", async () => {
    await as(U);
    await db.exec([CC, CD, CE, CF].map((c, i) => `INSERT INTO fleet_aircraft VALUES ('${id(30 + i)}','${c}','T-C172');` + flight(c, id(30 + i), "EPXX", "ENGM")).join("\n") + flight(CB, id(22), "EPXX", "ENGM"));
    const t = (await one("SELECT airport_traffic_summary('ENGM') t")).t;
    expect(t.operators).toHaveLength(5); expect(t.operators_distinct).toBe(6);
    const shown = t.operators.reduce((s: number, o: { flights: number }) => s + o.flights, 0);
    expect(shown + t.operators_other).toBe(t.total);
    const empty = (await one("SELECT airport_traffic_summary('EPXX') t")).t;
    expect(empty.total).toBe(5); // 5 new flights departed EPXX
    expect((await one("SELECT airport_traffic_summary('ENBR') t")).t).toMatchObject({ total: 2, fbos: [] }); // closed FBO is not listed
    expect(Number((await one("SELECT airport_traffic_summary('ENVA', 9999) t")).t.days)).toBe(90); // window is clamped
  });
});
