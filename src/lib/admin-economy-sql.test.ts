// @vitest-environment node
// CR-145 — admin earnings report (docs/sql/0230) on a minimal PGlite schema, applied twice to prove it is replayable.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { perHour, sortPlayers } from "./admin-economy";
import type { EconomyPlayerPage, EconomyReport } from "./admin-economy.functions";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = id(1), OWNER = id(2), CONTRACT = id(3), HANGAR = id(4);
const db = new PGlite();
const migration = readFileSync("docs/sql/0230_cr145_admin_economy_report.sql", "utf8");
const as = (user: string | null) => db.query("SELECT set_config('test.user', $1, false)", [user ?? ""]);
const report = async (days = 30) => (await db.query<{ r: EconomyReport }>("SELECT admin_economy_report($1) r", [days])).rows[0]!.r;
const player = async (u: string, at: string | null = null, before: string | null = null) =>
  (await db.query<{ r: EconomyPlayerPage }>("SELECT admin_economy_player($1,30,$2,$3) r", [u, at, before])).rows[0]!.r;

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.user',true),'')::uuid $$;
    CREATE FUNCTION is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid() = '${ADMIN}' $$;
    CREATE FUNCTION specialization_jnum(j jsonb) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN jsonb_typeof(j)='number' THEN (j #>> '{}')::numeric END $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, callsign text);
    CREATE TABLE companies(id uuid PRIMARY KEY, user_id uuid, name text, icao_code text, is_personal boolean DEFAULT false, business_type text DEFAULT 'AIRLINE');
    CREATE TABLE aircraft_types(id text PRIMARY KEY, model text, tier int);
    CREATE TABLE fleet_aircraft(id uuid PRIMARY KEY, aircraft_type_id text, ownership text);
    CREATE TABLE flights(id uuid PRIMARY KEY, company_id uuid, aircraft_id uuid, pilot_id uuid, operator_id uuid, status text, completed_at timestamptz, flight_number text,
      origin_icao text DEFAULT 'EPGD', destination_icao text DEFAULT 'EPWA', distance_nm numeric DEFAULT 160, estimated_minutes numeric DEFAULT 60,
      estimate jsonb, settlement jsonb, telemetry jsonb, divert_state jsonb);
    CREATE TABLE pirep_reviews(flight_id uuid PRIMARY KEY, state text);
    CREATE TABLE company_ledger(id bigserial PRIMARY KEY, company_id uuid, entry_type text, company_delta numeric, balance_after numeric, created_at timestamptz DEFAULT now());
    CREATE TABLE pilot_ledger(id bigserial PRIMARY KEY, user_id uuid, entry_type text, amount numeric, created_at timestamptz DEFAULT now());
    INSERT INTO profiles VALUES ('${OWNER}','Owl'),('${CONTRACT}','Crow'),('${HANGAR}',NULL);
    INSERT INTO companies VALUES ('${id(12)}','${OWNER}','Owl Air','OWL',false),('${id(14)}','${HANGAR}','Hangar','XHG',true);
    INSERT INTO aircraft_types VALUES ('C172','Cessna 172',1),('A320','Airbus A320',5);
    INSERT INTO fleet_aircraft VALUES ('${id(21)}','C172','OWNED'),('${id(22)}','A320','LEASED');
    INSERT INTO flights(id,company_id,aircraft_id,pilot_id,status,completed_at,flight_number,estimate,settlement,telemetry,divert_state) VALUES
     ('${id(101)}','${id(12)}','${id(21)}',NULL,'COMPLETED',now()-interval '1 day','OWL101','{}','{"revenue":1000,"passenger_tip":50,"fuel_cost":200,"net":600,"minutes":60}','{"pirep":{"flight_time_hours":2}}',NULL),
     ('${id(102)}','${id(12)}','${id(22)}','${CONTRACT}','COMPLETED',now()-interval '2 days','OWL102','{"all_cargo":true}','{"revenue":500,"fuel_cost":300,"net":-100,"minutes":60}','{}',NULL),
     ('${id(103)}','${id(12)}','${id(22)}',NULL,'COMPLETED',now()-interval '3 days','OWL103','{}','{"revenue":4000,"fuel_cost":100,"net":3000,"mission_category":"CHARTER","legs":[{"fuel_cost":400,"minutes":90}]}','{"pirep":{"flight_time_hours":0.5}}','{"contract":{}}'),
     ('${id(104)}','${id(12)}','${id(21)}',NULL,'COMPLETED',now()-interval '4 days','OWL104','{}','{"revenue":9999,"net":9999}','{}',NULL),
     ('${id(105)}','${id(12)}','${id(21)}',NULL,'COMPLETED',now()-interval '60 days','OWL105','{}','{"revenue":77,"net":77,"minutes":30}','{}',NULL),
     ('${id(106)}','${id(12)}','${id(21)}',NULL,'CANCELLED',now(),'OWL106','{}','{"net":5}','{}',NULL),
     ('${id(107)}','${id(14)}','${id(21)}','${HANGAR}','COMPLETED',now()-interval '1 day','XHG1','{"coop_leg_id":"x"}','{"revenue":300,"fuel_cost":50,"net":200,"minutes":30}',NULL,NULL);
    INSERT INTO pirep_reviews VALUES ('${id(104)}','CLAWED_BACK'),('${id(101)}','DISMISSED');
    INSERT INTO company_ledger(company_id,entry_type,company_delta,balance_after,created_at) VALUES
     ('${id(12)}','TICKET_REVENUE',77,77,now()-interval '60 days'),('${id(12)}','TICKET_REVENUE',5500,5577,now()),('${id(12)}','LEASE_PAYMENT',-2000,3577,now()),
     ('${id(12)}','PILOT_COMMISSION',-40,3537,now()),('${id(12)}','AIRCRAFT_PURCHASE',-3000,537,now()),
     ('${id(14)}','TICKET_REVENUE',250,250,now()),('${id(14)}','PERSONAL_PAYOUT',-250,0,now());
    INSERT INTO pilot_ledger(user_id,entry_type,amount) VALUES ('${CONTRACT}','FLIGHT_COMMISSION',40),('${CONTRACT}','TYPE_RATING',-15),('${HANGAR}','PERSONAL_FLIGHT_REVENUE',250);
  `);
  await db.exec(migration); await db.exec(migration);
  await as(ADMIN);
});
afterAll(() => db.close());

describe("CR-145 admin_economy_report", () => {
  it("sums settled flights in the period, without cancelled, reversed and older ones", async () => {
    // 2 h + 1 h + (0.5 h + 90 min leg) + 0.5 h
    expect((await report()).total).toMatchObject({ flights: 4, hours: 5.5, revenue: 5850, fuel: 1050, net: 3700, losses: 1 });
    expect((await report(90)).total).toMatchObject({ flights: 5, net: 3777 });
  });
  it("groups by aircraft, tier and flight type", async () => {
    const r = await report();
    expect(r.aircraft.map(a => [a.id, a.tier, a.flights, a.net])).toEqual([["A320", 5, 2, 2900], ["C172", 1, 2, 800]]);
    expect(r.aircraft[0]!.median_hour).toBe(700); // -100 and 1500 per hour
    expect(r.tiers.map(t => [t.id, t.net])).toEqual([["1", 800], ["5", 2900]]);
    expect(Object.fromEntries(r.kinds.map(k => [k.id, k.net]))).toEqual({ PAX: 600, CARGO: -100, CHARTER: 3000, RELAY: 200 });
  });
  it("counts private flights once and keeps purchases and payouts out of the result", async () => {
    const r = await report();
    expect(r.players.map(p => [p.user_id, p.type, p.flights, p.for_others, p.result, p.balance])).toEqual([
      [OWNER, "AIRLINE", 3, 0, 3460, 537], [HANGAR, "CONTRACT", 1, 0, 250, null], [CONTRACT, "CONTRACT", 0, 1, 25, null]]);
    expect(r.ledger.find(e => e.type === "AIRCRAFT_PURCHASE")).toMatchObject({ operating: false, amount: -3000, players: 1 });
    expect(r.players.find(p => p.user_id === HANGAR)!.name).toBe("Pilot 00000000");
  });
  it("shows one player's flights and ledger, with a keyset cursor", async () => {
    const own = await player(OWNER);
    expect(own.flights.map(f => f.flight_number)).toEqual(["OWL101", "OWL102", "OWL103"]);
    expect(own.flights[1]).toMatchObject({ hired_pilot: true, for_company: null });
    expect(own.ledger!.filter(e => e.operating).reduce((n, e) => n + e.amount, 0)).toBe(3460);
    const next = await player(OWNER, own.flights[0]!.completed_at, own.flights[0]!.id);
    expect(next.flights.map(f => f.flight_number)).toEqual(["OWL102", "OWL103"]);
    expect(next.ledger).toBeNull();
    expect((await player(CONTRACT)).flights.map(f => [f.flight_number, f.for_company])).toEqual([["OWL102", "OWL"]]);
  });
  it("is for administrators only", async () => {
    for (const user of [OWNER, null]) {
      await as(user);
      await expect(report()).rejects.toThrow("Administrator access required");
      await expect(player(OWNER)).rejects.toThrow("Administrator access required");
    }
    await as(ADMIN);
    const g = await db.query("SELECT has_function_privilege('authenticated','admin_econ_flights(timestamptz,uuid)','EXECUTE') a, has_function_privilege('anon','admin_economy_report(int)','EXECUTE') b");
    expect(g.rows[0]).toEqual({ a: false, b: false });
  });
  it("sorts players and keeps those without flight hours last", async () => {
    const { players } = await report();
    expect(sortPlayers(players, "perHour", true).map(p => p.user_id)).toEqual([OWNER, HANGAR, CONTRACT]);
    expect(sortPlayers(players, "perHour", false).at(-1)!.user_id).toBe(CONTRACT);
    expect(perHour(10, 0)).toBeNull();
  });
});
