// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// CR-57 (docs/sql/0142): radar snapshot + map cells against a minimal schema with 31k airports.
const db = new PGlite();
type Cell = { icao: string; name: string; lat: number; lon: number; size: number; cat: number; pax_pct: number | null; ops_7d: number; parked: number; fbo_n: number };
const cell = async (band: number, x: number, y: number, tiers: number[]) =>
  (await db.query<Cell>('SELECT * FROM radar_map_cell($1,$2,$3,$4)', [band, x, y, tiers])).rows;
const asPlayer = () => db.exec(`SET ROLE authenticated; SELECT set_config('test.uid','u1',false);`);

beforeAll(async () => {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '') $$;
    GRANT USAGE ON SCHEMA auth TO PUBLIC;
    CREATE TABLE economy_config(key text PRIMARY KEY, value jsonb NOT NULL, description text NOT NULL DEFAULT '');
    INSERT INTO economy_config VALUES ('airport_capacities','[1000,500,200,100,50,20,10]'),('initial_stock','0.5'),('natural_cap','0.8'),
      ('transit_cap','1.5'),('hourly_rate','0.02'),('burnout_idle_hours','6');
    CREATE TABLE airports(icao text PRIMARY KEY, name text NOT NULL, lat double precision NOT NULL, lon double precision NOT NULL,
      size integer NOT NULL, development_level integer NOT NULL DEFAULT 1, classification_source text NOT NULL DEFAULT 'ourairports', runway_surface text);
    INSERT INTO airports(icao,name,lat,lon,size)
      SELECT 'Z'||lpad(i::text,5,'0'), 'Strip '||i, -80 + (i % 160), -179 + (i % 358), 1 + i % 7 FROM generate_series(1,31000) i;
    INSERT INTO airports(icao,name,lat,lon,size,classification_source,runway_surface) VALUES
      ('EPGD','Gdansk',54.377,18.466,2,'ourairports','ASP'),('EPWA','Warsaw',52.166,20.967,1,'ourairports','ASP'),
      ('EPMB','Malbork Air Base',54.027,19.134,4,'military','CON'),('EPGR','Grass field',53.5,18.9,6,'ourairports','GRASS'),
      ('EPZZ','Quiet',54.9,18.1,5,'ourairports','ASP');
    CREATE TABLE flights(origin_icao text, destination_icao text, status text, created_at timestamptz, completed_at timestamptz);
    INSERT INTO flights VALUES ('EPGD','EPWA','COMPLETED',now()-interval '1 day',now()-interval '1 day'),
      ('EPGD','EPWA','EN_ROUTE',now(),NULL),('EPGD','EPWA','CANCELLED',now(),NULL),('EPZZ','EPWA','COMPLETED',now()-interval '9 days',now()-interval '9 days');
    CREATE TABLE fleet_aircraft(location_icao text, returned_at timestamptz, status text);
    INSERT INTO fleet_aircraft VALUES ('EPGD',NULL,'AVAILABLE'),('EPGD',NULL,'EN_ROUTE'),('EPGD',now(),'AVAILABLE');
    CREATE TABLE companies(id text PRIMARY KEY, is_personal boolean NOT NULL);
    INSERT INTO companies VALUES ('c1',false),('c2',false),('p1',true);
    CREATE TABLE company_fobs(airport_icao text, company_id text, closed_at timestamptz);
    INSERT INTO company_fobs VALUES ('EPWA','c1',NULL),('EPWA','c2',NULL),('EPWA','p1',NULL),('EPMB','c1',now());
    CREATE TABLE airport_passenger_pools(airport_icao text PRIMARY KEY, stock numeric, updated_at timestamptz, last_departure_at timestamptz);
    INSERT INTO airport_passenger_pools VALUES ('EPWA', 900, now(), now());`);
  await db.exec(readFileSync('docs/sql/0142_cr57_radar_map_cells.sql', 'utf8'));
  await db.exec(readFileSync('docs/sql/0142_cr57_radar_map_cells.sql', 'utf8')); // replayable
}, 60000);
afterAll(() => db.close());

describe('CR-57 radar map cells (0142)', () => {
  it('snapshots traffic, parked fleet, public FBOs and PAX % like the old radar sources', async () => {
    const snap = (await db.query<{ icao: string; ops_7d: number; parked: number; pax_pct: number; fbo_n: number }>(
      'SELECT * FROM radar_airport_snapshot ORDER BY icao')).rows;
    expect(snap.map(r => r.icao)).toEqual(['EPGD', 'EPWA']);
    expect(snap[0]).toMatchObject({ ops_7d: 2, parked: 1, fbo_n: 0, pax_pct: 50 });
    expect(snap[1]).toMatchObject({ ops_7d: 1, parked: 0, fbo_n: 2, pax_pct: 90 });
  });
  it('rejects anonymous callers and keeps the snapshot private', async () => {
    await db.exec(`SET ROLE authenticated; SELECT set_config('test.uid','',false);`);
    await expect(cell(1, 13, 9, [1])).rejects.toThrow(/Authentication required/);
    await asPlayer();
    await expect(db.query('SELECT * FROM radar_airport_snapshot')).rejects.toThrow(/permission denied/);
    await expect(db.query('SELECT radar_snapshot_refresh(true)')).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');
  });
  it('returns one 15° cell: snapshot airports always, others only for selected tiers, with category bits', async () => {
    await asPlayer();
    const rows = await cell(1, 13, 9, [4, 6]); // lon 15..30, lat 45..60
    await db.exec('RESET ROLE');
    const codes = rows.map(r => r.icao);
    expect(codes.slice(0, 2).sort()).toEqual(['EPGD', 'EPWA']); // active first
    expect(codes).toContain('EPMB');                     // tier 4 selected
    expect(codes).toContain('EPGR');                     // tier 6 selected
    expect(codes).not.toContain('EPZZ');                 // tier 5 not selected, traffic older than 7 days
    expect(rows.find(r => r.icao === 'EPMB')?.cat).toBe(1);
    expect(rows.find(r => r.icao === 'EPGR')?.cat).toBe(2);
    expect(rows.every(r => r.lat >= 45 && r.lat < 60 && r.lon >= 15 && r.lon < 30)).toBe(true);
  });
  it('bounds every band and validates the cell', async () => {
    await asPlayer();
    const world = await cell(0, 0, 0, [1, 2, 3, 4, 5, 6, 7]);
    expect(world.length).toBe(400);
    expect(world.slice(0, 2).map(r => r.icao).sort()).toEqual(['EPGD', 'EPWA']);
    expect(world.every(r => r.size >= 6 || ['EPGD', 'EPWA'].includes(r.icao))).toBe(true);
    expect(world[2]?.size).toBe(7);
    expect((await cell(2, 39, 28, [1, 2, 3, 4, 5, 6, 7])).length).toBeLessThanOrEqual(600);
    const dense = await cell(1, 13, 9, [1, 2, 3, 4, 5, 6, 7]);
    expect(dense.length).toBeLessThanOrEqual(250);
    expect(dense.slice(2).every((r, i, all) => i === 0 || all[i - 1]!.size >= r.size)).toBe(true);
    await expect(cell(1, 24, 0, [1])).rejects.toThrow(/out of range/);
    await expect(cell(3, 0, 0, [1])).rejects.toThrow(/band/);
    await db.exec('RESET ROLE');
  });
  it('serves the previous snapshot until it expires', async () => {
    await db.exec(`INSERT INTO flights VALUES ('EPZZ','EPGD','EN_ROUTE',now(),NULL)`);
    await asPlayer();
    expect((await cell(1, 13, 9, [1])).some(r => r.icao === 'EPZZ')).toBe(false);
    await db.exec(`RESET ROLE; UPDATE radar_snapshot_state SET refreshed_at = now() - interval '16 minutes';`);
    await asPlayer();
    expect((await cell(1, 13, 9, [1])).find(r => r.icao === 'EPZZ')?.ops_7d).toBe(1);
    await db.exec('RESET ROLE');
  });
});
