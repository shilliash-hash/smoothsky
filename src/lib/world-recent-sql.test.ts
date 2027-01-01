// @vitest-environment node
// CR-146 — last landings of all airlines (docs/sql/0231) on a minimal PGlite schema, applied twice to prove it is replayable.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { landedAgo, worldRecentBoardRow, type WorldRecentFlight } from "./world-recent";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = id(1),
  OTHER = id(2);
const db = new PGlite();
const migration = readFileSync("docs/sql/0231_cr146_world_recent_flights.sql", "utf8");
const as = (user: string | null) =>
  db.query("SELECT set_config('test.user', $1, false)", [user ?? ""]);
const read = async () =>
  (await db.query<{ r: WorldRecentFlight[] }>("SELECT world_recent_flights() r")).rows[0]!.r;

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.user',true),'')::uuid $$;
    CREATE TABLE companies(id uuid PRIMARY KEY, user_id uuid, name text, closed_at timestamptz);
    CREATE TABLE aircraft_types(id text PRIMARY KEY, model text);
    CREATE TABLE fleet_aircraft(id uuid PRIMARY KEY, aircraft_type_id text, registration text);
    CREATE TABLE flights(id uuid PRIMARY KEY, company_id uuid, aircraft_id uuid, pilot_id uuid, status text DEFAULT 'COMPLETED', execution_source text DEFAULT 'ACARS_AGENT',
      completed_at timestamptz, flight_number text, origin_icao text DEFAULT 'EPGD', destination_icao text DEFAULT 'EPWA', distance_nm numeric DEFAULT 160.4, settlement jsonb DEFAULT '{"net":5}');
    CREATE TABLE pirep_reviews(flight_id uuid PRIMARY KEY, state text);
    INSERT INTO companies VALUES ('${id(11)}','${OWNER}','Owl Air',NULL),('${id(12)}','${OTHER}','Crow Jet',NULL),('${id(13)}','${id(3)}','Gone Air',now());
    INSERT INTO aircraft_types VALUES ('C172','Cessna 172');
    INSERT INTO fleet_aircraft VALUES ('${id(21)}','C172','SP-OWL');
    INSERT INTO flights(id,company_id,aircraft_id,completed_at,flight_number)
      SELECT ('00000000-0000-4000-8000-' || lpad((100+n)::text,12,'0'))::uuid, '${id(12)}', '${id(21)}', now()-n*interval '1 hour', 'CRW'||n FROM generate_series(1,25) n;
    INSERT INTO flights(id,company_id,aircraft_id,pilot_id,status,execution_source,completed_at,flight_number) VALUES
      ('${id(201)}','${id(11)}','${id(21)}',NULL,'COMPLETED','ACARS_AGENT',now()-interval '5 minutes','OWL1'),
      ('${id(202)}','${id(12)}','${id(21)}','${OWNER}','COMPLETED','ACARS_AGENT',now()-interval '6 minutes','CRWX'),
      ('${id(203)}','${id(11)}','${id(21)}',NULL,'CANCELLED','ACARS_AGENT',now(),'NO1'),
      ('${id(204)}','${id(11)}','${id(21)}',NULL,'ABANDONED','ACARS_AGENT',now(),'NO2'),
      ('${id(205)}','${id(11)}','${id(21)}',NULL,'COMPLETED','WEB_MANUAL',now(),'NO3'),
      ('${id(206)}','${id(11)}','${id(21)}',NULL,'COMPLETED','ACARS_AGENT',now(),'NO4'),
      ('${id(207)}','${id(13)}','${id(21)}',NULL,'COMPLETED','ACARS_AGENT',now(),'NO5'),
      ('${id(208)}','${id(11)}','${id(21)}',NULL,'EN_ROUTE','ACARS_AGENT',NULL,'NO6');
    INSERT INTO pirep_reviews VALUES ('${id(206)}','CLAWED_BACK'),('${id(201)}','DISMISSED');
  `);
  await db.exec(migration);
  await db.exec(migration);
});
afterAll(() => db.close());

describe("CR-146 world_recent_flights", () => {
  it("lists the 20 newest completed ACARS flights and nothing else", async () => {
    await as(OWNER);
    const rows = await read();
    expect(rows).toHaveLength(20);
    expect(rows.slice(0, 3).map((r) => r.flight_number)).toEqual(["OWL1", "CRWX", "CRW1"]);
    expect(rows.some((r) => r.flight_number?.startsWith("NO"))).toBe(false);
    expect(rows.slice(0, 3).map((r) => r.is_own)).toEqual([true, true, false]);
  });
  it("returns no money", async () => {
    expect(Object.keys((await read())[0]!).sort()).toEqual([
      "aircraft_model",
      "airline_name",
      "completed_at",
      "destination_icao",
      "distance_nm",
      "flight_number",
      "id",
      "is_own",
      "origin_icao",
      "registration",
    ]);
  });
  it("needs a signed-in player", async () => {
    await as(null);
    expect(await read()).toEqual([]);
    const { rows } = await db.query<{ a: boolean; u: boolean }>(
      "SELECT has_function_privilege('anon','world_recent_flights()','EXECUTE') a, has_function_privilege('authenticated','world_recent_flights()','EXECUTE') u",
    );
    expect(rows[0]).toEqual({ a: false, u: true });
  });
  it("formats a board row", () => {
    const now = Date.parse("2027-01-01T20:00:00Z");
    expect(landedAgo("2027-01-01T19:59:40Z", now)).toBe("just now");
    expect(landedAgo("2027-01-01T19:35:00Z", now)).toBe("25 min ago");
    expect(landedAgo("2026-12-31T19:00:00Z", now)).toBe("25 h ago");
    expect(landedAgo("2026-12-29T19:00:00Z", now)).toBe("3 d ago");
    const row = worldRecentBoardRow(
      {
        id: "x",
        flight_number: "CRW1",
        origin_icao: "EPGD",
        destination_icao: "KJFK",
        completed_at: "2027-01-01T18:00:00Z",
        distance_nm: 3612,
        airline_name: "Crow Jet",
        aircraft_model: "A350",
        registration: "SP-CRW",
        is_own: false,
      },
      now,
    );
    expect(row).toMatchObject({
      time: "18:00",
      detail: "Crow Jet · 2 h ago · 3,612 NM",
      status: "ARRIVED",
      tone: "mint",
    });
  });
});
