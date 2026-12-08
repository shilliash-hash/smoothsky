// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PGlite();
const sql = readFileSync("supabase/migrations/0106_cr33_realistic_air_freight_matrix.sql", "utf8");
const one = async <T,>(q: string) => ((await db.query<{ v: T }>(q)).rows[0] as { v: T }).v;
// archetype in bits 0-3; flags: 16 NEAR_MINE, 32 COASTAL, 64 ISLAND, 128 ISOLATED
const FISHING_COASTAL = 5 | 32, REMOTE_ISOLATED = 3 | 128, MINING = 4, TOURISM_ISLAND = 7 | 64;

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE airports(icao text PRIMARY KEY, country text);
    INSERT INTO airports VALUES('FISH','NO'),('RMOT','CA'),('MINE','AU'),('ISLE','GR'),('ZERO','PL');
    CREATE TABLE fleet_aircraft(id uuid PRIMARY KEY, location_icao text);
  `);
  await db.exec(sql);
  await db.exec(`ALTER TABLE airports ADD COLUMN airport_type text, ADD COLUMN has_water boolean; CREATE TABLE airport_runway_overrides(icao text, longest_paved_ft int, longest_unpaved_ft int, has_water boolean);`);
  await db.exec(readFileSync("supabase/migrations/0108_cr36_cr37_route_board_filters_shared_seed.sql", "utf8"));
  await db.exec(`UPDATE airports SET freight_code = CASE icao WHEN 'FISH' THEN ${FISHING_COASTAL} WHEN 'RMOT' THEN ${REMOTE_ISOLATED} WHEN 'MINE' THEN ${MINING} WHEN 'ISLE' THEN ${TOURISM_ISLAND} ELSE 0 END`);
});
afterAll(() => db.close());

describe("CR-33 freight matrix", () => {
  it("keeps existing freight_code values when replayed", async () => {
    await db.exec(sql);
    expect(await one<number>("SELECT freight_code v FROM airports WHERE icao='FISH'")).toBe(FISHING_COASTAL);
  });

  it("fishing ports with coastal flag export mostly perishables", async () => {
    const n = await one<number>(`SELECT count(*)::int v FROM generate_series(1,400) g WHERE freight_pick_branch(${FISHING_COASTAL}::smallint,'NO','s'||g)='PERISHABLE'`);
    expect(n).toBeGreaterThan(300);
  });

  it("remote strips never export branches they have no supply for", async () => {
    const n = await one<number>(`SELECT count(*)::int v FROM generate_series(1,400) g WHERE freight_pick_branch(${REMOTE_ISOLATED}::smallint,'CA','s'||g) NOT IN ('AIR_MAIL','PERISHABLE')`);
    expect(n).toBe(0);
  });

  it("mining bases strongly demand heavy industry; air mail never matches", async () => {
    expect(await one<number>(`SELECT freight_demand(${MINING}::smallint,'MINING_OFFSHORE') v`)).toBe(5);
    expect(await one<number>(`SELECT freight_demand(${MINING}::smallint,'AIR_MAIL') v`)).toBe(0);
  });

  it("isolated and island flags lift destination demand", async () => {
    expect(await one<number>(`SELECT freight_demand(${REMOTE_ISOLATED}::smallint,'PERISHABLE') v`)).toBeCloseTo(6.5);
    expect(await one<number>(`SELECT freight_demand(${TOURISM_ISLAND}::smallint,'PERISHABLE') v`)).toBeCloseTo(7.5);
  });

  it("route pick is deterministic within an UTC hour and matches demand >= 3", async () => {
    const a = await one<Record<string, unknown>>("SELECT freight_route_pick('FISH','ISLE','2026-12-03 10:05Z') v");
    const b = await one<Record<string, unknown>>("SELECT freight_route_pick('fish','isle','2026-12-03 10:55Z') v");
    expect(a).toEqual(b);
    expect(a["matrix"]).toBe(true);
    expect(a["industry_match"]).toBe(a["branch"] !== "AIR_MAIL" && Number(a["demand"]) >= 3);
  });

  it("CR-37: origin export is shared by every destination in the same UTC hour", async () => {
    for (const at of ["2026-12-03 10:05Z", "2026-12-04 17:30Z", "2026-12-05 02:10Z"]) {
      const branches = new Set<unknown>();
      for (const dest of ["ISLE", "RMOT", "MINE"]) branches.add((await one<Record<string, unknown>>(`SELECT freight_route_pick('FISH','${dest}','${at}') v`))["branch"]);
      expect(branches.size).toBe(1);
    }
  });

  it("falls back to the legacy profile when an endpoint is unclassified", async () => {
    expect(await one<Record<string, unknown>>("SELECT freight_route_pick('ZERO','ISLE') v")).toEqual({ matrix: false });
  });
});
