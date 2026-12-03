// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const db = new PGlite();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = id(1), pilot = id(2), outsider = id(3), company = id(10), aircraft = id(20), second = id(21), otherAircraft = id(22);
const sql = readFileSync("docs/sql/0105_cr30_vacation_dispatch_gate.sql", "utf8");
const call = (name: string, a = aircraft) => db.query(`SELECT ${name}('${a}'::uuid${name === "flight_quote" || name === "flight_quote_full" ? ",'DEST'" : ""})`);
const as = (uid: string) => db.query("SELECT set_config('test.user',$1,false)", [uid]);

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.user',true),'')::uuid $$;
    CREATE TABLE companies(id uuid PRIMARY KEY,user_id uuid,vacation_starts_at timestamptz,vacation_ends_at timestamptz);
    CREATE TABLE fleet_aircraft(id uuid PRIMARY KEY,company_id uuid,returned_at timestamptz);
    CREATE TABLE expensive_calls(kind text);
    CREATE FUNCTION pilot_mode_for(uid uuid,aid uuid) RETURNS text LANGUAGE sql AS $$ SELECT CASE WHEN uid='${pilot}' AND aid IN ('${aircraft}','${second}') THEN 'ROSTER' END $$;
    CREATE FUNCTION settle_company_vacation(cid uuid) RETURNS boolean LANGUAGE plpgsql AS $$
      DECLARE c companies; BEGIN SELECT * INTO c FROM companies WHERE id=cid FOR UPDATE;
      IF c.vacation_ends_at<=now() THEN UPDATE companies SET vacation_starts_at=NULL,vacation_ends_at=NULL WHERE id=cid; RETURN false; END IF;
      RETURN c.vacation_starts_at IS NOT NULL; END $$;
    CREATE FUNCTION flight_quote(p_aircraft uuid,p_destination text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN INSERT INTO expensive_calls VALUES('quote'); RETURN '{}'::jsonb; END $$;
    CREATE FUNCTION flight_quote_full(p_aircraft uuid,p_destination text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN RETURN flight_quote(p_aircraft,p_destination); END $$;
    CREATE FUNCTION get_route_board(p_aircraft_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN INSERT INTO expensive_calls VALUES('board'); RETURN '{}'::jsonb; END $$;
    CREATE FUNCTION pilot_flight_action(p_action text,p_aircraft uuid DEFAULT NULL,p_destination text DEFAULT NULL,p_flight_number text DEFAULT NULL,p_flight uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
      DECLARE a fleet_aircraft; c companies; BEGIN SELECT * INTO a FROM fleet_aircraft WHERE id=p_aircraft;
      IF pilot_mode_for(auth.uid(),a.id) IS NULL THEN RAISE EXCEPTION 'Not cleared'; END IF;
      SELECT * INTO c FROM companies WHERE id=a.company_id;
      INSERT INTO expensive_calls VALUES(p_action); RETURN '{}'::jsonb; END $$;
    CREATE FUNCTION pilot_operations() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$ DECLARE uid uuid:=auth.uid(); BEGIN
      RETURN coalesce((SELECT jsonb_agg(a.id) FROM fleet_aircraft a JOIN companies c ON c.id=a.company_id
      WHERE a.returned_at IS NULL AND pilot_mode_for(uid,a.id) IS NOT NULL),'[]'::jsonb); END $$;
    INSERT INTO companies VALUES('${company}','${owner}',now(),now()+interval '7 days'),('${id(11)}','${owner}',NULL,NULL);
    INSERT INTO fleet_aircraft VALUES('${aircraft}','${company}',NULL),('${second}','${company}',NULL),('${otherAircraft}','${id(11)}',NULL);
  `);
  await db.exec(sql);
  await db.exec(sql);
}, 30_000);
beforeEach(async () => {
  await as(owner);
  await db.exec(`TRUNCATE expensive_calls; UPDATE companies SET vacation_starts_at=now(),vacation_ends_at=now()+interval '7 days' WHERE id='${company}';`);
});
afterAll(() => db.close());

describe("CR-30 company-wide dispatch gate SQL", () => {
  it("blocks board and both quote paths before expensive work for every company aircraft", async () => {
    for (const a of [aircraft, second]) for (const name of ["get_route_board", "flight_quote", "flight_quote_full"]) {
      await expect(call(name, a)).rejects.toThrow(/vacation/);
    }
    expect((await db.query("SELECT * FROM expensive_calls")).rows).toHaveLength(0);
  });
  it("blocks roster pilot reservations, quotes and dispatch before their work", async () => {
    await as(pilot);
    for (const action of ["reserve", "quote", "dispatch"]) {
      await expect(db.query("SELECT pilot_flight_action($1,$2)", [action, aircraft])).rejects.toThrow(/vacation/);
    }
    expect((await db.query("SELECT * FROM expensive_calls")).rows).toHaveLength(0);
  });
  it("removes paused company aircraft from the pilot planning fleet", async () => {
    await as(pilot);
    expect((await db.query<{ aircraft: string[] }>("SELECT pilot_operations() AS aircraft")).rows[0]?.aircraft).toEqual([]);
  });
  it("does not block a different active company", async () => {
    await call("get_route_board", otherAircraft);
    expect((await db.query("SELECT * FROM expensive_calls")).rows).toHaveLength(1);
  });
  it("reopens planning on lazy vacation expiration", async () => {
    await db.exec(`UPDATE companies SET vacation_ends_at=now()-interval '1 second' WHERE id='${company}'`);
    await call("flight_quote_full");
    expect((await db.query("SELECT * FROM expensive_calls")).rows).toHaveLength(1);
  });
  it("does not disclose another company's vacation to an unauthorized pilot", async () => {
    await as(outsider);
    await expect(call("get_route_board")).rejects.toThrow(/not cleared/);
    expect((await db.query("SELECT * FROM expensive_calls")).rows).toHaveLength(0);
  });
});