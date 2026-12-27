// @vitest-environment node
// CR-117 — admin player list (docs/sql/0212) on a minimal PGlite schema, applied twice to prove it is replayable.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AdminPlayersPage } from "./admin-players.functions";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = id(1), OWNER = id(2), FREE = id(3), CONTRACT = id(4), FRESH = id(5), GONE = id(6), PENDING = id(7), SOFT = id(8), SCHEDULED = id(9);
const db = new PGlite();
const migration = readFileSync("docs/sql/0212_cr117_admin_players_page.sql", "utf8");

type Args = { view?: string; type?: string | null; search?: string | null; at?: string | null; after?: string | null; limit?: number };
async function page(a: Args = {}, user: string | null = ADMIN) {
  await db.query("SELECT set_config('test.user', $1, false)", [user ?? ""]);
  const r = await db.query<{ p: AdminPlayersPage }>("SELECT admin_players_page($1,$2,$3,$4,$5,$6) p",
    [a.view ?? "ACTIVE", a.type ?? null, a.search ?? null, a.at ?? null, a.after ?? null, a.limit ?? 50]);
  return r.rows[0]!.p;
}
const ids = (p: AdminPlayersPage) => p.rows.map(r => r.user_id).sort();

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.user',true),'')::uuid $$;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email varchar(255), raw_user_meta_data jsonb, created_at timestamptz, deleted_at timestamptz);
    CREATE FUNCTION is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid() = '${ADMIN}'::uuid $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY, callsign text, career_role text, roster_company_id uuid);
    CREATE TABLE companies(id uuid PRIMARY KEY, user_id uuid, name text, icao_code text, business_type text NOT NULL DEFAULT 'AIRLINE', is_personal boolean NOT NULL DEFAULT false, is_supporter boolean NOT NULL DEFAULT false);
    CREATE TABLE company_ledger(id bigserial PRIMARY KEY, company_id uuid, balance_after numeric);
    CREATE TABLE fleet_aircraft(id serial PRIMARY KEY, company_id uuid, returned_at timestamptz);
    CREATE TABLE account_deletions(user_id uuid PRIMARY KEY, status text, scheduled_for timestamptz, executed_at timestamptz);
    INSERT INTO auth.users(id,email,created_at,deleted_at) VALUES
      ('${ADMIN}','admin@t.io','2026-12-01',NULL),('${OWNER}','owner@t.io','2026-12-02',NULL),('${FREE}','free@t.io','2026-12-03',NULL),
      ('${CONTRACT}','contract@t.io','2026-12-04 10:00:00.123456',NULL),('${FRESH}','fresh_50%@t.io','2026-12-04 10:00:00.123456',NULL),
      ('${GONE}','Z5FGjFhash','2026-12-05','2026-12-20'),('${PENDING}','pending@t.io','2026-12-06',NULL),
      ('${SOFT}','8r17hhash','2026-12-07','2026-12-14'),('${SCHEDULED}','leaving@t.io','2026-12-08',NULL);
    INSERT INTO profiles VALUES ('${OWNER}','Owl','ENTREPRENEUR',NULL),('${FREE}','Fox','PILOT_ONLY',NULL),('${CONTRACT}','Cat','PILOT_ONLY','${id(12)}'),
      ('${GONE}',NULL,'ENTREPRENEUR',NULL),('${PENDING}',NULL,'PILOT_ONLY',NULL),('${SCHEDULED}','Bye','ENTREPRENEUR',NULL);
    INSERT INTO companies VALUES ('${id(12)}','${OWNER}','Owl Air','OWL','AIRLINE',false,true),('${id(13)}','${FREE}','Freelance · Fox','FOX','FREELANCER',false,false),
      ('${id(14)}','${CONTRACT}','Hangar','HNG','AIRLINE',true,false),('${id(22)}','${OWNER}','Private','PRV','AIRLINE',true,false),
      ('${id(16)}','${GONE}','Closed airline 899274','AAL','AIRLINE',false,false),('${id(19)}','${SCHEDULED}','Bye Air','BYE','AIRLINE',false,false);
    INSERT INTO company_ledger(company_id,balance_after) VALUES ('${id(12)}',100),('${id(12)}',250),('${id(16)}',30000);
    INSERT INTO fleet_aircraft(company_id,returned_at) VALUES ('${id(12)}',NULL),('${id(12)}',now());
    INSERT INTO account_deletions VALUES ('${GONE}','DONE',now(),'2026-12-20'),('${PENDING}','DONE',now(),'2026-12-21'),
      ('${SCHEDULED}','SCHEDULED','2027-01-02',NULL),('${OWNER}','CANCELLED',now(),NULL);`);
  await db.exec(migration);
  await db.exec(migration);
}, 60_000);
afterAll(() => db.close());

describe("CR-117 admin_players_page", () => {
  it("splits deleted accounts from active ones", async () => {
    const active = await page(), deleted = await page({ view: "DELETED" });
    expect(ids(active)).toEqual([ADMIN, OWNER, FREE, CONTRACT, FRESH, SCHEDULED]);
    expect(ids(deleted)).toEqual([GONE, PENDING, SOFT]);
    expect(active.counts).toEqual({ ACTIVE: 6, DELETED: 3, types: { AIRLINE: 2, FREELANCER: 1, CONTRACT: 1, NONE: 2 } });
    expect(deleted.counts.types).toEqual({ AIRLINE: 1, FREELANCER: 0, CONTRACT: 1, NONE: 1 });
  });
  it("filters by account type; a private hangar does not make a pilot an airline", async () => {
    expect(ids(await page({ type: "AIRLINE" }))).toEqual([OWNER, SCHEDULED]);
    expect(ids(await page({ type: "FREELANCER" }))).toEqual([FREE]);
    expect(ids(await page({ type: "CONTRACT" }))).toEqual([CONTRACT]);
    expect(ids(await page({ type: "NONE" }))).toEqual([ADMIN, FRESH]);
    expect((await page({ type: "CONTRACT" })).rows[0]!.roster_company).toBe("Owl Air · OWL");
  });
  it("returns balance, active fleet and deletion state", async () => {
    const owner = (await page({ type: "AIRLINE" })).rows.find(r => r.user_id === OWNER)!;
    expect(owner).toMatchObject({ balance: 250, fleet_count: 1, is_supporter: true, company_id: id(12), deletion_due: null });
    expect((await page({ search: "leaving" })).rows[0]!.deletion_due).toContain("2027-01-02");
    const deleted = (await page({ view: "DELETED" })).rows;
    expect(deleted.every(r => r.email === null && r.username === null)).toBe(true);
    expect(deleted.filter(r => r.auth_pending).map(r => r.user_id)).toEqual([PENDING]);
  });
  it("searches literally and shows in which view the match is", async () => {
    expect(ids(await page({ search: " OWL " }))).toEqual([OWNER]);
    expect(ids(await page({ search: "%" }))).toEqual([FRESH]);
    const p = await page({ search: "899274" });
    expect(p.rows).toEqual([]);
    expect(p.counts).toMatchObject({ ACTIVE: 0, DELETED: 1 });
  });
  it("pages without gaps or repeats, also for equal timestamps", async () => {
    const seen: string[] = [];
    let at: string | null = null, after: string | null = null, more = true;
    while (more) {
      const p: AdminPlayersPage = await page({ limit: 1, at, after });
      seen.push(...p.rows.map(r => r.user_id));
      at = p.rows[0]!.joined_at; after = p.rows[0]!.user_id; more = p.has_more;
    }
    expect(seen).toEqual([SCHEDULED, FRESH, CONTRACT, FREE, OWNER, ADMIN]);
  });
  it("refuses non-admins, anonymous callers and bad filters", async () => {
    await expect(page({}, OWNER)).rejects.toThrow("Administrator access required");
    await expect(page({}, null)).rejects.toThrow("Administrator access required");
    await expect(page({ view: "ALL" })).rejects.toThrow("Bad view");
    await expect(page({ type: "PILOT" })).rejects.toThrow("Bad account type");
    const g = await db.query<{ anon: boolean; auth: boolean }>(`SELECT has_function_privilege('anon', oid, 'EXECUTE') anon, has_function_privilege('authenticated', oid, 'EXECUTE') auth FROM pg_proc WHERE proname='admin_players_page'`);
    expect(g.rows[0]).toEqual({ anon: false, auth: true });
  });
});
